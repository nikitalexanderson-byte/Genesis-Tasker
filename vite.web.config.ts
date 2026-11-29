import path from "node:path";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import feedbackAudioManifest from "./public/feedback-audio/manifest.json";
import mindmapIconCatalog from "./app/mindmap-icon-catalog.json";
import moodFaces from "./app/mood-faces.json";
import {translateText} from './app/i18n';
import {languageDirection, languageManifest, LANGUAGE_CHOICES, REGION_LANGUAGES} from './app/region-language';
import {PUBLIC_PAGES,publicPagePath,publicPageAlternates} from './app/public-route';
import {publicHomeHtml,publicLegalHtml,PUBLIC_ORIGIN} from './app/public-document-html';
import publicPageCopy from './app/public-page-copy.json';
import {advicePublicAssets} from './scripts/advice-public-assets.mjs';

const projectRoot = path.dirname(fileURLToPath(import.meta.url));
const configuredBase = process.env.GENESIS_BASE_PATH?.trim() || "/";
const base = configuredBase.endsWith("/") ? configuredBase : `${configuredBase}/`;
const apiUrl = process.env.GENESIS_API_URL?.trim() || `${base.replace(/\/$/, "")}/api`;
const PRECACHE_STATIC_REVISION = "lunar-cool-calendar-art-v8";

/** Keep common source phrases in shared chunks and bound each UTF-8 payload. */
function compactLocaleTransport() {
  const modules = new Map<string, string>();
  const entries = new Map<string, string>();
  const groups: { name: string; test: (id: string) => boolean; priority: number }[] = [];

  function addModule(name: string, source: string) {
    const id = `genesis-locale/${name}`;
    modules.set(id, source);
    groups.push({ name, test: resolved => resolved === `\0${id}`, priority: 48 });
    return id;
  }

  function register(family: string, languages: readonly string[], filename: (code: string) => string) {
    const catalogs = languages.map(code =>
      JSON.parse(readFileSync(path.join(projectRoot, "app", filename(code)), "utf8")) as Record<string, string>);
    const keys = [...new Set(catalogs.flatMap(Object.keys))];
    const blocks: string[][] = [[]];
    let bytes = 0;
    for (const key of keys) {
      const weight = Math.max(...[key, ...catalogs.map(catalog => catalog[key] ?? null)]
        .map(value => Buffer.byteLength(JSON.stringify(value)) + 1));
      if (bytes && bytes + weight > 220_000) {
        blocks.push([]);
        bytes = 0;
      }
      blocks[blocks.length - 1].push(key);
      bytes += weight;
    }

    const readers = blocks.map((block, i) => addModule(`locale-${family}-source-phrases-${i}`,
      `const keys = ${JSON.stringify(block)}; export function restore(values) {
        return Object.fromEntries(keys.flatMap((key, i) => values[i] === null ? [] : [[key, values[i]]]));
      }`));
    languages.forEach((language, index) => {
      const imports = blocks.map((block, i) => {
        const values = block.map(key => catalogs[index][key] ?? null);
        const part = addModule(`locale-parts-${family}-${language}-${i}`,
          `import { restore } from ${JSON.stringify(readers[i])}; export default restore(${JSON.stringify(values)});`);
        return `import part${i} from ${JSON.stringify(part)};`;
      });
      const name = family === "ui" ? `locale-ui-${language}` : `locale-${language}`;
      const entry = addModule(name, `${imports.join("\n")}\nexport default Object.assign({}, ${blocks.map((_, i) => `part${i}`).join(", ")});`);
      entries.set(path.resolve(projectRoot, "app", filename(language)), entry);
    });
  }

  register("ui", REGION_LANGUAGES.filter(code => code !== "ru"), code => `ui-translations/${code}.json`);
  register("base", ["he", "ar", "ko", "nl"], code => `translations.${code}.json`);
  const plugin: Plugin = {
    name: "genesis-compact-locale-transport", apply: "build", enforce: "pre",
    resolveId(source, importer) {
      if (modules.has(source)) return `\0${source}`;
      if (importer && source.endsWith(".json")) {
        const entry = entries.get(path.resolve(path.dirname(importer), source));
        if (entry) return `\0${entry}`;
      }
    },
    load(id) { if (id.startsWith("\0genesis-locale/")) return modules.get(id.slice(1)); },
  };
  return { plugin, groups };
}

const localeTransport = compactLocaleTransport();

const webLocaleSources: Plugin = {
  name: "genesis-web-locale-sources",
  enforce: "pre",
  resolveId(source, importer) {
    if (source === "./i18n-locale-sources" && importer &&
        path.normalize(importer) === path.join(projectRoot, "app", "i18n.ts")) {
      return path.join(projectRoot, "web", "i18n-locale-sources.ts");
    }
  },
};

function publicLegalDocuments(): Plugin {
  const escape = (text: string) => text.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]!);
  return {
    name: "genesis-public-legal-documents",
    apply: "build",
    enforce: "post",
    transformIndexHtml(html) { return html.replace(/<div id="root">[\s\S]*<\/div>/,`<div id="root">${publicHomeHtml('en',text=>translateText(text,'en'),base)}</div>`); },
    generateBundle(_options, bundle) {
      const index = bundle["index.html"];
      if (!index || index.type !== "asset" || typeof index.source !== "string") {
        this.error("The public homepage must be built before legal documents.");
      }
      const template = index.source;
      const root = /<div id="root">[\s\S]*<\/div>/;
      if (!root.test(template)) this.error("Public homepage root is missing.");
      const urls:string[]=[];
      for(const edition of ['domestic'] as const)for(const language of REGION_LANGUAGES) {
        const translate=(text:string)=>translateText(text,language);
        const shareImage = `${PUBLIC_ORIGIN}${base}social-preview/${language}.jpg`;
        const shareImageAlt = escape(`${publicPageCopy[language].title} · Genesis Tasker`);
        const backup=JSON.parse(readFileSync(path.join(projectRoot,'app/backup-locales',`${language}.json`),'utf8')) as Record<string,string>;
        for(const page of PUBLIC_PAGES) {
          const canonical=publicPagePath(language,page,base,edition);
          const legal=page!=='home'&&page!=='login'?publicLegalHtml(page,language,translate,text=>backup[text]??translate(text),base,edition):null;
          const markup=legal?.markup??publicHomeHtml(language,translate,base,edition,page === "login" ? "login" : "home");
          const title = `${legal?.title ?? publicPageCopy[language].title} · Genesis Tasker`;
          const description=legal?.description??translate('GENESIS — календарь задач и менеджер проектов с планом дня, напоминаниями и необязательной синхронизацией Google Calendar и Google Tasks.');
          const alternates=publicPageAlternates(page,base,edition).map(row=>`<link rel="alternate" hreflang="${row.language}" href="${PUBLIC_ORIGIN}${row.path}" />`).join('\n');
          const shareTags = [
            '<meta property="og:type" content="website" />',
            '<meta property="og:site_name" content="Genesis Tasker" />',
            `<meta property="og:url" content="${escape(PUBLIC_ORIGIN + canonical)}" />`,
            `<meta property="og:title" content="${escape(title)}" />`,
            `<meta property="og:description" content="${escape(description)}" />`,
            `<meta property="og:image" content="${escape(shareImage)}" />`,
            '<meta property="og:image:type" content="image/jpeg" />',
            '<meta property="og:image:width" content="1200" />',
            '<meta property="og:image:height" content="630" />',
            `<meta property="og:image:alt" content="${shareImageAlt}" />`,
            '<meta name="twitter:card" content="summary_large_image" />',
            `<meta name="twitter:title" content="${escape(title)}" />`,
            `<meta name="twitter:description" content="${escape(description)}" />`,
            `<meta name="twitter:image" content="${escape(shareImage)}" />`,
            `<meta name="twitter:image:alt" content="${shareImageAlt}" />`,
          ].join('\n');
          const source=template.replace(root,`<div id="root">${markup}</div>`)
            .replace(/(<link rel="manifest" href=")[^"]*(")/, (_match, start, end) => `${start}${base}${languageManifest(language)}${end}`)
            .replace(/<html lang="[^"]+"/,`<html lang="${language}" dir="${languageDirection(language)}"`)
            .replace(/<title>[^<]*<\/title>/,`<title>${escape(title)}</title>`)
            .replace(/(<meta name="description" content=")[^"]*("\s*\/?\s*>)/,(_match,start,end)=>`${start}${escape(description)}${end}\n${shareTags}`)
            .replace(/<link rel="canonical"[^>]*>/,`<link rel="canonical" href="${PUBLIC_ORIGIN}${canonical}" />\n${alternates}`);
          const directory=language==='en'?'':`_public-locales/${language}/`;const filename=`${directory}${page==='home'?'index':page}.html`;
          if(filename==='index.html')index.source=source;else this.emitFile({type:'asset',fileName:filename,source});
          if(page!=='login')urls.push(`${PUBLIC_ORIGIN}${canonical}`);
        }
      }
      this.emitFile({type:'asset',fileName:'sitemap.xml',source:`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map(url=>`<url><loc>${url}</loc></url>`).join('')}</urlset>`});
    },
  };
}

function offlinePrecacheManifest(basePath: string): Plugin {
  return {
    name: "genesis-offline-precache-manifest",
    apply: "build",
    enforce: "post",
    generateBundle(_options, bundle) {
      const requiredFiles = Object.values(bundle)
        .map((output) => output.fileName)
        .filter((fileName) => /\.(?:js|css)$/i.test(fileName))
        .sort();
      if (!requiredFiles.length) this.error("Offline precache manifest has no JavaScript or CSS assets.");
      const fonts = ["fonts/SourceSans3.woff2", "fonts/Literata.woff2",
        "fonts/experimental/Inter-cyrillic-ext.woff2",
        "fonts/experimental/Inter-cyrillic.woff2",
        "fonts/experimental/Inter-greek-ext.woff2",
        "fonts/experimental/Inter-greek.woff2",
        "fonts/experimental/Inter-vietnamese.woff2",
        "fonts/experimental/Inter-latin-ext.woff2",
        "fonts/experimental/Inter-latin.woff2",
        "fonts/experimental/SourceSerif4-cyrillic-ext.woff2",
        "fonts/experimental/SourceSerif4-cyrillic.woff2",
        "fonts/experimental/SourceSerif4-greek.woff2",
        "fonts/experimental/SourceSerif4-vietnamese.woff2",
        "fonts/experimental/SourceSerif4-latin-ext.woff2",
        "fonts/experimental/SourceSerif4-latin.woff2"];
      const iconFiles = mindmapIconCatalog.map(icon => `mindmap-icons/${icon.id}.png`);
      const moodFiles = moodFaces.faces.map(face => `tracker-art/moods/mood-${face.value + 5}.svg`);
      const flagFiles = REGION_LANGUAGES.map(language => `language-flags/${LANGUAGE_CHOICES[language].country}.svg`);
      const manifestFiles = [...new Set(REGION_LANGUAGES.map(languageManifest))];
      const staticFiles = [...flagFiles, ...manifestFiles, ...feedbackAudioManifest.files.map(cue => `feedback-audio/${cue.file}`), ...fonts, ...iconFiles, ...moodFiles, "habit-reminder-worker.js", "e2ee-legacy-transport-worker.js", "icons/icon-round-v2.png", "mindmap-icons/LICENSE.txt", "mindmap-icons/SOURCE.txt", "mindmap-icons/GENESIS-100-PNG.zip", "sounds/task.wav", "sounds/habit.wav"];
      const fingerprint = createHash("sha256").update(`${PRECACHE_STATIC_REVISION}\n${requiredFiles.join("\n")}`);
      staticFiles.forEach((file) => fingerprint.update(readFileSync(path.join(projectRoot, "public", file))));
      const version = fingerprint.digest("hex").slice(0, 16);
      const publicUrls = requiredFiles.map((fileName) => `${basePath}${fileName}`);
      staticFiles.forEach((file) => publicUrls.push(`${basePath}${file}`));
      this.emitFile({
        type: "asset",
        fileName: "precache-manifest.js",
        source: `self.__GENESIS_PRECACHE_VERSION=${JSON.stringify(version)};self.__GENESIS_PRECACHE=${JSON.stringify(publicUrls)};\n`,
      });
      // Also change the top-level worker when its imported resource list changes.
      // Browsers can then detect a new build without relying on a cached import.
      this.emitFile({
        type: "asset",
        fileName: "sw.js",
        source: `// GENESIS precache build: ${version}\n${readFileSync(path.join(projectRoot, "public", "sw.js"), "utf8")}`,
      });
    },
  };
}

export default defineConfig({
  root: path.join(projectRoot, "web"),
  base,
  publicDir: path.join(projectRoot, "public"),
  plugins: [webLocaleSources, localeTransport.plugin, react(), offlinePrecacheManifest(base), publicLegalDocuments(), advicePublicAssets(projectRoot)],
  define: {
    "process.env.NEXT_PUBLIC_GENESIS_MINDMAPS": JSON.stringify(process.env.GENESIS_MINDMAPS === "true" ? "true" : "false"),
    "process.env.NEXT_PUBLIC_GENESIS_API_URL": JSON.stringify(apiUrl),
    "process.env.NEXT_PUBLIC_GENESIS_BASE_PATH": JSON.stringify(base),
  },
  build: {
    outDir: path.join(projectRoot, "dist-web", "public_html"),
    emptyOutDir: true,
    sourcemap: false,
    target: "es2020",
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            // Vault, migration and recovery controls stay mounted independently
            // of the planner without inflating its initial application chunk.
            { name: "private-security-ui", test: /app[\\/]+Private[^\\/]+\.tsx$/, maxSize: 280_000, priority: 16 },
            { name: "planner-ui", test: /app[\\/]GenesisCalendar\.tsx$/, maxSize: 280_000, priority: 14 },
            // Preserve the eagerly mounted controls while keeping their independent
            // tooltip/dialog services out of the entry with production mindmaps enabled.
            { name: "dialog-chrome", test: /app[\\/](?:ButtonTooltips|DialogDismissal|DialogHeaderActions)\.tsx$/, priority: 14 },
            // Shared by the welcome page and toolbar; keep installation UI out
            // of the main entry, also when production enables mindmaps.
            { name: "android-install", test: /app[\\/](?:AndroidDownload\.tsx|android-install\.ts)$/, priority: 14 },
            {
              // Default recurrence values are created during module initialization.
              // Keep their dependency-free context out of cyclic UI/engine groups.
              name: "calendar-context",
              test: /app[\\/]calendar-context\.ts$/,
              priority: 50,
            },
            { name: "view-recovery", test: /app[\\/]DeferredViews\.tsx$/, priority: 14 },
            { name: "shared-updates-state", test: /app[\\/]SharedUpdatesProvider\.tsx$/, priority: 14 },
            { name: "task-display", test: /app[\\/](?:task-list-order|use-personal-task-display)\.ts$/, priority: 45 },
            { name: "mindmap-launch", test: /app[\\/]MindmapLaunchButton\.tsx$/, priority: 14 },
            { name: "diary-core", test: /app[\\/](?:DiaryProvider|DiaryLaunchButton|diary-(?:model|storage|copy))\.(?:tsx?|json)$/, priority: 14 },
            // Account notices grew with email verification. Keep verification
            // and workspace recovery out of the entry when mindmaps are enabled.
            { name: "account-notices", test: /app[\\/](?:EmailVerificationNotice|WorkspaceRecoveryDialog)\.tsx$/, priority: 14 },
            // Keep account settings (including the Physis entry) outside the main
            // application chunk, including production builds with mindmaps enabled.
            { name: "account-settings", test: /app[\\/]AccountPanel\.tsx$/, priority: 14 },
            { name: "backup-ui", test: /app[\\/](?:BackupPanel|AccountSecurityPanels)\.tsx$/, maxSize: 280_000, priority: 16 },
            { name: "backup-transfer", test: /app[\\/]backup-(?:format|device|sources|drive)\.ts$/, maxSize: 280_000, priority: 17 },
            { name: "backup-restore", test: /app[\\/]backup-restore\.ts$/, maxSize: 280_000, priority: 17 },
            { name: "backup-habits", test: /app[\\/]habit-backup(?:-restore)?\.ts$/, maxSize: 280_000, priority: 18 },
            { name: "backup-legal", test: /app[\\/]backup-legal\.ts$/, priority: 48 },
            { name: "locale-backup", test: /app[\\/]backup-copy\.en\.json$/, priority: 48 },
            { name: "affairs-copy", test: /app[\\/]native-affairs-translations\.json$/, priority: 46 },
            { name: "physis-monitoring", test: /app[\\/]physis[\\/](?:measurements\.tsx|metric-navigation\.tsx|metric-definition-dialog\.tsx|custom-metric-domain\.ts|health-icons\.tsx|health-icon-data\.json|health-icon-names\.ts)$/, maxSize: 280_000, priority: 14 },
            { name: "physis-food-seed", test: /app[\\/]physis[\\/]nutrition-seed\.json$/, priority: 46 },
            { name: "physis-exercise-copy", test: /app[\\/]physis[\\/]exercise-face-pull-copy\.json$/, priority: 48 },
            { name: "physis-reference-data", test: /app[\\/]physis[\\/](?:exercise-library-data\.ts|exercise-expansion-data\.ts|exercise-upper-body-data\.ts|exercise-media-data\.json|food-reference-data\.json|supplement-reference-data\.ts)$/, priority: 46 },
            { name: "physis-reference-catalog", test: /app[\\/]physis[\\/]reference-catalog-(?:domain\.ts|controls\.tsx|store\.ts)$/, maxSize: 280_000, priority: 14 },
            { name: "physis-care", test: /app[\\/]physis[\\/](?:care|supplement-reference)\.tsx$/, maxSize: 280_000, priority: 14 },
            // The growing web-only pilot dictionary must not inflate locale-core.
            { name: "locale-physis", test: /app[\\/]physis[\\/]copy\.en\.json$/, priority: 46 },
            { name: "locale-refinements", test: /app[\\/]ui-refinement-copy\.json$/, priority: 46 },
            { name: "locale-trial", test: /app[\\/]billing-trial-copy\.json$/, priority: 46 },
            { name: "public-documents", test: /app[\\/](?:LegalPage\.tsx|legal-content\.ts)$/, priority: 14 },
            ...REGION_LANGUAGES.filter(code => code !== "en" && code !== "ru").map(locale => ({
              name: `locale-restoration-${locale}`,
              test: new RegExp(`stoicheion-restoration-locales[\\\\/]${locale}\\.json$`),
              priority: 46,
            })),
            {
              name: "shared-task-controls",
              test: /app[\\/](?:SharedTaskPageControls|SharedDependencyPicker|SharedArchivedTasks|SharedTaskDetailsEditor|SharedEntityPreview|SharedEntityComments)\.tsx$/,
              priority: 14,
            },
            ...REGION_LANGUAGES.filter(code => code !== "ru").map((locale) => ({
              name: `locale-work-${locale}`,
              test: new RegExp(`shared-work-translations[\\\\/]${locale}\\.json$`),
              priority: 46,
            })),
            ...localeTransport.groups,
            { name: "locale-habit-reports", test: /app[\\/]habit-report-translations\.json$/, priority: 46 },
            { name: "locale-daily-advice", test: /app[\\/]daily-advice-copy\.json$/, priority: 46 },
            ...["el.a", "el.b", "de", "de.b", "fr", "fr.b", "es", "es.b", "it", "it.b", "pt", "pl", "pl.b", "sr.a", "sr.b", "uk.a", "uk.b", "zh", "tr", "ja", "ja.b"].map((locale) => ({
              name: `locale-${locale}`,
              test: new RegExp(`translations\\.${locale}\\.json$`),
              priority: 45,
            })),
            {
              name: "locale-english",
              test: /app[\\/](?:translations\.en|curated-translations\.en)\.json$/,
              maxSize: 280_000,
              priority: 45,
            },
            {
              name: "locale-years",
              test: /app[\\/]year-translations[\\/][^\\/]+\.json$/,
              maxSize: 280_000,
              priority: 45,
            },
            {
              name: "static-data",
              test: /(?:\.json$|[\\/]references[\\/]days\.txt\?raw$)/,
              maxSize: 280_000,
              priority: 44,
            },
            {
              name: "locale-core",
              test: /app[\\/](?:i18n|region-language)\.ts$/,
              priority: 45,
            },
            {
              name: "device-access",
              test: /app[\\/](?:local-sign-out|private-message-vault)\.ts$/,
              priority: 45,
            },
            {
              name: "react-vendor",
              test: /node_modules[\\/](?:react|react-dom|scheduler)[\\/]/,
              priority: 30,
            },
            {
              name: "astronomy-engine",
              test: /node_modules[\\/]astronomy-engine[\\/]/,
              priority: 20,
            },
            {
              name: "sync-engine",
              test: /app[\\/](?:cloud-sync|workspace-sync-state|tracker-cache|use-shared-task-page|shared-task-details)\.ts$/,
              maxSize: 300_000,
              priority: 15,
            },
            {
              name: "interface-icons",
              test: /app[\\/](?:ExperimentalIcon|NavigationIcon|CalendarModeIcon)\.tsx$/,
              priority: 14,
            },
            {
              name: "calendar-display",
              test: /app[\\/](?:CalendarTaskCounts|MoonPhaseIcon|WeekdaySymbol|TodaySolarTimes)\.tsx$/,
              priority: 14,
            },
            {
              name: "task-form-controls",
              test: /app[\\/](?:TimeClockPicker|CalendarDatePicker|TaskReminderPicker|RecurrenceBuilder|ProjectCompletionDialog|EntryTypeChoice|RecordCalendarChoice|RecordDateTimeRow)\.tsx$/,
              priority: 14,
            },
            {
              name: "tracker-engine",
              test: /app[\\/](?:habits|habit-[^\\/]+|tracker-(?:analytics|core|math)|daily-goal|rewards|achievements|streak-(?:protection|rewards)|mood-tracker|sleep-tracker|addiction-tracker|sacred-practices)\.ts$/,
              priority: 14,
            },
            {
              name: "workspace-layout",
              test: /app[\\/](?:(?:InboxToolbar|WorkspaceHeader|CategorySection|PersonalCategoryPanel|ProjectsHeroMark|TodayBlocks)\.tsx|(?:ui-visibility|use-account-layout|use-sidebar-collapse|use-affair-drag|use-inbox-drag|use-mobile-layout|use-header-control-size|task-count-i18n|today-block-order)\.ts)$/,
              priority: 14,
            },
            {
              name: "web-reminder-ui",
              test: /app[\\/](?:ReminderNotices\.tsx|web-reminder-presentation\.ts)$/,
              priority: 14,
            },
            {
              name: "calendar-engine",
              test: /app[\\/](?:calendar-data|calendar-context|calendar-astronomy|solar-times|day-rhythm|personal-task-schedule|task-recurrence|task-reminders|time-format)\.ts$/,
              priority: 13,
            },
          ],
        },
      },
    },
  },
});
