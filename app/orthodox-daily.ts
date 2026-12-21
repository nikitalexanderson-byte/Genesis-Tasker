import data from "./orthodox-calendar-data.json";
import orthodoxContent from "./orthodox-desktop-content.json";
import { orthodoxJulianDate, orthodoxObservance } from "./orthodox-calendar";

export const ORTHODOX_READING_MODES = ["gospel", "fathers", "psalter"] as const;
export type OrthodoxReadingMode = (typeof ORTHODOX_READING_MODES)[number];
export type OrthodoxReadingPreference = { mode: OrthodoxReadingMode; onChange: (mode: OrthodoxReadingMode) => void };

export const orthodoxReadingMode = (value: string | null): OrthodoxReadingMode =>
  ORTHODOX_READING_MODES.find(mode => mode === value) ?? "gospel";

const majorIds = new Set(["pascha", "nativity", "theophany", "meeting", "annunciation", "palms", "ascension", "pentecost",
  "transfiguration", "dormition", "theotokos-nativity", "cross", "temple", "protection"]);

const commemorations: Record<string, readonly string[]> = orthodoxContent.commemorations;
const feastArt: Record<string, string> = {
  pentecost: "trinity.jpg", nicholas: "nicholas.jpg",
  annunciation: "virgin.jpg", dormition: "virgin.jpg", "theotokos-nativity": "virgin.jpg", protection: "virgin.jpg", temple: "virgin.jpg",
  pascha: "christ.jpg", theophany: "christ.jpg", meeting: "christ.jpg", palms: "christ.jpg", ascension: "christ.jpg", transfiguration: "christ.jpg",
};
const devotionalArt = ["lavra.jpg", "reading-gospel.webp", "christ.jpg", "reading-psalter.webp",
  "virgin.jpg", "reading-fathers.webp", "trinity.jpg", "nicholas.jpg"] as const;

export function orthodoxChurchDay(date: Date, language: string) {
  const { month, day } = orthodoxJulianDate(date);
  const { events, fast } = orthodoxObservance(date);
  const lang = language === "ru" ? "ru" : "en";
  const major = events.filter(event => majorIds.has(event.id)).map(event => event[lang]);
  const secondary = events.filter(event => !majorIds.has(event.id)).map(event => event[lang]);
  const memory = commemorations[month + "-" + day];
  if (memory) secondary.push(memory[lang === "ru" ? 0 : 1]);
  const art = events.map(event => feastArt[event.id]).find(Boolean)
    ?? devotionalArt[((month - 1) * 31 + day - 1) % devotionalArt.length];
  const civilKey = [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map(value => String(value).padStart(2, "0")).join("-");
  return { major, secondary, fast: fast?.[lang], art, source: data.calendarSource + "/" + civilKey };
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
