"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ExperimentalIcon } from "./ExperimentalIcon";
import { translateText, type Language } from "./i18n";
import copy from "./sunna-copy.json";
import {
  loadQuranEdition, quranChapters, quranEditions, quranJuzs, quranReference, quranSearchKey,
  readQuranPosition, saveQuranPosition, type QuranEdition, type QuranLanguage,
} from "./sunna-quran-reader";
import sunnaReaderCopy from "./sunna-reader-copy.json";

const editionNames: Record<QuranLanguage, string> = {
  ar: "العربية", ru: "Русский", en: "English", fr: "Français", de: "Deutsch", es: "Español", tr: "Türkçe",
};
type View = "suras" | "juzs" | "bookmarks";
type EditionLoad = { language: QuranLanguage; retry: number; data: QuranEdition | null };
const normalizedChapterNames = quranChapters.map(item => quranSearchKey(`${item.arabic} ${item.name} ${item.ru}`));

function useEdition(language: QuranLanguage | null, retry: number) {
  const [result, setResult] = useState<EditionLoad | null>(null);
  useEffect(() => {
    if (!language) return;
    const controller = new AbortController();
    void loadQuranEdition(language, controller.signal).then(data => {
      if (!controller.signal.aborted) setResult({ language, retry, data });
    }).catch(() => {
      if (!controller.signal.aborted) setResult({ language, retry, data: null });
    });
    return () => controller.abort();
  }, [language, retry]);
  return result?.language === language && result.retry === retry ? result : null;
}

function QuranChapterName({ chapter, language }: { chapter: typeof quranChapters[number]; language: Language }) {
  return <><bdi lang="ar" className="sunna-sura-arabic">{chapter.arabic}</bdi>
    <strong>{language === "ru" ? chapter.ru : chapter.name}</strong>
    {language === "ru" ? <small>{chapter.name}</small> : null}</>;
}

function findVerses(query: string, editions: Array<QuranEdition | null | undefined>) {
  const reference = quranReference(query);
  if (reference) return [{ id: reference.id, text: "" }];
  if (query.length < 3 || /^\d+$/u.test(query)) return [];
  const results = new Map<string, { id: string; text: string }>();
  for (const edition of editions) {
    edition?.chapters.forEach((verses, chapterIndex) => verses.forEach(([text], verseIndex) => {
      const id = `${chapterIndex + 1}:${verseIndex + 1}`;
      if (!results.has(id) && quranSearchKey(text).includes(query)) results.set(id, { id, text });
    }));
  }
  return [...results.values()];
}

type Props = {
  owner: string; language: Language; target: string | null; bookmarks: string[];
  bookmarkError: boolean;
  onBookmark: (verse: string) => void; onClose: () => void;
};

export default function SunnaQuranReader({ owner, language, target, bookmarks, bookmarkError, onBookmark, onClose }: Props) {
  const ui = sunnaReaderCopy[language];
  const uiCommon = copy[language];
  const dialog = useRef<HTMLDialogElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const currentVerse = useRef("");
  const lastTarget = useRef("");
  const [saved] = useState(() => readQuranPosition(owner, language));
  const [resumeReference, setResumeReference] = useState(saved.reference);
  const [position, setPosition] = useState(() => quranReference(target));
  const [edition, setEdition] = useState(saved.edition);
  const [retry, setRetry] = useState(0);
  const [view, setView] = useState<View>("suras");
  const [search, setSearch] = useState("");
  const [jump, setJump] = useState("");
  const [invalidJump, setInvalidJump] = useState(false);
  const arabic = useEdition("ar", retry);
  const translation = useEdition(edition === "ar" ? null : edition, retry);
  const chapter = position ? quranChapters[position.chapter - 1] : null;
  const originalVerses = chapter && arabic?.data?.chapters[chapter.id - 1];
  const translatedVerses = chapter && translation?.data?.chapters[chapter.id - 1];

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const trigger = document.activeElement;
    element.showModal();
    return () => {
      element.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    if (!position || !originalVerses) return;
    const verse = body.current?.querySelector<HTMLElement>(`[data-quran-verse="${position.id}"]`);
    verse?.scrollIntoView({ block: "start" });
    verse?.focus({ preventScroll: true });
  }, [position, originalVerses]);

  useEffect(() => {
    if (position && lastTarget.current !== position.id) {
      lastTarget.current = position.id;
      currentVerse.current = position.id;
      saveQuranPosition(owner, position.id, edition);
    }
  }, [owner, position, edition]);

  const goTo = (id: string) => {
    const next = quranReference(id);
    if (next) setPosition(next);
  };
  const showLibrary = () => {
    if (currentVerse.current) setResumeReference(currentVerse.current);
    setPosition(null);
    setView("suras");
    body.current?.scrollTo(0, 0);
  };
  const rememberOnScroll = () => {
    if (!position || !body.current || !originalVerses) return;
    const top = body.current.getBoundingClientRect().top + 8;
    const next = Array.from(body.current.querySelectorAll<HTMLElement>("[data-quran-verse]"))
      .find(node => node.getBoundingClientRect().bottom > top)?.dataset.quranVerse;
    if (next && currentVerse.current !== next) {
      currentVerse.current = next;
      saveQuranPosition(owner, next, edition);
    }
  };
  const query = quranSearchKey(search);
  const searchLibrary = view === "suras" && position === null;
  const visibleChapters = quranChapters.filter(({ id }) =>
    !query || String(id) === query || normalizedChapterNames[id - 1].includes(query));
  const matchedVerses = searchLibrary ? findVerses(query, [translation?.data, arabic?.data]) : [];
  const sourceEditions = [arabic?.data, translation?.data].filter((value): value is QuranEdition => Boolean(value));
  const editionMissing = arabic?.data === null || translation?.data === null;

  return <dialog ref={dialog} className="sunna-quran-dialog" aria-label={ui.library} data-no-translate
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <div className="sunna-quran-layout">
      <header className="sunna-quran-toolbar">
        <div><h2>{ui.library}</h2><p>{ui.suras} · {quranChapters.length} · {ui.juzs} · {quranJuzs.length}</p></div>
        <button type="button" className="icon-button" aria-label={translateText("Закрыть", language)}
          onClick={onClose}><ExperimentalIcon name="close" /></button>
        <label>{ui.translation}
          <select value={edition} onChange={event => {
            const next = event.currentTarget.value as QuranLanguage;
            setEdition(next);
            saveQuranPosition(owner, currentVerse.current || saved.reference, next);
          }}>
            {(Object.keys(quranEditions) as QuranLanguage[]).map(id =>
              <option key={id} value={id}>{id === "ar" ? ui.arabicOnly : editionNames[id]}</option>)}
          </select>
        </label>
        <form onSubmit={event => {
          event.preventDefault();
          const next = quranReference(jump);
          setInvalidJump(!next);
          if (next) setPosition(next);
        }}>
          <input type="text" aria-label={ui.jump} aria-invalid={invalidJump} placeholder="2:255" dir="ltr"
            value={jump} onChange={event => { setJump(event.currentTarget.value); setInvalidJump(false); }} />
          <button type="submit" className="secondary-button">{ui.jump}</button>
        </form>
        {invalidJump ? <p className="sunna-quran-error" role="status">{ui.invalid}</p> : null}
      </header>
      <div className="sunna-quran-scroll" ref={body} onScroll={rememberOnScroll}>
        {bookmarkError ? <p className="sunna-quran-error" role="status">{translateText("Не удалось сохранить изменения", language)}</p> : null}
        {editionMissing ? <div className="sunna-quran-error" role="status">
          <p>{ui.unavailable}</p><button type="button" className="secondary-button" onClick={() => setRetry(value => value + 1)}>{ui.retry}</button>
        </div> : null}
        {position && chapter ? <>
          <div className="sunna-quran-chapter-heading">
            <button type="button" className="secondary-button" onClick={showLibrary}>{ui.suras}</button>
            <h3><span dir="ltr">{chapter.id}</span> <QuranChapterName chapter={chapter} language={language} /></h3>
          </div>
          {!editionMissing && (!originalVerses || edition !== "ar" && !translatedVerses)
            ? <p role="status">{translateText("Загрузка…", language)}</p> : null}
          {originalVerses?.map(([verbatim], index) => {
            const id = `${chapter.id}:${index + 1}`;
            const marked = bookmarks.includes(id);
            const translated = translatedVerses?.[index];
            return <article key={id} tabIndex={-1} data-quran-verse={id} className="sunna-quran-verse">
              <header><bdi>{id}</bdi><button type="button" className="icon-button sunna-bookmark"
                aria-label={`${uiCommon.bookmarks} · ${id}`} aria-pressed={marked} onClick={() => onBookmark(id)}><ExperimentalIcon name="bookmark" /></button></header>
              <p lang="ar" dir="rtl" className="sunna-arabic">{verbatim}</p>
              {translated ? <div className="sunna-quran-translation" lang={edition}>
                <p>{translated[0]}</p>{translated[1] ? <details><summary>{translation?.data?.label}</summary><p>{translated[1]}</p></details> : null}
              </div> : null}
            </article>;
          })}
          {chapter.id < quranChapters.length ? <button type="button" className="secondary-button sunna-quran-next"
            onClick={() => goTo(`${chapter.id + 1}:1`)}>{chapter.id + 1} · {quranChapters[chapter.id].name}</button> : null}
        </> : <>
          <div className="sunna-quran-tabs">
            {(["suras", "juzs", "bookmarks"] as const).map(item => <button type="button" key={item}
              className="secondary-button" aria-pressed={view === item} onClick={() => setView(item)}>
              {item === "bookmarks" ? uiCommon.bookmarks : ui[item]}
            </button>)}
            {resumeReference ? <button type="button" className="secondary-button" onClick={() => goTo(resumeReference)}>
              {ui.resume} · <bdi>{resumeReference}</bdi>
            </button> : null}
          </div>
          {view === "suras" ? <>
            <input type="search" aria-label={ui.search} placeholder={ui.search} value={search}
              onChange={event => setSearch(event.currentTarget.value)} />
            <ul className="sunna-quran-grid">
              {visibleChapters.map(item => <li key={item.id}><button type="button" onClick={() => goTo(`${item.id}:1`)}>
                <span>{item.id}</span><QuranChapterName chapter={item} language={language} />
              </button></li>)}
            </ul>
            {matchedVerses.length ? <ul className="sunna-quran-links">{matchedVerses.slice(0, 60).map(verse =>
              <li key={verse.id}><button type="button" className="secondary-button" onClick={() => goTo(verse.id)}>
                <bdi>{verse.id}</bdi> <span dir="auto">{verse.text}</span>
              </button></li>)}</ul> : null}
            {!visibleChapters.length && !matchedVerses.length ? <p role="status">{ui.empty}</p> : null}
          </> : view === "juzs" ? <ul className="sunna-quran-grid">
            {quranJuzs.map(item => <li key={item.id}><button type="button" onClick={() => goTo(item.start)}>
              <strong>{item.id}</strong><bdi>{item.start}–{item.end}</bdi>
            </button></li>)}
          </ul> : bookmarks.length ? <ul className="sunna-quran-links">
            {bookmarks.map(id => <li key={id}><button type="button" className="secondary-button" onClick={() => goTo(id)}>
              <bdi>{id}</bdi> · {quranChapters[(quranReference(id)?.chapter ?? 1) - 1].name}
            </button></li>)}
          </ul> : <p>{ui.empty}</p>}
        </>}
        {sourceEditions.length ? <details className="sunna-quran-attribution">
          <summary>{ui.sources}</summary>
          {sourceEditions.map(source => <section key={source.language}>
            <h4><a href={source.url} target="_blank" rel="noreferrer">{source.label}</a> · {source.version}</h4>
            <p>{source.notice}</p>
          </section>)}
        </details> : null}
      </div>
    </div>
  </dialog>;
}
