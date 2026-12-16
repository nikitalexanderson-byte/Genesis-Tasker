import { privateDeviceAccessBlocked } from "./local-sign-out";
import type { Language } from "./i18n";
import { schoolNames } from "./sunna-terms.json";

export const SUNNA_MADHHABS = ["shafi", "hanafi", "maliki", "hanbali"] as const;
export type SunnaMadhhab = typeof SUNNA_MADHHABS[number];


export function sunnaMadhhabName(school: SunnaMadhhab, language: Language) {
  return schoolNames[language === "ru" || language === "ar" ? language : "en"][school];
}

export function sunnaMadhhab(value: string | null): SunnaMadhhab {
  return SUNNA_MADHHABS.find(school => school === value) ?? "shafi";
}

export function readSunnaMadhhab(owner: string): SunnaMadhhab {
  if (!owner || typeof window === "undefined" || privateDeviceAccessBlocked()) return "shafi";
  try { return sunnaMadhhab(window.localStorage.getItem(`genesis-sunna-madhhab-v1:${owner}`)); }
  catch { return "shafi"; }
}

export function storeSunnaMadhhab(owner: string, school: SunnaMadhhab) {
  if (!owner || privateDeviceAccessBlocked()) return;
  try { window.localStorage.setItem(`genesis-sunna-madhhab-v1:${owner}`, school); }
  catch { /* The preference still applies in this session. */ }
}
