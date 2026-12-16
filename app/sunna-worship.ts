import { CalculationMethod, Coordinates, HighLatitudeRule, Madhab, PrayerTimes, Qibla } from "adhan";
import type { DeviceLocation } from "./solar-times";

import type { SunnaMadhhab } from "./sunna-settings";

export const SUNNA_PRAYERS = ["fajr", "dhuhr", "asr", "maghrib", "isha"] as const;

/** Adhan interprets the input Date's fields as the civil day of the selected place. */
export function sunnaLocalDay(now: Date, timeZone: string, offset = 0): Date {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(now);
  const number = (type: "year" | "month" | "day") => Number(parts.find(part => part.type === type)?.value);
  // Date-only arithmetic uses noon so the device's DST boundary does not change the date.
  return new Date(number("year"), number("month") - 1, number("day") + offset, 12);
}

export function sunnaPrayerDay(day: Date, location: DeviceLocation, school: SunnaMadhhab) {
  const coordinates = new Coordinates(location.latitude, location.longitude);
  const method = CalculationMethod.MuslimWorldLeague();
  method.madhab = school === "hanafi" ? Madhab.Hanafi : Madhab.Shafi;
  method.highLatitudeRule = HighLatitudeRule.recommended(coordinates);
  const prayer = new PrayerTimes(coordinates, day, method);
  const times = SUNNA_PRAYERS.map(name => ({ name, at: prayer[name] }));
  return times.every(({ at }, index) => Number.isFinite(at.getTime()) && (!index || at > times[index - 1].at)) ? times : [];
}

export function sunnaQibla(location: DeviceLocation): number {
  return (Math.round(Qibla(new Coordinates(location.latitude, location.longitude))) + 360) % 360;
}

export function sunnaCountdown(milliseconds: number): string {
  const seconds = Math.max(0, Math.ceil(milliseconds / 1000));
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(value => String(value).padStart(2, "0")).join(":");
}
