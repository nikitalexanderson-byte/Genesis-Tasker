"use client";
import { AccountRecoveryPanel } from './AccountSecurityPanels';
/* eslint-disable @next/next/no-img-element -- Google requires the official, unmodified sign-in asset. */

import { isLanguage, LANGUAGES, LANGUAGE_LABELS, LANGUAGE_STORAGE_KEY, translateText, type Language } from "./i18n";
import {publicProductCopy, publicMerchantHtml} from './public-product';
import {PublicProduct} from './PublicProduct';
import './public-product.css';
import { AndroidDownload } from "./AndroidDownload";
import { useEffect, useRef, useState } from 'react';
import { PartnerInvitation } from './PartnerInvitation';
import {publicPagePath,publicRouteForPath,currentPublicEdition,type PublicEdition} from './public-route';
import {PublicEditionRouting,PublicRegionControl} from './PublicRegionControl';
import {useWebsiteRegion} from './website-region';
import {suggestedWebsiteLanguage} from './website-region-policy';
import pageCopy from './public-page-copy.json';
import directionCopy from './calendar-direction-copy.json';
import { CALENDAR_DIRECTION_NAMES, CALENDAR_DIRECTION_OPTIONS, CALENDAR_DIRECTION_PATHS, calendarDirectionFromPath, isCalendarDirection, type CalendarDirection, type CalendarOption } from './calendar-direction';
import { CalendarDirectionPicker } from './CalendarDirectionPicker';
import { LOCAL_SIGN_OUT_KEY, retainedCalendarOwner } from './local-sign-out';
import directionExitCopy from './calendar-direction-exit-copy.json';
import upcomingDirections from './calendar-direction-upcoming-copy.json';

type WelcomeScreenProps = {
  edition?:PublicEdition;
  nativeAndroidApkUrl: string | null;
  busy: boolean;
  error: string;
  language: Language;
  onLanguageChange: (language: Language) => void;
  onLanguageSuggestion: (language: Language) => void;
  showCalendarDirections?: boolean;
  onGoogle: (direction?: CalendarDirection) => void;
};

const APP_BASE = (process.env.NEXT_PUBLIC_GENESIS_BASE_PATH?.trim() || "").replace(/\/$/, "");

const PUBLIC_CALENDAR_CHOICE = "genesis-public-calendar-choice-v1";

function initialDirection(): CalendarOption {
  if (typeof window === "undefined") return "aurora";
  const fromPath = calendarDirectionFromPath(window.location.pathname, APP_BASE);
  if (fromPath) return fromPath;
  try {
    const saved = window.sessionStorage.getItem(PUBLIC_CALENDAR_CHOICE);
    return CALENDAR_DIRECTION_OPTIONS.find(option => option === saved) ?? "aurora";
  } catch { return "aurora"; }
}

function maySuggestLanguage(){
  if(typeof window==='undefined')return false;
  const route=publicRouteForPath(window.location.pathname,APP_BASE,window.location.search);
  return !!route&&(route.page==='home'||route.page==='login')&&!route.explicitLanguage
    &&!isLanguage(window.localStorage.getItem(LANGUAGE_STORAGE_KEY));
}

export function WelcomeScreen({ nativeAndroidApkUrl, busy, error, language, onLanguageChange, onLanguageSuggestion, onGoogle, showCalendarDirections = false,edition=currentPublicEdition() }: WelcomeScreenProps) {
  const region=useWebsiteRegion(maySuggestLanguage()),suggested=useRef(false);
  useEffect(()=>{
    if(region.loading||suggested.current||!maySuggestLanguage())return;
    suggested.current=true;
    const locales=navigator.languages?.length?navigator.languages:[navigator.language];
    onLanguageSuggestion(suggestedWebsiteLanguage(region,locales,Intl.DateTimeFormat().resolvedOptions().timeZone));
  },[region,onLanguageSuggestion]);
  useEffect(() => {
    const anchor = window.location.hash.slice(1);
    if (!['features', 'pricing', 'sign-in'].includes(anchor)) return;
    const frame = window.requestAnimationFrame(() => document.getElementById(anchor)?.scrollIntoView({block:'start',behavior:'instant'}));
    return () => window.cancelAnimationFrame(frame);
  }, []);
  const [invitationBusy, setInvitationBusy] = useState(()=>typeof window!=='undefined'&&['invite','ref'].some(key=>new URL(window.location.href).searchParams.has(key)));
  const [direction, setDirection] = useState(initialDirection);
  useEffect(() => {
    if (!showCalendarDirections) return;
    try { window.sessionStorage.setItem(PUBLIC_CALENDAR_CHOICE, direction); }
    catch { /* The active page still retains the selection. */ }
  }, [showCalendarDirections, direction]);
  const routeDirection = typeof window !== "undefined" ? calendarDirectionFromPath(window.location.pathname, APP_BASE) : null;
  const sunnaLanding = showCalendarDirections && routeDirection === "sunna";
  const directionAvailable = isCalendarDirection(direction);
  const previewOnly = showCalendarDirections && !directionAvailable;
  const upcoming = upcomingDirections[language];
  let retainingCalendarWorkspace = false;
  try {
    retainingCalendarWorkspace = typeof window !== "undefined" &&
      retainedCalendarOwner(window.localStorage.getItem(LOCAL_SIGN_OUT_KEY)) !== null;
  } catch { /* The sign-in form can still report unavailable storage. */ }
  const product=publicProductCopy(language,edition);
  const home = publicPagePath(language, 'home', APP_BASE, edition);
  const login = showCalendarDirections ? '#sign-in' : publicPagePath(language, 'login', APP_BASE, edition) + '#sign-in';
  const terms=publicPagePath(language,'terms',APP_BASE,edition),privacy=publicPagePath(language,'privacy',APP_BASE,edition);
  const copy = language === "en" ? {
    home: "GENESIS — home",
    tagline: "calendar of clear action",
    legalNav: "Legal information",
    privacy: "Privacy",
    terms: "Terms",
    support: "Support",
    kicker: "GENESIS · CALENDAR AND PROJECT MANAGER",
    title: <>Task and project<br />calendar</>,
    purpose: <>GENESIS is an app for planning personal and work tasks, projects, subprojects, recurrences, and reminders. The calendar helps you build a daily plan, connect actions, and mark work complete on a computer or phone.</>,
    googlePurposeTitle: "How GENESIS uses Google Calendar and Google Tasks",
    googlePurpose: <>Google first provides only your verified email address, name, and profile image for secure sign-in. After signing in, you decide whether to connect synchronization: GENESIS creates a separate GENESIS calendar and uses Google Tasks access to display and synchronize changes to your lists and tasks. Permissions are not used for advertising, profiling, or model training.</>,
    dataProtection: "Data protection features",
    tasksPrivate: "Tasks are synchronized via the selected calendar once connected",
    encrypted: "Project structure is transmitted encrypted",
    signedInOnly: "Your private workspace opens only after sign-in",
    privateSpace: "PRIVATE WORKSPACE",
    signInTitle: "Sign in to GENESIS",
    signInDescription: "You will be redirected to the official Google page. During sign-in, GENESIS receives only basic profile information. Calendar and Tasks access is requested separately, in context, and only when you choose to connect it.",
    chooseLanguage: "Choose a language",
    languageGroup: "Registration and interface language",
    russian: "Russian",
    googleLabel: "Sign in with Google",
    secureSignIn: "Secure Google sign-in",
    passwordNote: "GENESIS never asks for your Google password. Authentication takes place only on the secure accounts.google.com page.",
    agreement: <>By continuing, you accept the <a href={terms}>Terms of Service</a> and acknowledge the <a href={privacy}>Privacy Policy</a>.</>,
    deleteAccount: "Delete account",
  } : {
    home: "GENESIS — главная",
    tagline: "календарь ясного действия",
    legalNav: "Правовая информация",
    privacy: "Конфиденциальность",
    terms: "Соглашение",
    support: "Поддержка",
    kicker: "GENESIS · КАЛЕНДАРЬ И МЕНЕДЖЕР ПРОЕКТОВ",
    title: <>Календарь задач<br />и проектов</>,
    purpose: <>GENESIS — приложение для планирования личных и рабочих задач, проектов, подпроектов, повторений и напоминаний. Календарь помогает составлять план дня, связывать действия и отмечать выполненное на компьютере или телефоне.</>,
    googlePurposeTitle: "Как GENESIS использует Google Calendar и Google Tasks",
    googlePurpose: <>Сначала Google передаёт только подтверждённый адрес, имя и изображение профиля для безопасного входа. Уже после входа вы сами решаете, подключать ли синхронизацию: GENESIS создаёт отдельный календарь GENESIS, а доступ к Google Tasks использует для показа и двустороннего изменения ваших списков и задач. Разрешения не применяются для рекламы, профилирования или обучения моделей.</>,
    dataProtection: "Особенности защиты данных",
    tasksPrivate: "Задачи синхронизируются через выбранный календарь после подключения",
    encrypted: "Структура проектов передаётся зашифрованной",
    signedInOnly: "Личное пространство открывается только после входа",
    privateSpace: "ЛИЧНОЕ ПРОСТРАНСТВО",
    signInTitle: "Войти в GENESIS",
    signInDescription: "Для входа вы будете перенаправлены на официальную страницу Google. На этапе входа GENESIS получает только основные данные профиля. Доступ к Calendar и Tasks запрашивается отдельно, в понятном контексте и только по вашему действию.",
    chooseLanguage: "Выбор языка",
    languageGroup: "Язык регистрации и интерфейса",
    russian: "Русский",
    googleLabel: "Войти через Google",
    secureSignIn: "Безопасный вход через Google",
    passwordNote: "GENESIS никогда не запрашивает пароль от Google. Авторизация выполняется только на защищённой странице accounts.google.com.",
    agreement: <>Продолжая, вы принимаете <a href={terms}>пользовательское соглашение</a> и подтверждаете ознакомление с <a href={privacy}>политикой конфиденциальности</a>.</>,
    deleteAccount: "Удаление аккаунта",
  };

  const [platformTitle, platformDescription, auroraDescription, sunnaDescription, , directionLabel] = directionCopy[language];
  const googleButton = () => {
    const label = translateText(copy.googleLabel, language);
    return <button className="google-login-primary" type="button" onClick={() => {
        if (!showCalendarDirections) onGoogle();
        else if (directionAvailable) onGoogle(direction);
      }}
      disabled={busy || invitationBusy || previewOnly} aria-label={label} aria-describedby={showCalendarDirections ? "calendar-direction-description" : undefined}
      data-localized={language !== 'en'}>
      {language === "en" ? <img src={APP_BASE + "/google-signin-light-pill.svg"} alt="" aria-hidden="true" data-genesis-preserve="google-signin-pill" /> : <>
        <img src={APP_BASE + "/google-signin-light-square.svg"} alt="" aria-hidden="true" />
        <span data-no-translate>{label}</span>
      </>}
    </button>;
  };

  return (
    <main className="welcome-shell"><PublicEditionRouting language={language}/>
      <div className="welcome-orbit orbit-one" aria-hidden="true" />
      <div className="welcome-orbit orbit-two" aria-hidden="true" />
      <header className="welcome-nav" data-calendar-directions={showCalendarDirections || undefined}>
        <a className="welcome-brand" href={home} aria-label={copy.home}>
          <span className="solar-mark"><i /></span>
          <span><strong data-no-translate>GENESIS</strong><small>{copy.tagline}</small></span>
        </a>
        {showCalendarDirections ? <CalendarDirectionPicker
          language={language} label={directionLabel}
          descriptions={{ aurora: auroraDescription, sunna: sunnaDescription, tasker: pageCopy[language].title, orthodox: upcoming.orthodox }}
          names={CALENDAR_DIRECTION_NAMES}
          unavailable={directionAvailable ? upcoming.unavailable : `${upcoming[direction]} · ${upcoming.unavailable}`}
          workspaceLink={direction === "orthodox" && routeDirection !== "orthodox" ? {
            href: APP_BASE + CALENDAR_DIRECTION_PATHS.orthodox + "?lang=" + language,
            label: upcoming.orthodoxLink,
          } : undefined}
          direction={direction}
          onChange={setDirection}
        /> : null}
        <nav aria-label="GENESIS" data-no-translate>
          <a href="#features">{product.features}</a>
          <a href="#pricing">{product.pricing}</a>
          <a href={login}>{product.signIn}</a>
        </nav>
      </header>

      <section className="welcome-grid">
        <div className="welcome-copy">
          <span className="welcome-kicker" data-no-translate>{pageCopy[language].kicker}</span>
          <h1><span data-no-translate>{showCalendarDirections && direction === 'tasker' ? CALENDAR_DIRECTION_NAMES.tasker : showCalendarDirections ? 'GENESIS' : CALENDAR_DIRECTION_NAMES.aurora}</span><em data-no-translate>
            {showCalendarDirections && direction !== "tasker" ? platformTitle : language==='ru'||language==='en'?copy.title:pageCopy[language].title}</em></h1>
          <p className="welcome-purpose" data-no-translate={showCalendarDirections || undefined}>{showCalendarDirections && direction !== "tasker" ? platformDescription : copy.purpose}</p>
          <div className="public-hero-actions" data-no-translate><a className="public-action" href="#pricing">{product.pricing}</a><a href={login}>{product.getStarted}</a></div>
          <section className="google-data-purpose" aria-labelledby="google-purpose-title">
            <h2 id="google-purpose-title">{copy.googlePurposeTitle}</h2>
            <p>{copy.googlePurpose}</p>
          </section>
          <section className="google-data-purpose" aria-labelledby="service-owner-title">
            <h2 id="service-owner-title">{edition==='domestic'&&language==='ru'?'Сервис GENESIS и домен':product.merchantTitle}</h2>
            <div dangerouslySetInnerHTML={{__html:publicMerchantHtml(language, 'home')}} />
            <p>{language === "en"
              ? "GENESIS uses AI assistance only to interpret commands and prepare task plans. It does not generate non-consensual intimate imagery (AI NCII) or use Google APIs for that purpose."
              : "Нейросетевой помощник GENESIS разбирает команды и готовит план задач. GENESIS не создаёт интимные изображения без согласия (AI NCII) и не использует Google API для этой цели."}</p>
          </section>
          <div className="welcome-proof" aria-label={copy.dataProtection}>
            <article>
              <span className="proof-icon proof-device" aria-hidden="true"><i /><b /></span>
              <strong>{translateText(copy.tasksPrivate, language)}</strong>
            </article>
            <article>
              <span className="proof-icon proof-cipher" aria-hidden="true"><i /><b /></span>
              <strong>{copy.encrypted}</strong>
            </article>
            <article>
              <span className="proof-icon proof-private" aria-hidden="true"><i /><b /></span>
              <strong>{copy.signedInOnly}</strong>
            </article>
          </div>
        </div>

        <aside className="welcome-auth" id="sign-in" aria-labelledby="welcome-auth-title" data-calendar-directions={showCalendarDirections || undefined}>
          {!showCalendarDirections ? <span className="auth-sun" aria-hidden="true"><i /></span> : null}
          <p className="welcome-kicker">{copy.privateSpace}</p>
          <h2 id="welcome-auth-title">{copy.signInTitle}</h2>
          <p>{translateText(copy.signInDescription, language)}</p>

          {retainingCalendarWorkspace ? <p data-no-translate>{directionExitCopy[language].resume}</p> : null}
          {showCalendarDirections ? googleButton() : null}
          {sunnaLanding && direction === "sunna" ? <AndroidDownload sunna language={language} /> : null}

          <PublicRegionControl language={language}/>
          <div className="welcome-language-picker">
            <span>{copy.chooseLanguage}</span>
            <div className="language-choice welcome-language-flags" role="radiogroup" aria-label={translateText(copy.languageGroup, language)}>
              {LANGUAGES.map((code) => (
                <button key={code} type="button" role="radio" aria-checked={language === code}
                  className={language === code ? "active" : ""} onClick={() => onLanguageChange(code)}
                  lang={code} aria-label={LANGUAGE_LABELS[code].name} title={LANGUAGE_LABELS[code].name} data-no-translate>
                  <span className="language-flag" aria-hidden="true">
                    <img src={`${APP_BASE}/language-flags/${LANGUAGE_LABELS[code].country}.svg`} alt="" />
                  </span>
                </button>
              ))}
            </div>
          </div>

          <PartnerInvitation language={language} onBusyChange={setInvitationBusy} />
          {!showCalendarDirections ? googleButton() : null}
          {direction === "aurora" && nativeAndroidApkUrl ? <AndroidDownload href={nativeAndroidApkUrl} language={language} /> : null}

          <div className="auth-trust-note" role="note">
            <strong>{translateText(copy.secureSignIn, language)}</strong>
            <span>{translateText(copy.passwordNote, language)}</span>
          </div>

          {error ? <p className="auth-error" role="alert">{error}</p> : null}
          <AccountRecoveryPanel language={language}/>
          <p className="auth-legal">{copy.agreement}</p>
        </aside>
      </section>

      <PublicProduct language={language} edition={edition} direction={showCalendarDirections ? direction : "aurora"} />
    </main>
  );
}
