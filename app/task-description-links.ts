import { messengerLocationFromUrl } from "./messenger-location.ts";

export type TaskDescriptionLink = { text: string; href: string; domain: string; start: number; end: number };
export type TaskLinkMetadata = { title: string; description: string; image: string | null };

export function taskLinkPreviewPayload(href: string, protectedAccount: boolean) {
  // The fragment belongs to the reader; the preview service only needs the resource URL.
  return { url: href.split("#", 1)[0], mode: protectedAccount ? "private-v1" : "public" };
}

export function isGenesisLink(href: string): boolean {
  const host = new URL(href).hostname.replace(/\.$/, "");
  return /(^|\.)genesiscalendar\.(com|ru)$/.test(host);
}

export function isTaskMessageLink(href: string): boolean {
  const url = new URL(href);
  return isGenesisLink(href) && (Boolean(messengerLocationFromUrl(url)) || url.searchParams.get("affairs") === "shared"
    && url.searchParams.get("taskAction") === "comments"
    && ["space", "project", "task", "comment"].every(key => /^[A-Za-z0-9_-]{1,100}$/.test(url.searchParams.get(key) ?? "")));
}

export function taskDescriptionLinks(description: string): TaskDescriptionLink[] {
  const links: TaskDescriptionLink[] = [];
  for (const match of description.matchAll(/(?<![\p{L}\p{N}_/:=])https?:\/\/[^\s<>"`\p{Cc}\p{Cf}\u2018-\u201f\u00ab\u00bb]+/giu)) {
    if (match[0].length > 2048) continue;
    let text = match[0].replace(/[.,!?;:…'\u3002\uff0c\uff01\uff1f]+$/u, "");
    const brackets = { ")": "(", "]": "[", "}": "{" } as const;
    while (Object.hasOwn(brackets, text.at(-1) ?? "")) {
      const closing = text.at(-1) as keyof typeof brackets;
      const opening = brackets[closing];
      const balance = [...text].reduce((value, ch) => value + Number(ch === opening) - Number(ch === closing), 0);
      if (balance >= 0) break;
      text = text.slice(0, -1);
    }
    if (text.includes("\\")) continue;
    try {
      const url = new URL(text);
      if (!url.hostname || url.username || url.password) continue;
      links.push({ text, href: url.href, domain: url.host, start: match.index, end: match.index + text.length });
    } catch {
      // Leave malformed URLs as ordinary description text.
    }
  }
  return links;
}
