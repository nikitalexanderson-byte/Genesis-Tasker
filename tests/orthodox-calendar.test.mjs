import assert from "node:assert/strict";
import test from "node:test";
import { calendarModule } from "./helpers/calendar-modules.mjs";

const calendar = calendarModule("app/orthodox-calendar.ts");
const daily = calendarModule("app/orthodox-daily.ts");
const civil = (year, month, day) => new Date(year, month - 1, day, 12);
const parts = date => [date.getFullYear(), date.getMonth() + 1, date.getDate()];

test("Julian display retains the physical day and the Julian leap rule", () => {
  const date = civil(2026, 4, 12);
  assert.deepEqual(calendar.orthodoxJulianDate(date), { year: 2026, month: 3, day: 30 });
  assert.deepEqual(parts(calendar.orthodoxJulianMonth(2026, 3)[29]), parts(date));
  assert.equal(calendar.orthodoxJulianMonth(2100, 2).length, 29);
  const leapDay = calendar.orthodoxJulianMonth(2100, 2).at(-1);
  assert.match(calendar.formatOrthodoxJulian(leapDay, "en", { dateStyle: "long" }), /February 29, 2100/);
});

test("fixed and movable feasts and fasting periods resolve on civil dates", () => {
  assert.deepEqual(parts(calendar.orthodoxPascha(2026)), [2026, 4, 12]);
  assert.equal(calendar.orthodoxObservance(civil(2026, 1, 7)).events[0].id, "nativity");
  assert.equal(calendar.orthodoxObservance(civil(2026, 4, 12)).events[0].id, "pascha");
  assert.equal(calendar.orthodoxObservance(civil(2026, 5, 31)).events[0].id, "pentecost");
  assert.match(calendar.orthodoxObservance(civil(2026, 4, 10)).fast.en, /Lent/);
  assert.equal(calendar.orthodoxObservance(civil(2026, 4, 15)).fast, null);
});

test("major dates use the church calendar and secondary commemorations stay in day details", () => {
  const easter = daily.orthodoxChurchDay(civil(2026, 4, 12), "en");
  assert.deepEqual(easter.major, ["Holy Pascha"]);
  assert.equal(easter.art, "christ.jpg");
  assert.match(easter.source, /\/2026-04-12$/);
  const nicholas = daily.orthodoxChurchDay(civil(2026, 12, 19), "ru");
  assert.deepEqual(nicholas.major, []);
  assert.match(nicholas.secondary[0], /Николай/);
  const feasts = daily.orthodoxMainFeasts(civil(2026, 4, 1), civil(2026, 4, 30), "en");
  assert.ok(feasts.some(feast => feast.title === "Holy Pascha"));
  assert.ok(!feasts.some(feast => feast.title.includes("Lazarus")));
});

test("the Gregorian scene uses a distinct church for all existing landscape regions", () => {
  const regions = ["arid", "boreal", "mediterranean", "southern", "tropical", "temperate"];
  assert.deepEqual(regions.map(region => daily.orthodoxChurchPlate(region + "/01.webp")),
    regions.map(region => "orthodox/media/church-" + region + ".webp"));
});
