"use client";

import { useState } from "react";
import type { Language } from "./i18n";
import data from "./orthodox-calendar-data.json";
import prayers from "./orthodox-prayers.json";
import prayerLinks from "./orthodox-prayer-links.json";
import icons from "./orthodox-icons.json";
import iconReadings from "./orthodox-icon-readings.json";
import worshipCopy from "./orthodox-worship-copy.json";
import uiCopy from "./orthodox-ui-copy.json";
import readerCopy from "./orthodox-reader-copy.json";
import sources from "../public/orthodox/media/sources.json";
import "./orthodox-worship.css";



const iconSources = new Map(sources.map(source => [source.file, source]));
const prayerBookUrl = "https://azbyka.ru/molitvoslov/";
const iconLibraryUrl = "https://commons.wikimedia.org/wiki/Category:Icons_of_saints_by_alphabet";

function IconFigure({ icon, basePath, language, eager = false }: {
  icon: (typeof icons)[number]; basePath: string; language: Language; eager?: boolean;
}) {
  const local = language === "ru" ? "ru" : "en";
  const source = iconSources.get(icon.file);
  return <figure lang={local}>
    {/* eslint-disable-next-line @next/next/no-img-element -- Local licensed reproductions use their original aspect ratios. */}
    <img src={basePath + "/orthodox/media/" + icon.file} alt={icon[local]} loading={eager ? "eager" : "lazy"} decoding="async" />
    <figcaption>{icon[local]}{source ? <small>
      <a href={source.url} target="_blank" rel="noreferrer">{readerCopy[language][1]}</a>
      {" · "}{source.artist}{" · "}
      {source.licenseUrl ? <a href={source.licenseUrl} target="_blank" rel="noreferrer">{source.license}</a> : source.license}
    </small> : null}</figcaption>
  </figure>;
}

export default function OrthodoxWorship({ date, language, basePath, section }: {
  date: Date; language: Language; basePath: string; section: "icons" | "prayers";
}) {
  const local = language === "ru" ? "ru" : "en";
  const ru = local === "ru";
  const [iconToday, iconsEmpty, archiveLabel, prayerSearch, libraryLabel, prayersEmpty] = worshipCopy[local];
  const [church, , , , prayersLabel, iconsLabel] = uiCopy[language];
  const [saints, , , iconSearch] = readerCopy[language];
  const [iconQuery, setIconQuery] = useState("");
  const [prayerQuery, setPrayerQuery] = useState("");
  const includes = (value: string, query: string) => value.toLocaleLowerCase(language)
    .normalize("NFD").replace(/\p{Diacritic}/gu, "").includes(query.trim().toLocaleLowerCase(language).normalize("NFD").replace(/\p{Diacritic}/gu, ""));
  const matches = icons.filter(icon => includes(icon.ru, iconQuery) || includes(icon.en, iconQuery));
  const day = Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000);
  const featured = icons[((day * 19) % icons.length + icons.length) % icons.length];
  const [guideRu, guideEn, reference] = iconReadings[featured.guide as keyof typeof iconReadings];
  const matchingPrayers = prayers.filter(prayer => [prayer.ru, prayer.en].some(copy => includes(copy.title + " " + copy.text, prayerQuery)));
  const matchingLinks = prayerLinks.map(([title, entries]) => [title, (entries as string[][])
    .filter(([name]) => includes(name, prayerQuery))] as const).filter(([, entries]) => entries.length);
  const activeTitle = section === "icons" ? iconsLabel : prayersLabel;

  return <section className="orthodox-worship" id="orthodox-worship-panel" role="tabpanel"
    aria-labelledby={"orthodox-section-" + section} data-no-translate>
    <header>
      <p className="eyebrow">{church}</p>
      <h1>{activeTitle}</h1>
    </header>
    {section === "icons" ? <>
      <article className="orthodox-featured-icon" data-icon-of-day={featured.file}>
        <IconFigure icon={featured} basePath={basePath} language={language} eager />
        <div lang={local}>
          <h2>{iconToday}</h2>
          <a href={ru ? "https://azbyka.ru/biblia/?" + reference : "https://www.biblegateway.com/passage/?search=" + encodeURIComponent(reference) + "&version=WEB"} target="_blank" rel="noreferrer">
            {ru ? guideRu : guideEn}
          </a>
        </div>
      </article>
      <label>{iconSearch}<input type="search" value={iconQuery} onChange={event => setIconQuery(event.currentTarget.value)} /></label>
      {matches.length ? <ul className="orthodox-icon-grid">{matches.map(icon => <li key={icon.file}>
        <IconFigure icon={icon} basePath={basePath} language={language} />
      </li>)}</ul> : <p role="status" lang={local}>{iconsEmpty}</p>}
      <nav className="orthodox-worship-links" lang={local}>
        <a href={iconLibraryUrl} target="_blank" rel="noreferrer">{archiveLabel}</a>
        <a href={data.saintsSource} target="_blank" rel="noreferrer">{saints} · OCA</a>
      </nav>
    </> : <>
      <label lang={local}>{prayerSearch}<input type="search" value={prayerQuery} onChange={event => setPrayerQuery(event.currentTarget.value)} /></label>
      {matchingPrayers.map(prayer => <details key={prayer.id} lang={local}>
        <summary>{prayer[local].title}</summary>
        <p>{prayer[local].text}</p>
      </details>)}
      <section className="orthodox-prayer-library" aria-labelledby="orthodox-library-title">
        <h2 id="orthodox-library-title" lang={local}>{libraryLabel}</h2>
        {matchingLinks.map(([title, entries]) => <details key={String(title)} lang="ru" open={prayerQuery.trim() ? true : undefined}>
          <summary>{String(title)} <small>({entries.length})</small></summary>
          <ul>{entries.map(([name, path]) => <li key={path}><a href={prayerBookUrl + path} target="_blank" rel="noreferrer">{name}</a></li>)}</ul>
        </details>)}
        {!matchingPrayers.length && !matchingLinks.length ? <p role="status" lang={local}>{prayersEmpty}</p> : null}
      </section>
    </>}
  </section>;
}
