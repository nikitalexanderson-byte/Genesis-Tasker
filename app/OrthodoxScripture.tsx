"use client";

import { useEffect, useRef, useState } from "react";
import { translateText, type Language } from "./i18n";
import { iconMatches, normalizeIconSearch } from "./orthodox-icon-library";
import { orthodoxJulianDate } from "./orthodox-calendar";
import copyByLanguage from "./orthodox-scripture-copy.json";
import libraryCopy from "./orthodox-icon-library-copy.json";
import readerCopy from "./orthodox-reader-copy.json";
import lives from "./orthodox-saints-lives.json";
import menaionIndex from "./orthodox-lives-index.json";
import "./orthodox-scripture.css";

type Edition = "synodal" | "asv";
type Gospel = { name: string; chapters: [number, string][][] };
const editions: Record<Edition, { label: string; language: "ru" | "en"; titles: string[] }> = {
  synodal: { label: "Синодальный перевод", language: "ru", titles: ["Матфей", "Марк", "Лука", "Иоанн"] },
  asv: { label: "American Standard Version", language: "en", titles: ["Matthew", "Mark", "Luke", "John"] },
};
const chapterCounts = [28, 16, 24, 21];
const lifeIndex = (menaionIndex as [string,number,string][]).map(([day, block, title]) =>
  ({day, block, title, search:normalizeIconSearch(title)}));
const churchLivesUrl = "https://www.oca.org/saints/lives/";
const menaionSource = "https://ru.wikisource.org/wiki/Жития_святых_по_изложению_свт._Димитрия_Ростовского";
type MenaionDay = { date: string; source: string; edition: string; blocks: ["p" | "h", string][] };

function MenaionReading({ day, basePath, language, target }: {
  day: string; basePath: string; language: Language; target: number | null;
}) {
  const [reading, setReading] = useState<MenaionDay | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const ru = language === "ru";
  useEffect(() => {
    const request = new AbortController();
    fetch(basePath + "/orthodox/lives/v1/" + day + ".json", { signal: request.signal })
      .then(async response => {
        if (!response.ok) throw new Error("Missing Menaion entry");
        const content = await response.json() as MenaionDay;
        if (content.date !== day || !Array.isArray(content.blocks)) throw new Error("Invalid Menaion entry");
        return content;
      })
      .then(setReading, () => { if (!request.signal.aborted) setUnavailable(true); });
    return () => request.abort();
  }, [basePath, day]);
  useEffect(() => {
    if (reading && target !== null) document.getElementById("orthodox-menaion-" + target)?.scrollIntoView({block:"start"});
  }, [reading, target]);
  return <article className="orthodox-scripture-reading orthodox-menaion">
    <header className="orthodox-scripture-heading">
      <h2>{ru ? "Четьи-Минеи Димитрия Ростовского" : "Lives by Demetrius of Rostov"}</h2>
      <a href={reading?.source ?? menaionSource} target="_blank" rel="noreferrer">{readerCopy[language][1]} · {ru ? "Викитека" : "Wikisource"}</a>
    </header>
    {reading ? <div className="orthodox-menaion-text" lang="ru" dir="ltr">
      {reading.blocks.map(([kind, text], index) => kind === "h" ? <h3 key={index} id={"orthodox-menaion-" + index}>{text}</h3> : <p key={index}>{text}</p>)}
      {reading.edition ? <small>{reading.edition}</small> : null}
    </div> : <p role="status">{unavailable ?
      (ru ? "Откройте текст в Викитеке по ссылке на источник." : "Use the source link to read the text in Wikisource.") :
      translateText("Загрузка…", language)}</p>}
  </article>;
}

function datePath(date: Date) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map(part => String(part).padStart(2, "0")).join("/");
}

export default function OrthodoxScripture({ section, language, date, basePath }: {
  section: "gospel" | "lives"; language: Language; date: Date; basePath: string;
}) {
  const local = language === "ru" ? "ru" : "en";
  const copy = copyByLanguage[language];
  const navigationCopy = libraryCopy[language];
  const sourceLabel = readerCopy[language][1];
  const [edition, setEdition] = useState<Edition>(local === "ru" ? "synodal" : "asv");
  const [book, setBook] = useState(0);
  const [chapter, setChapter] = useState(1);
  const [query, setQuery] = useState("");
  const [saintId, setSaintId] = useState<string | null>(null);
  const [menaionTarget, setMenaionTarget] = useState<number | null>(null);
  const [volumes, setVolumes] = useState<Record<string, Gospel | "unavailable">>({});
  const [readingDate, setReadingDate] = useState(() => {
    const {day, month} = orthodoxJulianDate(date);
    return {day, month};
  });
  const chapterHeading = useRef<HTMLHeadingElement>(null);
  const numeral = new Intl.NumberFormat(language);
  const bookKey = edition + "/" + book;
  const volume = volumes[bookKey];
  useEffect(() => {
    if (section !== "gospel" || volume) return;
    const request = new AbortController();
    fetch(basePath + "/orthodox/gospel/v1/" + bookKey + ".json", { signal: request.signal }).then(async response => {
      if (!response.ok) throw new Error("Missing Gospel text");
      const gospel = await response.json() as Gospel;
      if (gospel.name !== editions[edition].titles[book] || gospel.chapters.length !== chapterCounts[book]) throw new Error("Invalid Gospel text");
      return gospel;
    }).then(gospel => {
      if (!request.signal.aborted) setVolumes(current => ({...current, [bookKey]:gospel}));
    }, () => {
      if (!request.signal.aborted) setVolumes(current => ({...current, [bookKey]:"unavailable"}));
    });
    return () => request.abort();
  }, [basePath, book, bookKey, edition, section, volume]);
  const term = normalizeIconSearch(query);
  const saintResults = lives.filter(life => iconMatches(normalizeIconSearch(
    [life.name.ru, life.name.en, life.text[local]].join(" ")), term));
  const saint = saintId ? saintResults.find(life => life.id === saintId) : undefined;
  const historicalResults = term ? lifeIndex.filter(life => iconMatches(life.search, term)).slice(0, 40) : [];
  const dateMonths = new Intl.DateTimeFormat(language, {month:"long", timeZone:"UTC"});
  const archiveDay = [readingDate.month, readingDate.day].map(value => String(value).padStart(2, "0")).join("-");
  const daysInMonth = (month: number) => new Date(Date.UTC(2024, month, 0)).getUTCDate();

  function readChapter(next: number) {
    setChapter(next);
    chapterHeading.current?.scrollIntoView({block:"start"});
  }

  return <section className="orthodox-scripture orthodox-worship" id="orthodox-scripture-panel" role="tabpanel"
    aria-labelledby={"orthodox-scripture-" + section} data-no-translate>
    <header><h1>{copy[section]}</h1></header>
    {section === "gospel" ? <div className="orthodox-scripture-layout">
      <div className="orthodox-scripture-controls">
        <label>{copy.translation}
          <select value={edition} onChange={event => setEdition(event.currentTarget.value === "asv" ? "asv" : "synodal")}>
            <option value="synodal" lang="ru">{editions.synodal.label}</option>
            <option value="asv" lang="en">{editions.asv.label}</option>
          </select>
        </label>
        <label>{copy.book}
          <select value={book} lang={editions[edition].language} onChange={event => { setBook(Number(event.currentTarget.value)); setChapter(1); }}>
            {editions[edition].titles.map((title, index) => <option key={title} value={index}>{title}</option>)}
          </select>
        </label>
        <nav className="orthodox-scripture-chapters" aria-label={copy.chapter}>
          {Array.from({ length: chapterCounts[book] }, (_, index) => {
            const value = index + 1;
            return <button key={value} type="button" className="secondary-button" aria-label={copy.chapter + " " + numeral.format(value)}
              aria-current={chapter === value ? "true" : undefined} onClick={() => readChapter(value)}>{numeral.format(value)}</button>;
          })}
        </nav>
      </div>
      <article className="orthodox-scripture-reading">
        <header className="orthodox-scripture-heading">
          <h2 ref={chapterHeading}><span lang={editions[edition].language}>{editions[edition].titles[book]}</span> · {copy.chapter} {numeral.format(chapter)}</h2>
          <a href={"https://api.getbible.net/v2/" + edition + "/" + (40 + book) + ".json"} target="_blank" rel="noreferrer">{sourceLabel}</a>
        </header>
        {volume && volume !== "unavailable" ? <ol className="orthodox-scripture-verses" lang={editions[edition].language} dir="ltr">
          {volume.chapters[chapter - 1].map(([number, verse]) => <li key={number}><sup>{number}</sup><span>{verse}</span></li>)}
        </ol> : <p role="status">{volume === "unavailable" ? translateText("Не удалось загрузить данные.", language) : translateText("Загрузка…", language)}</p>}
        <nav className="orthodox-scripture-pages" aria-label={copy.chapter}>
          <button type="button" className="secondary-button" disabled={chapter === 1} onClick={() => readChapter(chapter - 1)}>{navigationCopy.previous}</button>
          <button type="button" className="secondary-button" disabled={chapter === chapterCounts[book]} onClick={() => readChapter(chapter + 1)}>{navigationCopy.next}</button>
        </nav>
      </article>
    </div> : <div className="orthodox-scripture-layout">
      <div className="orthodox-scripture-controls">
        <a className="orthodox-scripture-source" href={churchLivesUrl + datePath(date)} target="_blank" rel="noreferrer">{copy.saintsToday}</a>
        <fieldset className="orthodox-menaion-date">
          <legend>{translateText("Юлианский календарь", language)}</legend>
          <label>{translateText("Месяц", language)}
            <select value={readingDate.month} onChange={event => {
              const month = Number(event.currentTarget.value);
              setReadingDate(current => ({month, day: Math.min(current.day, daysInMonth(month))}));
              setSaintId(null);
              setMenaionTarget(null);
            }}>{Array.from({length:12}, (_,index) => <option value={index + 1} key={index}>
              {dateMonths.format(new Date(Date.UTC(2024, index, 1)))}
            </option>)}</select>
          </label>
          <label>{translateText("День", language)}
            <select value={readingDate.day} onChange={event => {
              const day = Number(event.currentTarget.value);
              setReadingDate(current => ({...current, day}));
              setSaintId(null);
              setMenaionTarget(null);
            }}>{Array.from({length:daysInMonth(readingDate.month)},(_, index) => <option value={index + 1} key={index}>
              {numeral.format(index + 1)}
            </option>)}</select>
          </label>
        </fieldset>
        {saint ? <button type="button" className="secondary-button" onClick={() => setSaintId(null)}>
          {local === "ru" ? "Четьи-Минеи" : "Lives from the Menaion"}
        </button> : null}
        <label>{copy.findSaint}<input type="search" value={query} onChange={event => setQuery(event.currentTarget.value)} /></label>
        {saintResults.length || historicalResults.length ? <ul className="orthodox-saints-index">
          {saintResults.map(life => <li key={life.id} lang={local}><button type="button" className="secondary-button" aria-current={saint?.id === life.id ? "true" : undefined}
            onClick={() => setSaintId(life.id)}>{life.name[local]}</button></li>)}
          {historicalResults.map(life => <li key={life.day + "-" + life.block} lang="ru"><button type="button" className="secondary-button"
            aria-current={!saint && archiveDay === life.day && menaionTarget === life.block ? "true" : undefined}
            onClick={() => {
              const [month, day] = life.day.split("-").map(Number);
              setReadingDate({month,day});
              setMenaionTarget(life.block);
              setSaintId(null);
            }}>{life.title}</button></li>)}
        </ul> : <p role="status">{copy.saintsEmpty}</p>}
      </div>
      {saint ? <article className="orthodox-scripture-reading orthodox-saint-reading" lang={local}>
        <h2>{saint.name[local]}</h2>
        {"icon" in saint && saint.icon ?
          /* eslint-disable-next-line @next/next/no-img-element -- Local reproductions retain their original proportions. */
          <img src={basePath + "/orthodox/media/" + saint.icon} alt={saint.name[local]} decoding="async" /> : null}
        <p>{saint.text[local]}</p>
        <a className="orthodox-scripture-source" href={churchLivesUrl + date.getFullYear() + "/" + saint.day} target="_blank" rel="noreferrer">{sourceLabel} · OCA</a>
      </article> : <MenaionReading key={archiveDay} day={archiveDay} basePath={basePath} language={language} target={menaionTarget} />}
    </div>}
  </section>;
}
