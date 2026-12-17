"use client";

import { lazy, Suspense, useMemo, useState } from "react";
import { useDeviceClock } from "./device-clock";
import { ExperimentalIcon } from "./ExperimentalIcon";
import { translateText, type Language } from "./i18n";
import { formatDeviceSolarTime, type DeviceLocation } from "./solar-times";
import { shiftCalendarDay } from "./sunna-calendar";
import copy from "./sunna-copy.json";
import { prayerNames } from "./sunna-terms.json";
import quran from "./sunna-quran.json";
import { readQuranBookmarks, saveQuranBookmarks } from "./sunna-quran-reader";
import sunnaReaderCopy from "./sunna-reader-copy.json";
import { sunnaCountdown, sunnaLocalDay, sunnaPrayerDay, sunnaQibla } from "./sunna-worship";
import { sunnaMadhhabName, type SunnaMadhhab } from "./sunna-settings";
import type { TimeFormat } from "./time-format";


type Passage = typeof quran.passages[number];
const SunnaQuranReader = lazy(() => import("./SunnaQuranReader"));
const reference = (passage: Passage) => `${passage.chapter}:${passage.verses[0].number}`;
const readingLink = (passage: Passage, language: Language) => `https://quran.com/${language === "ru" ? "ru/" : ""}${reference(passage).replace(":", "/")}`;
const passageLabel = (passage: Passage) => reference(passage) + (passage.verses.length > 1 ? `–${passage.verses.at(-1)?.number}` : "");

function QuranReading({ passage, language }: { passage: Passage; language: Language }) {
  const summaryLanguage = language === "ru" ? "ru" : "en";
  return <>
    <blockquote lang="ar" dir="rtl" className="sunna-arabic">
      {passage.verses.map(verse => <p key={verse.number}>{verse.arabic} <span aria-label={String(verse.number)}>﴿{new Intl.NumberFormat("ar").format(verse.number)}﴾</span></p>)}
    </blockquote>
    <p><small>{copy[language].meaning}</small><br /><span lang={summaryLanguage}>{passage.summary[summaryLanguage]}</span></p>
    <div className="sunna-reading-links">
      <a href={readingLink(passage, language)} target="_blank" rel="noreferrer">{copy[language].quran} · {passageLabel(passage)} ↗</a>
      <a href={quran.source} target="_blank" rel="noreferrer">Tanzil Project · CC BY 3.0</a>
    </div>
  </>;
}

function savePrayerReminders(times: ReturnType<typeof sunnaPrayerDay>, names: typeof prayerNames.en) {
  const stamp = (date: Date) => date.toISOString().replace(/[-:]|\.\d{3}/g, "");
  const created = stamp(new Date());
  const events = times.flatMap(({ name, at }) => [
    "BEGIN:VEVENT", `UID:${name}-${stamp(at)}@genesiscalendar.com`, `DTSTAMP:${created}`, `DTSTART:${stamp(at)}`,
    `SUMMARY:${names[name]}`, "BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:PT0M", `DESCRIPTION:${names[name]}`, "END:VALARM", "END:VEVENT",
  ]);
  const content = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//GENESIS//Sunna//EN", ...events, "END:VCALENDAR", ""].join("\r\n");
  const url = URL.createObjectURL(new Blob([content], { type: "text/calendar;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "Genesis-Sunna.ics";
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

type Props = {
  owner: string; language: Language; timeFormat: TimeFormat; timeZone: string;
  place: DeviceLocation | null; exactCity: boolean; cityName?: string; school: SunnaMadhhab;
  full?: boolean; onOpen: () => void; onChooseCity: () => void;
};

export default function SunnaWorship({
  owner, language, timeFormat, timeZone, place, exactCity, cityName, school, full = false, onOpen, onChooseCity,
}: Props) {
  const clock = useDeviceClock();
  const [bookmarks, setBookmarks] = useState(() => readQuranBookmarks(owner));
  const [bookmarkError, setBookmarkError] = useState(false);
  const [reader, setReader] = useState<{ target: string | null } | null>(null);
  const ui = copy[language];
  const reading = sunnaReaderCopy[language];
  const t = (text: string) => translateText(text, language);
  const names = prayerNames[language === "ru" || language === "ar" ? language : "en"];
  const civilDay = clock ? sunnaLocalDay(clock.now, timeZone).getTime() : null;
  const practice = useMemo(() => {
    if (civilDay === null || !place) return { times: [], nextDay: [], bearing: null };
    const day = new Date(civilDay);
    return {
      times: sunnaPrayerDay(day, place, school),
      nextDay: sunnaPrayerDay(shiftCalendarDay(day, 1), place, school),
      bearing: sunnaQibla(place),
    };
  }, [civilDay, place, school]);
  const day = civilDay === null ? null : new Date(civilDay);
  const dayIndex = day ? Date.UTC(day.getFullYear(), day.getMonth(), day.getDate()) / 86400000 : 0;
  const passage = quran.passages[((dayIndex % quran.passages.length) + quran.passages.length) % quran.passages.length];
  const verseId = reference(passage);
  const marked = bookmarks.includes(verseId);
  const upcoming = clock && practice.times.length ? [...practice.times, ...practice.nextDay].find(({ at }) => at > clock.now) : undefined;
  const suhoor = practice.times[0]?.at;
  const iftar = practice.times.find(({ name }) => name === "maghrib")?.at;
  const prayerTime = (at: Date) => formatDeviceSolarTime(at, timeZone, timeFormat);
  const time = (at: Date) => <time dateTime={at.toISOString()}>{prayerTime(at)}</time>;
  const toggleBookmark = (id: string) => {
    const stored = readQuranBookmarks(owner);
    const next = stored.includes(id) ? stored.filter(item => item !== id) : [...stored, id];
    const saved = saveQuranBookmarks(owner, next);
    if (saved) setBookmarks(next);
    setBookmarkError(!saved);
  };
  const dateLabel = clock ? new Intl.DateTimeFormat(language, { dateStyle: "medium", timeZone }).format(clock.now) : "";
  const prayersLabel = `${ui.prayer} · ${dateLabel}`;
  const currentTime = clock?.now.getTime() ?? 0;
  const reminders = practice.times.filter(({ at }) => at.getTime() > currentTime);
  const availableReminders = reminders.length ? reminders : practice.nextDay;

  return <div className="sunna-worship" data-sunna-view={full ? "ibadat" : "today"} data-no-translate>
    {full ? <header className="sunna-worship-heading"><h1>{ui.ibadat}</h1></header> : null}
    {full ? <section className="sunna-card sunna-quran-entry" aria-labelledby="sunna-quran-entry">
      <div><h2 id="sunna-quran-entry">{reading.library}</h2><p>{reading.suras} · 114 · {reading.juzs} · 30</p></div>
      <button type="button" className="secondary-button" onClick={() => setReader({ target: null })}>
        <ExperimentalIcon name="book-open" />{t("Открыть")}
      </button>
    </section> : null}
    <section className="sunna-card" aria-label={prayersLabel}>
      <header className="sunna-card-heading">
        <div><h2>{ui.prayer}</h2><p>{cityName ? `${cityName} · ` : ""}{dateLabel} · <bdi>{timeZone}</bdi></p></div>
        {upcoming && clock ? <span className="sunna-countdown"><small>{names[upcoming.name]} · {time(upcoming.at)}</small>
          <output role="timer" dir="ltr">{sunnaCountdown(upcoming.at.getTime() - clock.now.getTime())}</output></span> : null}
      </header>
      {practice.times.length ? <dl className="sunna-times">{practice.times.map(({ name, at }) =>
        <div key={name} data-next={upcoming?.at === at || undefined}><dt>{names[name]}</dt><dd>{time(at)}</dd></div>)}</dl>
        : <p>{!place ? ui.chooseCity : ui.unavailable}</p>}
      {suhoor && iftar ? <p className="sunna-fasting-summary"><span>{ui.suhur} {time(suhoor)}</span><span>{ui.iftar} {time(iftar)}</span></p> : null}
      <div className="sunna-reading-links">
        <button type="button" className="secondary-button" onClick={onChooseCity}>{ui.chooseCity}</button>
        {!full ? <button type="button" className="secondary-button" onClick={onOpen}>{ui.ibadat}</button> : null}
      </div>
      {practice.times.length ? <p className="sunna-method"><small>{ui.calculation}<br />{exactCity ? "MWL" : "≈ MWL"} · {ui.school} · <bdi>{sunnaMadhhabName(school, language)} · {names.asr}</bdi> · <a href="https://github.com/batoulapps/adhan-js#method" target="_blank" rel="noreferrer">Adhan</a> · <a href="/sunna-sources.txt">MIT / CC BY 3.0</a></small></p> : null}
    </section>
    <section className="sunna-card" aria-label={ui.dailyVerse}>
      <header className="sunna-card-heading"><div><h2>{ui.dailyVerse}</h2><p>{ui.quran} · {passageLabel(passage)}</p></div>
        <button className="icon-button sunna-bookmark" type="button" aria-pressed={marked} aria-label={ui.bookmarks} title={ui.bookmarks} onClick={() => toggleBookmark(verseId)}><ExperimentalIcon name="bookmark" /></button>
      </header>
      <QuranReading passage={passage} language={language} />
      <button type="button" className="secondary-button sunna-open-verse" onClick={() => setReader({ target: verseId })}>{reading.readInSura}</button>
      {bookmarkError ? <small role="status">{t("Не удалось сохранить изменения")}</small> : null}
    </section>
    {full ? <section className="sunna-card sunna-practice" aria-label={ui.ibadat}>
      <details><summary>{ui.dhikr}</summary>
        {quran.passages.filter(item => ["33:41", "3:8", "2:201"].includes(reference(item))).map(item =>
          <article key={reference(item)}><QuranReading passage={item} language={language} /></article>)}
      </details>
      <details><summary>{ui.qibla}</summary>
        {practice.bearing === null ? <p>{ui.chooseCity}</p> : <div className="sunna-qibla" dir="ltr">
          <span className="sunna-compass" aria-hidden="true"><small>N</small><span style={{ transform: `rotate(${practice.bearing}deg)` }}>↑</span></span>
          <strong>{practice.bearing}°</strong><small>↻ N</small>
        </div>}
      </details>
      <details><summary>{ui.fast}</summary>
        {suhoor && iftar ? <p className="sunna-fasting-summary"><span>{ui.suhur} {time(suhoor)}</span><span>{ui.iftar} {time(iftar)}</span></p> : <p>{ui.unavailable}</p>}
      </details>
      <details><summary>{t("Напоминания")}</summary>
        {availableReminders.length ? <button type="button" className="secondary-button" onClick={() => savePrayerReminders(availableReminders, names)}>{t("Скачать календарь")} · ICS</button> : <p>{ui.unavailable}</p>}
      </details>
    </section> : null}
    {reader ? <Suspense fallback={<p role="status">{t("Загрузка…")}</p>}>
      <SunnaQuranReader owner={owner} language={language} target={reader.target} bookmarks={bookmarks} onBookmark={toggleBookmark}
        bookmarkError={bookmarkError} onClose={() => setReader(null)} />
    </Suspense> : null}
  </div>;
}
