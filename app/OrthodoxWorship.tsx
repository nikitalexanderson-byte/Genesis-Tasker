"use client";

import { useState } from "react";
import type { Language } from "./i18n";
import prayers from "./orthodox-prayers.json";
import prayerLinks from "./orthodox-prayer-links.json";
import worshipCopy from "./orthodox-worship-copy.json";
import uiCopy from "./orthodox-ui-copy.json";
import OrthodoxIconLibrary from "./OrthodoxIconLibrary";
import "./orthodox-worship.css";

const prayerBookUrl = "https://azbyka.ru/molitvoslov/";

export default function OrthodoxWorship({ date, language, basePath, section }: {
  date: Date; language: Language; basePath: string; section: "icons" | "prayers";
}) {
  const local = language === "ru" ? "ru" : "en";
  const [, , , prayerSearch, libraryLabel, prayersEmpty] = worshipCopy[local];
  const [church, , , , prayersLabel, iconsLabel] = uiCopy[language];
  const [prayerQuery, setPrayerQuery] = useState("");
  const normalize = (value: string) => value.toLocaleLowerCase(language).normalize("NFD").replace(/\p{Diacritic}/gu, "");
  const term = normalize(prayerQuery.trim());
  const matchingPrayers = prayers.filter(prayer => [prayer.ru, prayer.en].some(copy =>
    normalize(copy.title + " " + copy.text).includes(term)));
  const matchingLinks = prayerLinks.map(([title, entries]) => [title, (entries as string[][])
    .filter(([name]) => normalize(name).includes(term))] as const).filter(([, entries]) => entries.length);
  const activeTitle = section === "icons" ? iconsLabel : prayersLabel;

  return <section className="orthodox-worship" id="orthodox-worship-panel" role="tabpanel"
    aria-labelledby={"orthodox-section-" + section} data-no-translate>
    <header>
      <p className="eyebrow">{church}</p>
      <h1>{activeTitle}</h1>
    </header>
    <OrthodoxIconLibrary date={date} language={language} basePath={basePath} active={section === "icons"} />
    {section === "prayers" ? <>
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
    </> : null}
  </section>;
}
