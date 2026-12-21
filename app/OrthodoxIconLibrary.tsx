"use client";

import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { DialogCloseButton } from "./DialogCloseButton";
import { translateText, type Language } from "./i18n";
import { ICON_SUBJECTS, iconMatches, normalizeIconSearch, type ArchiveIcon, type IconSubject } from "./orthodox-icon-library";
import calendarData from "./orthodox-calendar-data.json";
import icons from "./orthodox-icons.json";
import descriptions from "./orthodox-icon-descriptions.json";
import iconReadings from "./orthodox-icon-readings.json";
import libraryCopy from "./orthodox-icon-library-copy.json";
import artistNames from "./orthodox-icon-archive-artists.json";
import worshipCopy from "./orthodox-worship-copy.json";
import readerCopy from "./orthodox-reader-copy.json";
import sources from "../public/orthodox/media/sources.json";
import "./orthodox-worship.css";

type Guide = keyof typeof iconReadings;
type LanguagePair = { ru: string; en: string };
type Icon = {
  key: string;
  title: string;
  keywords: string;
  thumbnail: string;
  image: string;
  original?: string;
  description?: string;
  country: string;
  artist: string;
  subjects: IconSubject[];
  source?: string;
  credit?: string;
  date?: string;
  license?: string;
  licenseUrl?: string | null;
  guide?: Guide;
};

const pageSize = 48;
const localSources = new Map(sources.map(source => [source.file, source]));
const localDescriptions: Readonly<Record<string, LanguagePair>> = descriptions;
const artists: Readonly<Record<string, string[]>> = artistNames;
const localIconCountries: Readonly<Record<string, string>> = {
  "christ.jpg": "byzantine", "virgin.jpg": "byzantine", "trinity.jpg": "ru", "nicholas.jpg": "by",
  "icons/baptist.webp": "rs", "icons/all-saints.webp": "gr",
};
const localPainters: Readonly<Record<string, string>> = {
  "trinity.jpg": "rublev", "icons/niketas-warrior.webp": "chirin",
};
const topicForGuide: Record<Guide, IconSubject> = {
  christ: "christ", theotokos: "theotokos", trinity: "trinity", nicholas: "saints",
  sainthood: "saints", baptist: "saints", angel: "angels", elijah: "prophets",
  ascetic: "saints", shepherd: "saints", stephen: "saints", mercy: "saints",
  repentance: "saints", wisdom: "prophets", intercession: "iconostasis",
  nativity: "feasts", annunciation: "feasts", ascension: "feasts", cross: "passion", entombment: "passion",
};
const localSpecificSubjects: Readonly<Record<string, IconSubject>> = {
  "icons/baptism.webp": "feasts", "icons/transfiguration.webp": "feasts", "icons/cross.webp": "feasts",
  "icons/birth-theotokos.webp": "feasts", "icons/dormition.webp": "feasts", "icons/judgment.webp": "christ",
  "icons/intercession-suzdal.webp": "feasts", "icons/intercession-riza.webp": "feasts",
  "icons/twelve-apostles.webp": "apostles", "icons/david.webp": "prophets", "icons/solomon.webp": "prophets",
};
const cleanCriteria = { subject: "", country: "", artist: "", sort: "catalogue" };

function useArchive(active: boolean, basePath: string) {
  const [records, setRecords] = useState<ArchiveIcon[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "unavailable">("loading");
  useEffect(() => {
    if (!active || status !== "loading") return;
    const request = new AbortController();
    fetch(basePath + "/orthodox/library/v1/index.json", { signal: request.signal }).then(async response => {
      if (!response.ok) throw new Error("Missing icon archive");
      const archive = await response.json() as ArchiveIcon[];
      if (!Array.isArray(archive)) throw new Error("Invalid icon archive");
      return archive;
    }).then(archive => {
      if (request.signal.aborted) return;
      setRecords(archive);
      setStatus("ready");
    }, () => { if (!request.signal.aborted) setStatus("unavailable"); });
    return () => request.abort();
  }, [active, basePath, status]);
  return { records, status };
}

function IconImage({ src, alt, unavailable, eager = false }: {
  src: string; alt: string; unavailable: string; eager?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  if (failed) return <span className="orthodox-icon-image-error" role="img" aria-label={alt ? alt + ". " + unavailable : undefined}>{unavailable}</span>;
  /* eslint-disable-next-line @next/next/no-img-element -- Reproductions retain their full original proportions and existing source URLs. */
  return <img src={src} alt={alt} loading={eager ? "eager" : "lazy"} decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(true)} />;
}

function IconReading({ guide, local }: { guide: Guide; local: "ru" | "en" }) {
  const [guideRu, guideEn, reference] = iconReadings[guide];
  const link = local === "ru" ? "https://azbyka.ru/biblia/?" + reference
    : "https://www.biblegateway.com/passage/?search=" + encodeURIComponent(reference) + "&version=WEB";
  return <a className="orthodox-icon-reading" href={link} target="_blank" rel="noreferrer">{local === "ru" ? guideRu : guideEn}</a>;
}

function IconDetails({ icon, language, facts, onClose }: {
  icon: Icon; language: Language; facts: [string, string][]; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const local = language === "ru" ? "ru" : "en";
  const copy = libraryCopy[language];
  useEffect(() => {
    const node = dialog.current;
    if (node && !node.open) {
      node.setAttribute("closedby", "any");
      node.showModal();
    }
  }, []);
  return <dialog ref={dialog} className="orthodox-icon-dialog" aria-labelledby="orthodox-icon-title" data-dialog-header="none" onClose={onClose}>
    <article>
      <header>
        <h2 id="orthodox-icon-title" lang="und">{icon.title}</h2>
        <DialogCloseButton aria-label={translateText("Закрыть", language)} onClick={() => dialog.current?.close()} />
      </header>
      <div className="orthodox-icon-details">
        <IconImage src={icon.image} alt={icon.title} unavailable={copy.imageUnavailable} eager />
        <div>
          {icon.description ? <p lang={icon.guide ? local : "und"}>{icon.description}</p> : null}
          {facts.length ? <dl className="orthodox-icon-facts">{facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl> : null}
          {icon.guide ? <IconReading guide={icon.guide} local={local} /> : null}
          {icon.original ? <a className="orthodox-icon-reading" href={icon.original} target="_blank" rel="noreferrer">{copy.original}</a> : null}
          {icon.source ? <small className="orthodox-icon-credit">
            <a href={icon.source} target="_blank" rel="noreferrer">{readerCopy[language][1]}</a>
            {icon.credit ? " · " + icon.credit : null}
            {icon.license ? <>{" · "}{icon.licenseUrl ? <a href={icon.licenseUrl} target="_blank" rel="noreferrer">{icon.license}</a> : icon.license}</> : null}
          </small> : null}
        </div>
      </div>
    </article>
  </dialog>;
}

export default function OrthodoxIconLibrary({ date, language, basePath, active }: {
  date: Date; language: Language; basePath: string; active: boolean;
}) {
  const local = language === "ru" ? "ru" : "en";
  const copy = libraryCopy[language];
  const [iconToday, iconsEmpty, archiveLabel] = worshipCopy[local];
  const [saints, , , iconSearch] = readerCopy[language];
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [criteria, setCriteria] = useState(cleanCriteria);
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<Icon | null>(null);
  const resultsHeading = useRef<HTMLParagraphElement>(null);
  const { records, status } = useArchive(active, basePath);
  const { countries, countryName, authorNames, artistName, subjectName, indexedIcons, sorted } = useMemo(() => {
    const regionNames = new Intl.DisplayNames(language, {type:"region"});
    const collation = new Intl.Collator(language, { sensitivity: "base" });
    function countryName(id: string) {
      if (id === "byzantine") return copy.byzantine;
      if (id === "international") return copy.international;
      return id ? regionNames.of(id.toUpperCase()) ?? id : copy.unknown;
    }
    const artistName = (id: string) => artists[id]?.[local === "ru" ? 0 : 1] ?? copy.unknown;
    const subjectName = (id: IconSubject) => copy.subjects[ICON_SUBJECTS.indexOf(id)] ?? copy.unknown;
    const localIcons: Icon[] = icons.map(icon => {
      const guide = icon.guide as Guide;
      const media = basePath + "/orthodox/media/" + icon.file;
      const credit = localSources.get(icon.file);
      return {
        key: icon.file, title: icon[local], keywords: [icon.ru, icon.en].join(" "),
        thumbnail: media, image: media, description: localDescriptions[icon.file][local], guide,
        country: localIconCountries[icon.file] ?? "", artist: localPainters[icon.file] ?? "",
        subjects: [localSpecificSubjects[icon.file] ?? topicForGuide[guide]],
        source: credit?.url, credit: credit?.artist, license: credit?.license, licenseUrl: credit?.licenseUrl,
      };
    });
    const archiveIcons: Icon[] = records.map(record => ({
      ...record, key: "commons-" + record.id, artist: record.artist ?? "",
    }));
    const all = [...localIcons, ...archiveIcons];
    const facet = (entries: string[], label: (id: string) => string) =>
      [...new Set(entries.filter(Boolean))].map(id => [id, label(id)]).sort((a,b) => collation.compare(a[1],b[1]));
    return {
      countries: facet(all.map(icon => icon.country), countryName), countryName,
      authorNames: facet(all.map(icon => icon.artist), artistName), artistName, subjectName,
      indexedIcons: all.map(icon => ({
        icon,
        search: normalizeIconSearch([icon.title, icon.keywords, icon.description, artistName(icon.artist), countryName(icon.country),
          ...icon.subjects.map(subjectName)].join(" ")),
      })),
      sorted: (list: Icon[], sort: string) => {
        if (sort === "catalogue") return list;
        const value = (icon: Icon) => {
          if (sort === "country") return countryName(icon.country);
          if (sort === "artist") return artistName(icon.artist);
          if (sort === "subject") return subjectName(icon.subjects[0]);
          return icon.title;
        };
        return list.toSorted((a, b) => collation.compare(value(a), value(b)) || collation.compare(a.title, b.title));
      },
    };
  }, [basePath, copy, language, local, records]);

  const matches = useMemo(() => {
    const term = normalizeIconSearch(deferredQuery);
    return sorted(indexedIcons.filter(({icon, search}) =>
      (!criteria.country || icon.country === criteria.country) &&
      (!criteria.artist || icon.artist === criteria.artist) &&
      (!criteria.subject || icon.subjects.includes(criteria.subject as IconSubject)) &&
      iconMatches(search, term)).map(({icon}) => icon), criteria.sort);
  }, [criteria, deferredQuery, indexedIcons, sorted]);

  const day = Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000);
  const featured = indexedIcons[((day * 19) % icons.length + icons.length) % icons.length].icon;
  const pages = Math.max(1, Math.ceil(matches.length / pageSize));
  const activePage = Math.min(page, pages - 1);
  const number = new Intl.NumberFormat(language);
  const filters = [
    { field:"subject", label:copy.subject, choices:ICON_SUBJECTS.map(id => [id,subjectName(id)]) },
    { field:"country", label:copy.country, choices:countries },
    { field:"artist", label:copy.artist, choices:authorNames },
    { field:"sort", label:copy.sort, choices:[
      ["catalogue",copy.catalogueOrder],["title",copy.title],["subject",copy.subject],["country",copy.country],["artist",copy.artist],
    ] },
  ] as const;
  const facts: [string,string][] = selected ? [
    [copy.subject, selected.subjects.map(subjectName).join(", ")],
    ...(selected.country ? [[copy.country, countryName(selected.country)] as [string,string]] : []),
    ...(selected.artist ? [[copy.artist, artistName(selected.artist)] as [string,string]] : []),
    ...(selected.date ? [[copy.sourceDate, selected.date] as [string,string]] : []),
  ] : [];
  function openButton(icon: Icon, prominent = false) {
    return <button type="button" className="orthodox-icon-open" aria-label={icon.title} aria-haspopup="dialog" onClick={() => setSelected(icon)}>
      <span className="orthodox-icon-art">
        <IconImage key={icon.thumbnail} src={icon.thumbnail} alt="" unavailable={copy.imageUnavailable} eager={prominent} />
      </span>
      {prominent ? null : <span className="orthodox-icon-name" lang="und">{icon.title}</span>}
    </button>;
  }
  function changePage(next: number) {
    setPage(next);
    resultsHeading.current?.scrollIntoView({block:"start"});
  }

  return <section className="orthodox-icon-library" hidden={!active}>
    <article className="orthodox-featured-icon" data-icon-of-day={featured.key}>
      {openButton(featured, true)}
      <div className="orthodox-featured-copy" lang={local}>
        <p className="eyebrow">{iconToday}</p>
        <h2>{featured.title}</h2>
        <p>{featured.description}</p>
        {featured.guide ? <IconReading guide={featured.guide} local={local} /> : null}
      </div>
    </article>
    <div className="orthodox-icon-filters">
      <label className="orthodox-icon-search">{iconSearch}
        <input type="search" value={query} onChange={event => { setQuery(event.currentTarget.value); setPage(0); }} />
      </label>
      {filters.map(({field,label,choices}) => <label key={field}>{label}
        <select value={criteria[field]} onChange={event => {
          const value = event.currentTarget.value;
          setCriteria(current => ({...current, [field]:value}));
          setPage(0);
        }}>
          {field !== "sort" ? <option value="">{copy.all}</option> : null}
          {choices.map(([value,text]) => <option key={value} value={value}>{text}</option>)}
        </select>
      </label>)}
    </div>
    <p ref={resultsHeading} className="orthodox-icon-results" role="status">
      {status === "loading" ? copy.loading : status === "unavailable" ? copy.unavailable : copy.results + " " + number.format(matches.length)}
    </p>
    {matches.length ? <ul className="orthodox-icon-grid">
      {matches.slice(activePage * pageSize, (activePage + 1) * pageSize).map(icon => <li key={icon.key}>{openButton(icon)}</li>)}
    </ul> : status === "ready" ? <p lang={local}>{iconsEmpty}</p> : null}
    {pages > 1 ? <div className="orthodox-icon-pager">
      <button type="button" className="secondary-button" disabled={activePage === 0} onClick={() => changePage(activePage - 1)}>{copy.previous}</button>
      <span>{number.format(activePage + 1)} / {number.format(pages)}</span>
      <button type="button" className="secondary-button" disabled={activePage + 1 >= pages} onClick={() => changePage(activePage + 1)}>{copy.next}</button>
    </div> : null}
    <nav className="orthodox-worship-links" lang={local}>
      <a href="https://commons.wikimedia.org/wiki/Category:Icons_of_saints_by_alphabet" target="_blank" rel="noreferrer">{archiveLabel}</a>
      <a href={calendarData.saintsSource} target="_blank" rel="noreferrer">{saints} · OCA</a>
    </nav>
    {active && selected ? <IconDetails icon={selected} language={language} facts={facts} onClose={() => setSelected(null)} /> : null}
  </section>;
}
