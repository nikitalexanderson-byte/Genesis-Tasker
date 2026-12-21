import data from "./orthodox-calendar-data.json";
import orthodoxContent from "./orthodox-desktop-content.json";
import { orthodoxJulianDate, orthodoxObservance } from "./orthodox-calendar";

export const ORTHODOX_READING_MODES = ["gospel", "fathers", "psalter"] as const;
export type OrthodoxReadingMode = (typeof ORTHODOX_READING_MODES)[number];
export type OrthodoxReadingPreference = { mode: OrthodoxReadingMode; onChange: (mode: OrthodoxReadingMode) => void };

export const orthodoxReadingMode = (value: string | null): OrthodoxReadingMode =>
  ORTHODOX_READING_MODES.find(mode => mode === value) ?? "gospel";

const readingArtCount = 370;
// Reserve February 29 so the same Julian date keeps its place in every year.
const readingMonthOffsets = [0, 31, 60, 91, 121, 152, 182, 213, 244, 274, 305, 335];

export function orthodoxReadingArt(date: Date, mode: OrthodoxReadingMode): string {
  const { month, day } = orthodoxJulianDate(date);
  const dayIndex = readingMonthOffsets[month - 1] + day - 1;
  const modeOffset = ORTHODOX_READING_MODES.indexOf(mode) * Math.floor(readingArtCount / ORTHODOX_READING_MODES.length);
  return readingArtworkPath(dayIndex + modeOffset);
}

function readingArtworkPath(dayIndex: number): string {
  const index = dayIndex % readingArtCount + 1;
  return "readings/" + String(index).padStart(3, "0") + ".webp";
}

const wideReadingArtwork: Readonly<Record<string, string>> = {
  "readings/034.webp": "reading-034-wide.webp",
  "readings/343.webp": "reading-343-wide.webp",
};

export function orthodoxWideReadingArt(file: string): string | undefined {
  return wideReadingArtwork[file];
}

const majorIds = new Set(["pascha", "nativity", "theophany", "meeting", "annunciation", "palms", "ascension", "pentecost",
  "transfiguration", "dormition", "theotokos-nativity", "cross", "temple", "protection"]);

const commemorations: Record<string, readonly string[]> = orthodoxContent.commemorations;
const feastArt: Record<string, string> = {
  pentecost: "trinity.jpg", nicholas: "nicholas.jpg",
  nativity: "icons/nativity.webp", ascension: "icons/ascension.webp", annunciation: "icons/annunciation.webp",
  "all-saints": "icons/all-saints.webp", cross: "icons/cross.webp", "great-friday": "icons/descent.webp",
  "theotokos-nativity": "icons/birth-theotokos.webp", protection: "virgin.jpg", temple: "virgin.jpg", dormition: "icons/dormition.webp",
  pascha: "christ.jpg", theophany: "icons/baptism.webp", meeting: "christ.jpg", palms: "christ.jpg", transfiguration: "icons/transfiguration.webp",
  beheading: "icons/baptist.webp",
};
const feastIcon = (file: string) => "icons/" + file + ".webp";

const commemorativeArt: Record<string, string> = {
  "4-23": feastIcon("george"), "5-9": "nicholas.jpg", "6-24": feastIcon("baptist"),
  "7-15": feastIcon("vladimir"), "7-20": feastIcon("elijah"), "8-16": feastIcon("mandylion"),
  "11-8": feastIcon("michael"), "12-4": feastIcon("barbara"),
};

export function orthodoxChurchDay(date: Date, language: string) {
  const { month, day } = orthodoxJulianDate(date);
  const { events, fast } = orthodoxObservance(date);
  const lang = language === "ru" ? "ru" : "en";
  const major = events.filter(event => majorIds.has(event.id)).map(event => event[lang]);
  const secondary = events.filter(event => !majorIds.has(event.id)).map(event => event[lang]);
  const memory = commemorations[month + "-" + day];
  if (memory) secondary.push(memory[lang === "ru" ? 0 : 1]);
  const illustration = readingArtworkPath(readingMonthOffsets[month - 1] + day - 1 + 61);
  const art = events.map(event => feastArt[event.id]).find(Boolean)
    ?? commemorativeArt[month + "-" + day] ?? illustration;
  const civilKey = [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map(value => String(value).padStart(2, "0")).join("-");
  return { major, secondary, fast: fast?.[lang], art, illustration, source: data.calendarSource + "/" + civilKey };
}

export function orthodoxMainFeasts(start: Date, end: Date, language: string) {
  const feasts: { date: Date; title: string }[] = [];
  for (const date = new Date(start); date <= end; date.setDate(date.getDate() + 1)) {
    const { events } = orthodoxObservance(date);
    for (const event of events) if (majorIds.has(event.id)) {
      feasts.push({ date: new Date(date), title: event[language === "ru" ? "ru" : "en"] });
    }
  }
  return feasts;
}

export function orthodoxChurchPlate(artKey: string): string {
  const region = artKey.split("/", 1)[0];
  return "orthodox/media/church-" + (["arid", "boreal", "mediterranean", "southern", "tropical"].includes(region) ? region : "temperate") + ".webp";
}

/** Project a dry spot on the far shore using the same crop as the terrain. */
export function orthodoxChurchAnchor(
  crop: { x: number; y: number; width: number; height: number },
  viewportWidth: number,
  horizon: number,
  water?: { points: number[][]; top: number },
) {
  const x = viewportWidth * .76;
  const sourceX = (x - crop.x) / crop.width;
  let shore = Infinity;
  if (water) {
    for (let index = 0; index < water.points.length; index += 1) {
      const [x1, y1] = water.points[index];
      const [x2, y2] = water.points[(index + 1) % water.points.length];
      if (x1 === x2 || sourceX < Math.min(x1, x2) || sourceX > Math.max(x1, x2)) continue;
      shore = Math.min(shore, y1 + (y2 - y1) * (sourceX - x1) / (x2 - x1));
    }
  }
  const ground = water ? Math.min(shore - .004, water.top + .018) : horizon + .13;
  return { x, y: crop.y + crop.height * ground, height: crop.height * Math.max(.035, (ground - horizon) * .86) };
}
