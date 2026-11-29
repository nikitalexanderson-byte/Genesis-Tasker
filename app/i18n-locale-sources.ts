import type { RegionLanguage } from "./region-language";
import englishTranslations from "./translations.en.json";
import work_en from "./shared-work-translations/en.json";
import work_el from "./shared-work-translations/el.json";
import work_de from "./shared-work-translations/de.json";
import work_fr from "./shared-work-translations/fr.json";
import work_es from "./shared-work-translations/es.json";
import work_it from "./shared-work-translations/it.json";
import work_pt from "./shared-work-translations/pt.json";
import work_pl from "./shared-work-translations/pl.json";
import work_sr from "./shared-work-translations/sr.json";
import work_uk from "./shared-work-translations/uk.json";
import work_zh from "./shared-work-translations/zh.json";
import work_tr from "./shared-work-translations/tr.json";
import work_ja from "./shared-work-translations/ja.json";
import ui_en from "./ui-translations/en.json";
import ui_el from "./ui-translations/el.json";
import ui_de from "./ui-translations/de.json";
import ui_fr from "./ui-translations/fr.json";
import ui_es from "./ui-translations/es.json";
import ui_it from "./ui-translations/it.json";
import ui_pt from "./ui-translations/pt.json";
import ui_pl from "./ui-translations/pl.json";
import ui_sr from "./ui-translations/sr.json";
import ui_uk from "./ui-translations/uk.json";
import ui_zh from "./ui-translations/zh.json";
import ui_tr from "./ui-translations/tr.json";
import ui_ja from "./ui-translations/ja.json";
import greekTranslationsA from "./translations.el.a.json";
import greekTranslationsB from "./translations.el.b.json";
import germanTranslations from "./translations.de.json";
import germanSecurityTranslations from "./translations.de.b.json";
import frenchTranslations from "./translations.fr.json";
import frenchSecurityTranslations from "./translations.fr.b.json";
import spanishTranslations from "./translations.es.json";
import spanishLegalTranslations from "./translations.es.b.json";
import italianTranslations from "./translations.it.json";
import italianLegalTranslations from "./translations.it.b.json";
import portugueseTranslations from "./translations.pt.json";
import polishTranslations from "./translations.pl.json";
import polishLegalTranslations from "./translations.pl.b.json";
import serbianTranslationsA from "./translations.sr.a.json";
import serbianTranslationsB from "./translations.sr.b.json";
import ukrainianTranslationsA from "./translations.uk.a.json";
import ukrainianTranslationsB from "./translations.uk.b.json";
import chineseTranslations from "./translations.zh.json";
import turkishTranslations from "./translations.tr.json";
import japaneseTranslations from "./translations.ja.json";
import japaneseYandexTranslations from "./translations.ja.b.json";
import englishYear from "./year-translations/en.json";
import greekYear from "./year-translations/el.json";
import germanYear from "./year-translations/de.json";
import frenchYear from "./year-translations/fr.json";
import spanishYear from "./year-translations/es.json";
import italianYear from "./year-translations/it.json";
import portugueseYear from "./year-translations/pt.json";
import polishYear from "./year-translations/pl.json";
import serbianYear from "./year-translations/sr.json";
import ukrainianYear from "./year-translations/uk.json";
import chineseYear from "./year-translations/zh.json";
import turkishYear from "./year-translations/tr.json";
import japaneseYear from "./year-translations/ja.json";
import hebrewTranslations from "./translations.he.json";
import ui_he from "./ui-translations/he.json";
import work_he from "./shared-work-translations/he.json";
import hebrewYear from "./year-translations/he.json";
import arabicTranslations from "./translations.ar.json";
import ui_ar from "./ui-translations/ar.json";
import work_ar from "./shared-work-translations/ar.json";
import arabicYear from "./year-translations/ar.json";
import koreanTranslations from "./translations.ko.json";
import ui_ko from "./ui-translations/ko.json";
import work_ko from "./shared-work-translations/ko.json";
import koreanYear from "./year-translations/ko.json";
import dutchTranslations from "./translations.nl.json";
import ui_nl from "./ui-translations/nl.json";
import work_nl from "./shared-work-translations/nl.json";
import dutchYear from "./year-translations/nl.json";

export type TranslatedLanguage = Exclude<RegionLanguage, "ru">;
export type TranslationCatalog = Record<string, string>;
export type LocaleSources = {
  base: TranslationCatalog[];
  ui: TranslationCatalog;
  year: TranslationCatalog;
  work: TranslationCatalog;
};

// Static rendering and non-browser entries use complete synchronous catalogs.
const catalogs: Record<TranslatedLanguage, LocaleSources> = {
  en: { base: [englishTranslations], ui: ui_en, year: englishYear, work: work_en },
  el: { base: [greekTranslationsA, greekTranslationsB], ui: ui_el, year: greekYear, work: work_el },
  de: { base: [germanSecurityTranslations, germanTranslations], ui: ui_de, year: germanYear, work: work_de },
  fr: { base: [frenchSecurityTranslations, frenchTranslations], ui: ui_fr, year: frenchYear, work: work_fr },
  es: { base: [spanishLegalTranslations, spanishTranslations], ui: ui_es, year: spanishYear, work: work_es },
  it: { base: [italianLegalTranslations, italianTranslations], ui: ui_it, year: italianYear, work: work_it },
  pt: { base: [portugueseTranslations], ui: ui_pt, year: portugueseYear, work: work_pt },
  pl: { base: [polishLegalTranslations, polishTranslations], ui: ui_pl, year: polishYear, work: work_pl },
  sr: { base: [serbianTranslationsA, serbianTranslationsB], ui: ui_sr, year: serbianYear, work: work_sr },
  uk: { base: [ukrainianTranslationsA, ukrainianTranslationsB], ui: ui_uk, year: ukrainianYear, work: work_uk },
  zh: { base: [chineseTranslations], ui: ui_zh, year: chineseYear, work: work_zh },
  tr: { base: [turkishTranslations], ui: ui_tr, year: turkishYear, work: work_tr },
  ja: { base: [japaneseYandexTranslations, japaneseTranslations], ui: ui_ja, year: japaneseYear, work: work_ja },
  he: { base: [hebrewTranslations], ui: ui_he, year: hebrewYear, work: work_he },
  ar: { base: [arabicTranslations], ui: ui_ar, year: arabicYear, work: work_ar },
  ko: { base: [koreanTranslations], ui: ui_ko, year: koreanYear, work: work_ko },
  nl: { base: [dutchTranslations], ui: ui_nl, year: dutchYear, work: work_nl },
};

export function getLocaleSources(language: TranslatedLanguage): LocaleSources | undefined {
  return catalogs[language];
}

export function prepareLocaleSources(language: TranslatedLanguage): Promise<void> {
  return catalogs[language] ? Promise.resolve() : Promise.reject(new Error("Missing locale: " + language));
}
