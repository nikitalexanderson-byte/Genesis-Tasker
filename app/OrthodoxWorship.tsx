"use client";

import { useEffect, useRef, useState, type PointerEvent } from "react";
import { DialogCloseButton } from "./DialogCloseButton";
import { translateText, type Language } from "./i18n";
import data from "./orthodox-calendar-data.json";
import prayers from "./orthodox-prayers.json";
import prayerLinks from "./orthodox-prayer-links.json";
import icons from "./orthodox-icons.json";
import iconReadings from "./orthodox-icon-readings.json";
import iconDescriptions from "./orthodox-icon-descriptions.json";
import worshipCopy from "./orthodox-worship-copy.json";
import uiCopy from "./orthodox-ui-copy.json";
import readerCopy from "./orthodox-reader-copy.json";
import sources from "../public/orthodox/media/sources.json";
import "./orthodox-worship.css";



const iconSources = new Map(sources.map(source => [source.file, source]));
const descriptions: Readonly<Record<string, { ru: string; en: string }>> = iconDescriptions;
const prayerBookUrl = "https://azbyka.ru/molitvoslov/";
const iconLibraryUrl = "https://commons.wikimedia.org/wiki/Category:Icons_of_saints_by_alphabet";
type Icon = (typeof icons)[number];

function IconReading({ icon, local }: { icon: Icon; local: "ru" | "en" }) {
  const [guideRu, guideEn, reference] = iconReadings[icon.guide as keyof typeof iconReadings];
  const link = local === "ru" ? "https://azbyka.ru/biblia/?" + reference
    : "https://www.biblegateway.com/passage/?search=" + encodeURIComponent(reference) + "&version=WEB";
  return <a className="orthodox-icon-reading" href={link} target="_blank" rel="noreferrer">{local === "ru" ? guideRu : guideEn}</a>;
}

function IconDetails({ icon, basePath, language, onClose }: {
  icon: Icon; basePath: string; language: Language; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const local = language === "ru" ? "ru" : "en";
  const source = iconSources.get(icon.file);
  const description = descriptions[icon.file][local];
  useEffect(() => {
    const node = dialog.current;
    if (node && !node.open) {
      node.setAttribute("closedby", "any");
      node.showModal();
    }
  }, []);
  return <dialog ref={dialog} className="orthodox-icon-dialog" lang={local} aria-labelledby="orthodox-icon-title" data-dialog-header="none"
    onClose={onClose}>
    <article>
      <header>
        <h2 id="orthodox-icon-title">{icon[local]}</h2>
        <DialogCloseButton aria-label={translateText("Закрыть", language)} onClick={() => dialog.current?.close()} />
      </header>
      <div className="orthodox-icon-details">
        {/* eslint-disable-next-line @next/next/no-img-element -- Local licensed reproductions retain their original aspect ratios. */}
        <img src={basePath + "/orthodox/media/" + icon.file} alt={icon[local]} decoding="async" />
        <div>
          <p>{description}</p>
          <IconReading icon={icon} local={local} />
          {source ? <small className="orthodox-icon-credit">
            <a href={source.url} target="_blank" rel="noreferrer">{readerCopy[language][1]}</a>
            {" · "}{source.artist}{" · "}
            {source.licenseUrl ? <a href={source.licenseUrl} target="_blank" rel="noreferrer">{source.license}</a> : source.license}
          </small> : null}
        </div>
      </div>
    </article>
  </dialog>;
}

export default function OrthodoxWorship({ date, language, basePath, section }: {
  date: Date; language: Language; basePath: string; section: "icons" | "prayers";
}) {
  const local = language === "ru" ? "ru" : "en";
  const [iconToday, iconsEmpty, archiveLabel, prayerSearch, libraryLabel, prayersEmpty] = worshipCopy[local];
  const [church, , , , prayersLabel, iconsLabel] = uiCopy[language];
  const [saints, , , iconSearch] = readerCopy[language];
  const [iconQuery, setIconQuery] = useState("");
  const [prayerQuery, setPrayerQuery] = useState("");
  const [selectedIcon, setSelectedIcon] = useState<Icon | null>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  function cancelHover() { clearTimeout(hoverTimer.current); }
  useEffect(() => () => clearTimeout(hoverTimer.current), [section]);
  function previewIcon(event: PointerEvent<HTMLButtonElement>, icon: Icon) {
    if (event.pointerType !== "mouse") return;
    cancelHover();
    hoverTimer.current = setTimeout(() => setSelectedIcon(icon), 550);
  }
  function iconButton(icon: Icon, featured = false) {
    return <button type="button" className="orthodox-icon-open" aria-label={icon[local]} aria-haspopup="dialog"
      onPointerEnter={event => previewIcon(event, icon)} onPointerLeave={cancelHover} onPointerCancel={cancelHover}
      onClick={() => { cancelHover(); setSelectedIcon(icon); }}>
      <span className="orthodox-icon-art">
        {/* eslint-disable-next-line @next/next/no-img-element -- Local licensed reproductions retain their original aspect ratios. */}
        <img src={basePath + "/orthodox/media/" + icon.file} alt="" loading={featured ? "eager" : "lazy"} decoding="async" />
      </span>
      {featured ? null : <span className="orthodox-icon-name">{icon[local]}</span>}
    </button>;
  }
  const includes = (value: string, query: string) => value.toLocaleLowerCase(language)
    .normalize("NFD").replace(/\p{Diacritic}/gu, "").includes(query.trim().toLocaleLowerCase(language).normalize("NFD").replace(/\p{Diacritic}/gu, ""));
  const matches = icons.filter(icon => includes(icon.ru, iconQuery) || includes(icon.en, iconQuery));
  const day = Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000);
  const featured = icons[((day * 19) % icons.length + icons.length) % icons.length];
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
        {iconButton(featured, true)}
        <div className="orthodox-featured-copy" lang={local}>
          <p className="eyebrow">{iconToday}</p>
          <h2>{featured[local]}</h2>
          <p>{descriptions[featured.file][local]}</p>
          <IconReading icon={featured} local={local} />
        </div>
      </article>
      <label className="orthodox-icon-search">{iconSearch}<input type="search" value={iconQuery} onChange={event => setIconQuery(event.currentTarget.value)} /></label>
      {matches.length ? <ul className="orthodox-icon-grid" lang={local}>
        {matches.map(icon => <li key={icon.file}>{iconButton(icon)}</li>)}
      </ul> : <p role="status" lang={local}>{iconsEmpty}</p>}
      <nav className="orthodox-worship-links" lang={local}>
        <a href={iconLibraryUrl} target="_blank" rel="noreferrer">{archiveLabel}</a>
        <a href={data.saintsSource} target="_blank" rel="noreferrer">{saints} · OCA</a>
      </nav>
      {selectedIcon ? <IconDetails icon={selectedIcon} basePath={basePath} language={language} onClose={() => setSelectedIcon(null)} /> : null}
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
