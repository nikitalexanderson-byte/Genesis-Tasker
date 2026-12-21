"use client";

import { useState } from "react";
import type { Language } from "./i18n";
import { orthodoxObservance } from "./orthodox-calendar";
import data from "./orthodox-calendar-data.json";
import prayers from "./orthodox-prayers.json";
import icons from "./orthodox-icons.json";
import uiCopy from "./orthodox-ui-copy.json";
import readerCopy from "./orthodox-reader-copy.json";
import sources from "../public/orthodox/media/sources.json";
import "./orthodox-worship.css";
import { HeaderSectionSwitch } from "./HeaderSectionSwitch";

const sections = ["icons", "prayers", "feasts"] as const;
type Section = typeof sections[number];

function civilKey(date: Date) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part, index) => String(part).padStart(index === 0 ? 4 : 2, "0")).join("-");
}

export default function OrthodoxWorship({ date, language, basePath, full = false, onOpen }: {
  date: Date;
  language: Language;
  basePath: string;
  full?: boolean;
  onOpen: () => void;
}) {
  const contentLanguage = language === "ru" ? "ru" : "en";
  const [church, , , feasts, prayersLabel, iconsLabel] = uiCopy[language];
  const [saints, sourceLabel, todayLabel, searchLabel] = readerCopy[language];
  const tabLabels = { feasts, prayers: prayersLabel, icons: iconsLabel };
  const [section, setSection] = useState<Section>("icons");
  const [search, setSearch] = useState("");
  const format = new Intl.DateTimeFormat(language, { day: "numeric", month: "long" });
  const current = orthodoxObservance(date);
  const upcoming = full && section === "feasts" ? Array.from({ length: 31 }, (_, index) => {
    const dateToDisplay = new Date(date.getFullYear(), date.getMonth(), date.getDate() + index, 12);
    return { date: dateToDisplay, ...orthodoxObservance(dateToDisplay) };
  }).filter(day => day.events.length || day.fast) : [];
  const recentPrayer = current.events.some(event => event.id === "pascha") ? prayers.at(-1)! : prayers[0];
  const iconQuery = search.trim().toLocaleLowerCase(language);

  if (!full) return <section className="orthodox-worship">
    <h2>{todayLabel}</h2>
    {current.events.map(event => <p key={event.id} lang={contentLanguage}><strong>{event[contentLanguage]}</strong></p>)}
    {current.fast ? <p lang={contentLanguage}>{current.fast[contentLanguage]}</p> : null}
    <div className="orthodox-worship-links">
      <button className="secondary-button" type="button" onClick={onOpen}>{church}</button>
      <a href={`${data.calendarSource}/${civilKey(date)}`} target="_blank" rel="noreferrer">{saints}</a>
    </div>
  </section>;

  return <section className="orthodox-worship">
    <header>
      <h1>{church}</h1>
      <p lang={contentLanguage}>{data.tradition[contentLanguage]}</p>
    </header>
    <HeaderSectionSwitch label={church} sections={sections.map(item => ({
      id: "orthodox-section-" + item, label: tabLabels[item], icon: item === "icons" ? "image" : item === "prayers" ? "book-open" : "section-month",
      active: section === item, onSelect: () => setSection(item),
    }))} />
    {section === "feasts" ? <>
      <h2>{feasts}</h2>
      <ul className="orthodox-observances">
        {upcoming.map(day => <li key={civilKey(day.date)}>
          <time dateTime={civilKey(day.date)}>{format.format(day.date)}</time>
          <div lang={contentLanguage}>
            {day.events.map(event => <strong key={event.id}>{event[contentLanguage]}</strong>)}
            {day.fast ? <span>{day.fast[contentLanguage]}</span> : null}
          </div>
        </li>)}
      </ul>
      <a href={`${data.calendarSource}/${civilKey(date)}`} target="_blank" rel="noreferrer">{saints}</a>
    </> : null}
    {section === "prayers" ? <>
      <h2>{prayersLabel}</h2>
      {[recentPrayer, ...prayers.filter(prayer => prayer.id !== recentPrayer.id)].map(prayer => (
        <details key={prayer.id} lang={contentLanguage}>
          <summary>{prayer[contentLanguage].title}</summary>
          <p>{prayer[contentLanguage].text}</p>
        </details>
      ))}
    </> : null}
    {section === "icons" ? <>
      <h2>{iconsLabel}</h2>
      <label>{searchLabel}<input type="search" value={search} onChange={event => setSearch(event.currentTarget.value)} /></label>
      <ul className="orthodox-icon-grid">
        {icons.filter(icon => [icon.ru, icon.en].some(name => name.toLocaleLowerCase(language).includes(iconQuery))).map(icon => {
          const source = sources.find(item => item.file === icon.file)!;
          return <li key={icon.file}>
            <figure>
              {/* eslint-disable-next-line @next/next/no-img-element -- shared licensed artwork is served by GENESIS. */}
              <img src={`${basePath}/orthodox/media/${icon.file}`} alt={icon[contentLanguage]} loading="lazy" />
              <figcaption><span lang={contentLanguage}>{icon[contentLanguage]}</span> <a href={source.url} target="_blank" rel="noreferrer">{sourceLabel}</a></figcaption>
            </figure>
          </li>;
        })}
      </ul>
      <a href={data.saintsSource} target="_blank" rel="noreferrer">{saints} · OCA</a>
    </> : null}
  </section>;
}
