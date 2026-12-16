// Umm al-Qura is the calendar reference for display. Civil dates still address tasks.
const isoParts = new Intl.DateTimeFormat("en-u-ca-islamic-umalqura-nu-latn", {
  year: "numeric", month: "numeric", day: "numeric",
});

function hijriDay(date: Date): number {
  return Number(isoParts.formatToParts(date).find(part => part.type === "day")?.value);
}

export function shiftCalendarDay(date: Date, amount: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + amount, 12);
}

export function sunnaHijriAvailable(): boolean {
  return isoParts.resolvedOptions().calendar === "islamic-umalqura";
}

export function sunnaHijriMonth(date: Date): Date[] {
  const day = hijriDay(date);
  if (!sunnaHijriAvailable() || !Number.isInteger(day) || day < 1 || day > 30) return [];
  const first = shiftCalendarDay(date, 1 - day);
  for (const length of [29, 30]) {
    if (hijriDay(shiftCalendarDay(first, length)) === 1) {
      return Array.from({ length }, (_, index) => shiftCalendarDay(first, index));
    }
  }
  return [];
}

export function formatSunnaHijri(date: Date, locale: string, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat(locale, { ...options, calendar: "islamic-umalqura" }).format(date);
}

export function sunnaCalendarLabel(locale: string, hijri: boolean): string {
  const calendar = hijri ? "islamic-umalqura" : "gregory";
  return new Intl.DisplayNames(locale, { type: "calendar" }).of(calendar) ?? calendar;
}
