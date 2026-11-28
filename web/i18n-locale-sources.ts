/// <reference types="vite/client" />
import type { LocaleSources, TranslatedLanguage, TranslationCatalog } from "../app/i18n-locale-sources";

const dictionaries = import.meta.glob<TranslationCatalog>([
  "../app/translations.*.json",
  "../app/ui-translations/*.json",
  "../app/year-translations/*.json",
  "../app/shared-work-translations/*.json",
], { import: "default" });

const splitParts: Partial<Record<TranslatedLanguage, string[]>> = {
  el: [".a", ".b"],
  de: [".b", ""],
  fr: [".b", ""],
  es: [".b", ""],
  it: [".b", ""],
  pl: [".b", ""],
  sr: [".a", ".b"],
  uk: [".a", ".b"],
  ja: [".b", ""],
};

const ready = new Map<TranslatedLanguage, LocaleSources>();
const pending = new Map<TranslatedLanguage, Promise<void>>();

function loadDictionary(path: string): Promise<TranslationCatalog> {
  const loader = dictionaries["../app/" + path];
  if (!loader) return Promise.reject(new Error("Missing locale dictionary: " + path));
  return loader();
}

export function getLocaleSources(language: TranslatedLanguage): LocaleSources | undefined {
  return ready.get(language);
}

export function prepareLocaleSources(language: TranslatedLanguage): Promise<void> {
  if (ready.has(language)) return Promise.resolve();
  const current = pending.get(language);
  if (current) return current;
  const parts = splitParts[language] ?? [""];
  const loading = Promise.all([
    Promise.all(parts.map(part => loadDictionary("translations." + language + part + ".json"))),
    loadDictionary("ui-translations/" + language + ".json"),
    loadDictionary("year-translations/" + language + ".json"),
    loadDictionary("shared-work-translations/" + language + ".json"),
  ]).then(([base, ui, year, work]) => {
    ready.set(language, { base, ui, year, work });
  }).finally(() => {
    pending.delete(language);
  });
  pending.set(language, loading);
  return loading;
}
