import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync } from "node:fs";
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

test("daily reading illustrations are unique within each mode over a full Julian leap year", () => {
  const artworkDirectory = new URL("../public/orthodox/media/readings/", import.meta.url);
  const files = readdirSync(artworkDirectory);
  assert.ok(files.length >= 366);
  const assets = new Set(files.map(file => "readings/" + file));
  const artworkContents = files.map(file => readFileSync(new URL(file, artworkDirectory)).toString("base64"));
  assert.equal(new Set(artworkContents).size, assets.size);
  const dates = Array.from({ length: 12 }, (_, month) => calendar.orthodoxJulianMonth(2028, month + 1)).flat();
  assert.equal(dates.length, 366);
  const used = new Set();
  for (const mode of daily.ORTHODOX_READING_MODES) {
    const schedule = dates.map(date => daily.orthodoxReadingArt(date, mode));
    assert.equal(new Set(schedule).size, 366);
    for (const asset of schedule) {
      assert.ok(assets.has(asset), asset);
      used.add(asset);
    }
  }
  for (const date of dates) {
    assert.equal(new Set(daily.ORTHODOX_READING_MODES.map(mode => daily.orthodoxReadingArt(date, mode))).size, 3);
  }
  assert.equal(used.size, assets.size);
});

test("the church anchor follows the dry shore through landscape crop changes", () => {
  const water = { top: .58, points: [[.15, .60], [.85, .60], [.68, .9], [.33, .9]] };
  for (const viewport of [360, 390, 768, 1440]) {
    const width = Math.max(850, viewport);
    const crop = { x: (viewport - width) / 2, y: -70, width, height: 640 };
    const anchor = daily.orthodoxChurchAnchor(crop, viewport, .47, water);
    assert.ok(anchor.x > viewport / 2 && anchor.x < viewport);
    assert.ok(Math.abs((anchor.y - crop.y) / crop.height - .596) < 1e-8);
  }
});

test("an event uses its historical icon and has a distinct generated backdrop for its date", () => {
  const christmas = daily.orthodoxChurchDay(civil(2026, 1, 7), "en");
  assert.equal(christmas.art, "icons/nativity.webp");
  const dates = Array.from({ length: 12 }, (_, month) => calendar.orthodoxJulianMonth(2028, month + 1)).flat();
  const backgrounds = dates.map(date => daily.orthodoxChurchDay(date, "en").illustration);
  assert.equal(new Set(backgrounds).size, 366);
  assert.ok(dates.every((date, index) => daily.ORTHODOX_READING_MODES.every(mode => daily.orthodoxReadingArt(date, mode) !== backgrounds[index])));
});

test("Sunna nutrition rejects mixed batches before saving and preserves shared records", async () => {
  const { importUsdaFood, snapshotItem } = calendarModule("app/physis/nutrition-domain.ts");
  const { sunnaNutritionStore } = calendarModule("app/physis/sunna-nutrition.ts");
  const foods = JSON.parse(readFileSync(new URL("../app/physis/nutrition-seed.json", import.meta.url), "utf8"));
  function item(id) {
    const food = importUsdaFood(foods.find(entry => entry.fdcId === id));
    food.ingredients = food.name;
    food.compositionKnown = true;
    return snapshotItem("00000000-0000-4000-8000-" + String(id).padStart(12, "0"), food, 100, "g");
  }
  const apple = { kind: "meal", id: "apple", data: { items: [item(171688)] } };
  const chicken = { kind: "meal", id: "chicken", data: { items: [item(171077)] } };
  const unknown = { kind: "meal", id: "unknown", data: { items: [{ ...apple.data.items[0], foodId: "custom" }] } };
  const original = { records: [apple, chicken, unknown], save: async () => assert.fail("Blocked meal was saved"),
    saveMany: async records => batches.push(records) };
  const batches = [];
  const restricted = sunnaNutritionStore(original, "en");
  assert.deepEqual(restricted.records, [apple]);
  await assert.rejects(restricted.save(chicken), /reviewed halal/);
  await assert.rejects(restricted.saveMany([apple, unknown]), /reviewed halal/);
  assert.equal(batches.length, 0);
  await restricted.saveMany([apple]);
  assert.deepEqual(batches, [[apple]]);
  assert.equal(original.records.length, 3);
});

test("the Orthodox tracker omits Aurora sacred habits without changing the saved workspace", () => {
  const { orthodoxHabitWorkspace } = calendarModule("app/orthodox-habit-workspace.ts");
  const source = {
    habits: [{ id: "ordinary" }, { id: "practice", sacredPracticeId: "aurora" }, { id: "restoration", stoicheionRestoration: true }],
    habitCompletions: [{ habitId: "ordinary" }, { habitId: "practice" }],
    dailyGoalRecords: [{ date: "2026-12-21" }],
  };
  const display = orthodoxHabitWorkspace(source);
  assert.deepEqual(display.habits.map(item => item.id), ["ordinary"]);
  assert.deepEqual(display.habitCompletions.map(item => item.habitId), ["ordinary"]);
  assert.deepEqual(display.dailyGoalRecords, []);
  assert.equal(source.habits.length, 3);
  assert.equal(source.habitCompletions.length, 2);
  assert.equal(source.dailyGoalRecords.length, 1);
});
