import { privateDeviceAccessBlocked } from "./local-sign-out";
import catalog from "./sunna-quran-index.json";

export const quranChapters = catalog.chapters;
export const quranJuzs = catalog.juzs;
export const quranEditions = catalog.editions;
export type QuranLanguage = keyof typeof quranEditions;
export type QuranVerse = [text: string, note?: string];
export type QuranEdition = {
  language: QuranLanguage; label: string; version: string; url: string; notice: string; chapters: QuranVerse[][];
};

const cacheName = "genesis-sunna-quran-v1";
const base = (process.env.NEXT_PUBLIC_GENESIS_BASE_PATH?.trim() || "").replace(/\/$/u, "");
const bookmarkKey = (owner: string) => `genesis-sunna-bookmarks-v1:${owner}`;
const readerKey = (owner: string) => `genesis-sunna-reader-v1:${owner}`;

export function quranSearchKey(text: string) {
  return text.toLowerCase().normalize("NFKD").replace(/\p{M}|\u0640/gu, "")
    .replace(/[أإآٱ]/gu, "ا").replace(/[٠-٩۰-۹]/gu, digit => String(digit.charCodeAt(0) & 15)).trim();
}

export function quranReference(value: unknown): { chapter: number; verse: number; id: string } | null {
  if (typeof value !== "string") return null;
  const match = /^(\d{1,3}):\s*(\d{1,3})$/u.exec(quranSearchKey(value));
  if (!match) return null;
  const chapter = Number(match[1]), verse = Number(match[2]);
  return verse >= 1 && verse <= (quranChapters[chapter - 1]?.count ?? 0)
    ? { chapter, verse, id: `${chapter}:${verse}` } : null;
}

export function readQuranBookmarks(owner: string): string[] {
  if (!owner || typeof window === "undefined" || privateDeviceAccessBlocked()) return [];
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(bookmarkKey(owner)) ?? "[]");
    if (!Array.isArray(stored)) return [];
    return [...new Set(stored.flatMap(value => {
      const reference = quranReference(value);
      return reference ? [reference.id] : [];
    }))];
  } catch { return []; }
}

export function saveQuranBookmarks(owner: string, bookmarks: string[]) {
  if (!owner || privateDeviceAccessBlocked()) return false;
  try { localStorage.setItem(bookmarkKey(owner), JSON.stringify(bookmarks)); return true; }
  catch { return false; }
}

export function quranLanguage(value: string): QuranLanguage {
  return Object.hasOwn(quranEditions, value) ? value as QuranLanguage : "en";
}

export function readQuranPosition(owner: string, language: string) {
  const defaults = { reference: "", edition: quranLanguage(language) };
  if (!owner || typeof window === "undefined" || privateDeviceAccessBlocked()) return defaults;
  try {
    const value = JSON.parse(localStorage.getItem(readerKey(owner)) ?? "null");
    return { reference: quranReference(value?.reference)?.id ?? "",
      edition: typeof value?.edition === "string" ? quranLanguage(value.edition) : defaults.edition };
  } catch { return defaults; }
}

export function saveQuranPosition(owner: string, reference: string, edition: QuranLanguage) {
  if (!owner || privateDeviceAccessBlocked()) return;
  try { localStorage.setItem(readerKey(owner), JSON.stringify({ reference, edition })); }
  catch { /* The current reader remains usable without local storage. */ }
}

export async function loadQuranEdition(language: QuranLanguage, signal: AbortSignal): Promise<QuranEdition> {
  const meta = quranEditions[language];
  const url = `${base}/sunna-quran/v1/${meta.file}`;
  const cache = await globalThis.caches?.open(cacheName).catch(() => undefined);
  const decode = async (response: Response) => {
    if (!response.ok) throw new Error("Missing Quran edition");
    const bytes = await response.arrayBuffer();
    if (globalThis.crypto?.subtle) {
      const digest = await crypto.subtle.digest("SHA-256", bytes);
      const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
      if (hash !== meta.sha256) throw new Error("Quran edition integrity mismatch");
    }
    const data: QuranEdition = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (data.language !== language || data.version !== meta.version || data.url !== meta.url || !data.notice
      || data.chapters.length !== quranChapters.length
      || !data.chapters.every((chapter, index) => Array.isArray(chapter) && chapter.length === quranChapters[index].count)) {
      throw new Error("Invalid Quran edition");
    }
    signal.throwIfAborted();
    return data;
  };
  const saved = await cache?.match(url).catch(() => undefined);
  if (saved) {
    try { return await decode(saved); }
    catch {
      signal.throwIfAborted();
      await cache?.delete(url).catch(() => undefined);
    }
  }
  const response = await fetch(url, { signal });
  const stored = cache ? response.clone() : null;
  const data = await decode(response);
  if (stored) await cache?.put(url, stored).catch(() => undefined);
  return data;
}
