import type { CSSProperties } from "react";
import { OrthodoxMark } from "./OrthodoxMark";
import { ORTHODOX_READING_MODES, orthodoxChurchDay, orthodoxReadingArt, orthodoxReadingMode, orthodoxWideReadingArt, type OrthodoxReadingMode, type OrthodoxReadingPreference } from "./orthodox-daily";
import copy from "./orthodox-desktop-copy.json";
import { orthodoxJulianDate } from "./orthodox-calendar";
import orthodoxContent from "./orthodox-desktop-content.json";
import type { Language } from "./i18n";
import "./orthodox-worship.css";


export function OrthodoxReadingSettings({ language, preference }: { language: Language; preference: OrthodoxReadingPreference }) {
  const [label, ...options] = copy[language];
  return <section className="account-preferences sunna-prayer-settings" aria-labelledby="orthodox-reading-label" data-no-translate>
    <h3 id="orthodox-reading-label">{label}</h3>
    <label className="sunna-school-choice">
      <select aria-label={label} value={preference.mode} onChange={event => preference.onChange(orthodoxReadingMode(event.currentTarget.value))}>
        {ORTHODOX_READING_MODES.map((mode, index) => <option key={mode} value={mode}>{options[index]}</option>)}
      </select>
    </label>
  </section>;
}

export function OrthodoxReading({ date, language, mode, basePath }: { date: Date; language: Language; mode: OrthodoxReadingMode; basePath: string }) {
  const labels = copy[language];
  const contentLanguage = language === "ru" ? "ru" : "en";
  const { month, day } = orthodoxJulianDate(date);
  const readings = orthodoxContent.readings[mode];
  const [quote, attribution] = readings[((month - 1) * 31 + day - 1) % readings.length][contentLanguage];
  const wideArtwork = orthodoxWideReadingArt(orthodoxReadingArt(date, mode));
  const media = basePath + "/orthodox/media/";
  return <section className="orthodox-reading" aria-label={labels[0]} data-orthodox-reading={mode} data-wide-scene={Boolean(wideArtwork)} data-no-translate
    style={{ "--orthodox-reading-scene": `url("${media}${wideArtwork ?? `reading-${mode}.webp`}")` } as CSSProperties}>
    <div className="orthodox-reading-copy">
      <p className="eyebrow">{labels[0]} · {labels[ORTHODOX_READING_MODES.indexOf(mode) + 1]}</p>
      <figure lang={contentLanguage}>
        <blockquote>{quote}</blockquote>
        <figcaption>{attribution}</figcaption>
      </figure>
    </div>
  </section>;
}

export function OrthodoxDayDetails({ date, language }: { date: Date; language: Language }) {
  const details = orthodoxChurchDay(date, language);
  const labels = copy[language];
  return <section className="orthodox-day-details" aria-label={labels[4]} data-no-translate>
    <h3><OrthodoxMark />{labels[4]}</h3>
    {details.major.map(name => <strong key={name}>{name}</strong>)}
    {details.secondary.map(name => <span key={name}>{name}</span>)}
    {details.fast ? <p>{details.fast}</p> : null}
    <a href={details.source} target="_blank" rel="noreferrer">{labels[6]}</a>
  </section>;
}
