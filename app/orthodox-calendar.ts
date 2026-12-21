import data from "./orthodox-calendar-data.json";
import copy from "./orthodox-ui-copy.json";

type DateParts = { year: number; month: number; day: number };
const civilEpoch = 2440588;
const dayMs = 86_400_000;

export function orthodoxCalendarLabel(language: keyof typeof copy, julian: boolean): string {
  return copy[language][julian ? 2 : 1];
}

function dayNumber({ year, month, day }: DateParts, julian: boolean): number {
  const adjustment = Math.floor((14 - month) / 12);
  const shiftedYear = year + 4800 - adjustment;
  const shiftedMonth = month + 12 * adjustment - 3;
  const base = day + Math.floor((153 * shiftedMonth + 2) / 5) + 365 * shiftedYear + Math.floor(shiftedYear / 4);
  return julian ? base - 32083 : base - Math.floor(shiftedYear / 100) + Math.floor(shiftedYear / 400) - 32045;
}

function civilNumber(date: Date): number {
  return dayNumber({ year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate() }, false);
}

function dateFromNumber(day: number): Date {
  const utc = new Date((day - civilEpoch) * dayMs);
  const local = new Date(0);
  local.setFullYear(utc.getUTCFullYear(), utc.getUTCMonth(), utc.getUTCDate());
  local.setHours(12, 0, 0, 0);
  return local;
}

export function orthodoxJulianDate(date: Date): DateParts {
  const shifted = civilNumber(date) + 32082;
  const year = Math.floor((4 * shifted + 3) / 1461);
  const dayOfYear = shifted - Math.floor(1461 * year / 4);
  const month = Math.floor((5 * dayOfYear + 2) / 153);
  return {
    year: year - 4800 + Math.floor(month / 10),
    month: month + 3 - 12 * Math.floor(month / 10),
    day: dayOfYear - Math.floor((153 * month + 2) / 5) + 1,
  };
}

export function orthodoxJulianMonth(year: number, month: number): Date[] {
  const start = dayNumber({ year, month, day: 1 }, true);
  const end = dayNumber({ year: year + (month === 12 ? 1 : 0), month: month % 12 + 1, day: 1 }, true);
  return Array.from({ length: end - start }, (_, index) => dateFromNumber(start + index));
}

export function formatOrthodoxJulian(date: Date, locale: string, options: Intl.DateTimeFormatOptions): string {
  const { year, month, day } = orthodoxJulianDate(date);
  // The leap reference year can represent Julian February 29 even in a Gregorian common year.
  const reference = new Date(Date.UTC(2000, month - 1, day, 12));
  const formatter = new Intl.DateTimeFormat(locale, { ...options, calendar: "gregory", timeZone: "UTC" });
  return formatter.formatToParts(reference).map(part => {
    if (part.type === "year") return new Intl.NumberFormat(locale, {
      useGrouping: false, minimumIntegerDigits: part.value.length === 2 ? 2 : 1,
    }).format(part.value.length === 2 ? year % 100 : year);
    if (part.type === "weekday") return new Intl.DateTimeFormat(locale, { weekday: options.weekday ?? "long" }).format(date);
    return part.value;
  }).join("");
}

function paschaNumber(year: number): number {
  // Julian Paschalion. The result is a physical day, independent of the display style.
  const moon = (19 * (year % 19) + 15) % 30;
  const sunday = (2 * (year % 4) + 4 * (year % 7) - moon + 34) % 7;
  const date = moon + sunday + 114;
  return dayNumber({ year, month: Math.floor(date / 31), day: date % 31 + 1 }, true);
}

export function orthodoxPascha(year: number): Date {
  return dateFromNumber(paschaNumber(year));
}

export function orthodoxObservance(date: Date) {
  const julian = orthodoxJulianDate(date);
  const ordinal = civilNumber(date);
  const pascha = paschaNumber(date.getFullYear());
  const offset = ordinal - pascha;
  const fixed = (month: number, day: number) => dayNumber({ year: julian.year, month, day }, true);
  const events = [
    ...data.fixed.filter(event => event.month === julian.month && event.day === julian.day),
    ...data.movable.filter(event => event.offset === offset),
  ];
  const between = (start: number, end: number) => ordinal >= start && ordinal <= end;
  const multiDay = (() => {
    if (between(pascha - 48, pascha - 1)) return data.fasts.lent;
    if (between(pascha + 57, fixed(6, 28))) return data.fasts.apostles;
    if (between(fixed(8, 1), fixed(8, 14))) return data.fasts.dormition;
    if (between(fixed(11, 15), fixed(12, 24))) return data.fasts.nativity;
    if (between(pascha - 55, pascha - 49)) return data.fasts.cheesefare;
    return null;
  })();
  const fastFree = between(fixed(12, 25), dayNumber({ year: julian.year + 1, month: 1, day: 4 }, true)) ||
    julian.month === 1 && julian.day <= 4 ||
    between(pascha - 69, pascha - 63) || between(pascha, pascha + 6) || between(pascha + 49, pascha + 55);
  const oneDay = [fixed(1, 5), fixed(8, 29), fixed(9, 14)].includes(ordinal);
  const weekly = !fastFree && (date.getDay() === 3 || date.getDay() === 5);
  return { events, fast: multiDay ?? (oneDay ? data.fasts.oneDay : weekly ? data.fasts.weekly : null) };
}
