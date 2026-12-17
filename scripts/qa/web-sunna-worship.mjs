import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { jpegDimensions } from '../jpeg-dimensions.mjs';
import { sunnaHijriYear } from '../../app/sunna-calendar.ts';
import { sunnaLocalDay, sunnaPrayerDay, sunnaQibla } from '../../app/sunna-worship.ts';

const baseURL = process.argv[2] ?? 'http://127.0.0.1:4396';
assert.match(baseURL, /^http:\/\/127\.0\.0\.1:\d+$/, 'Use the isolated QA server');
const capture = process.argv.includes('--capture-gallery');
const output = resolve('output/qa/sunna-worship');
const gallery = resolve('public/product-preview/sunna');
const images = [];
await mkdir(output, { recursive: true });

const place = { latitude: 55.7558, longitude: 37.6173, country: 'Russia', region: '', timeZone: 'Europe/Moscow' };
const midnight = sunnaLocalDay(new Date('2026-03-10T21:05:00Z'), place.timeZone);
assert.equal(midnight.getDate(), 11, 'Use the city day, including after midnight');
const shafi = sunnaPrayerDay(midnight, place, 'shafi');
const hanafi = sunnaPrayerDay(midnight, place, 'hanafi');
assert.equal(shafi.length, 5);
assert.ok(hanafi[2].at > shafi[2].at);
assert.deepEqual(hanafi.filter(({ name }) => name !== 'asr'), shafi.filter(({ name }) => name !== 'asr'));
assert.deepEqual(sunnaPrayerDay(midnight, place, 'maliki'), shafi);
assert.deepEqual(sunnaPrayerDay(midnight, place, 'hanbali'), shafi);
assert.ok(Math.abs(sunnaQibla(place) - 176) <= 1);
assert.deepEqual(sunnaPrayerDay(new Date(2026, 5, 23, 12), { latitude: 89, longitude: 20 }, 'shafi'), []);
const months = sunnaHijriYear(new Date(2026, 2, 10, 12));
assert.equal(months.length, 12);
assert.ok([354, 355].includes(months.flat().length));
assert.equal(new Set(months.flat().map(date => date.getTime())).size, months.flat().length);

const browser = await chromium.launch({ channel: 'chromium' });
try {
  const guest = await browser.newContext({ baseURL, reducedMotion: 'reduce', serviceWorkers: 'block' });
  const home = await guest.newPage();
  await home.goto('/?lang=ru');
  const picker = home.locator('.welcome-nav .calendar-direction-picker');
  await picker.waitFor();
  assert.equal(await picker.getByRole('radio').count(), 6);
  assert.equal(await picker.locator('.calendar-direction-wheel, .calendar-direction-arrow').count(), 0);
  assert.equal(await home.locator('.public-gallery img').count(), 20);
  const choices = picker.locator('.calendar-direction-cycle').first().locator('label');
  await choices.filter({ hasText: 'Genesis.Sunna' }).click();
  assert.equal(await home.locator('.public-gallery img[src*="/sunna/ru/"]').count(), 3);
  assert.equal(await home.locator('.public-gallery img[src*="/free/"]').count(), 0);
  assert.match(await home.locator('#pricing').innerText(), /религиозные функции Sunna доступны бесплатно/);
  assert.doesNotMatch(await home.locator('#pricing .public-plans').innerText(), /Басилея/);
  await choices.filter({ hasText: 'Даосский' }).click();
  assert.equal(await home.locator('button.google-login-primary').isDisabled(), true);
  await choices.filter({ hasText: 'Genesis.Aurora' }).click();
  assert.equal(await home.locator('.public-gallery img[src*="/free/"]').count(), 20);
  await guest.close();

  for (const language of ['ru', 'en']) {
    const context = await browser.newContext({ baseURL, locale: language, timezoneId: place.timeZone,
      viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
    await context.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
    const signedIn = await context.request.get('/api/qa/login?tier=free&calendar_direction=sunna');
    assert.equal(signedIn.ok(), true);
    const session = await (await context.request.get('/api/session')).json();
    assert.equal(session.calendarDirection, 'sunna');
    assert.equal(session.user.subscriptionPlan, 'free');
    await context.addInitScript(({ saved, uid }) => {
      localStorage.setItem('genesis-solar-place-v1', JSON.stringify(saved));
      localStorage.setItem(`genesis-email-notice:${uid}`, String(Date.now() + 86400000));
      localStorage.setItem(`genesis-support-notice:${uid}`, JSON.stringify({ cohort: 'free:false', nextAt: new Date(Date.now() + 86400000).toISOString() }));
    }, { uid: session.user.uid, saved: { ...place, name: language === 'ru' ? 'Москва' : 'Moscow', country: language === 'ru' ? 'Россия' : 'Russia' } });
    const page = await context.newPage();
    await page.goto(`/sunna?lang=${language}#today`);
    const shell = page.locator('.genesis-app[data-calendar-direction="sunna"]');
    await shell.waitFor();
    await page.locator('.workspace-startup-gate').waitFor({ state: 'hidden' });
    await page.locator('.app-sidebar .sunna-mark').waitFor();
    const prayerCard = page.locator('.sunna-worship[data-sunna-view="today"]');
    await prayerCard.locator('.sunna-times dd time').last().waitFor();
    assert.equal(await prayerCard.locator('.sunna-times dd time').count(), 5);
    assert.ok(await prayerCard.locator('blockquote[lang="ar"][dir="rtl"]').isVisible());
    const clock = page.locator('.hero-card .device-clock');
    await clock.waitFor();
    const first = await clock.getAttribute('datetime');
    await page.waitForFunction(value => document.querySelector('.hero-card .device-clock')?.getAttribute('datetime') !== value, first);
    const nav = page.locator('.app-sidebar .main-nav');
    const account = page.locator('.account-panel[role="dialog"]');
    const school = account.locator('[data-settings-group="region"] .sunna-school-choice select');
    const openSchool = async () => {
      await page.locator('.account-open').click();
      await account.locator('[data-settings-tab="region"]').click();
      await school.waitFor();
    };
    const closeSchool = async () => {
      await page.keyboard.press('Escape');
      await account.waitFor({ state: 'hidden' });
    };
    assert.equal(await page.locator('.app-sidebar .sunna-mark').evaluate(node => getComputedStyle(node).backgroundImage), 'none');
    await page.waitForFunction(() => document.querySelector('link[rel="icon"]')?.getAttribute('href')?.endsWith('/icons/sunna.svg'));
    await nav.getByRole('button', { name: language === 'ru' ? 'Ибадат' : 'Ibadat', exact: true }).click();
    const worship = page.locator('.sunna-worship[data-sunna-view="ibadat"]');
    await worship.locator('.sunna-times dd time').last().waitFor();
    const asr = worship.locator('.sunna-times dd time').nth(2);
    const standard = await asr.getAttribute('datetime');
    await openSchool();
    assert.equal(await school.locator('option').count(), 4);
    await school.selectOption('hanafi');
    await closeSchool();
    assert.ok(Date.parse(await asr.getAttribute('datetime')) > Date.parse(standard));
    await openSchool();
    await school.selectOption('maliki');
    await closeSchool();
    assert.equal(await asr.getAttribute('datetime'), standard);
    await page.reload();
    await worship.waitFor();
    await openSchool();
    assert.equal(await school.inputValue(), 'maliki');
    await closeSchool();
    await worship.locator('.sunna-practice details').nth(1).locator('summary').click();
    assert.match(await worship.locator('.sunna-qibla strong').innerText(), /^17[5-7]°$/);
    await worship.locator('.sunna-practice details').nth(1).locator('summary').click();
    const bookmark = worship.locator('.sunna-bookmark');
    await bookmark.click();
    assert.equal(await bookmark.getAttribute('aria-pressed'), 'true');
    await page.reload();
    await bookmark.waitFor();
    assert.equal(await bookmark.getAttribute('aria-pressed'), 'true');
    await bookmark.click();
    const reader = page.locator('.sunna-quran-dialog[open]');
    const library = worship.locator('.sunna-quran-entry button');
    await library.click();
    await reader.waitFor();
    assert.equal(await reader.locator('.sunna-quran-grid li').count(), 114);
    await reader.locator('.sunna-quran-tabs button').nth(1).click();
    assert.equal(await reader.locator('.sunna-quran-grid li').count(), 30);
    await reader.locator('form input').fill('٢:٢٥٥');
    await reader.locator('form button').click();
    const verse = reader.locator('[data-quran-verse="2:255"]');
    await verse.locator('.sunna-quran-translation p').first().waitFor();
    assert.equal(await verse.locator('.sunna-arabic').getAttribute('lang'), 'ar');
    await verse.locator('button').click();
    assert.equal(await verse.locator('button').getAttribute('aria-pressed'), 'true');
    await reader.locator('select').selectOption('fr');
    await verse.locator('.sunna-quran-translation[lang="fr"]').waitFor();
    await page.keyboard.press('Escape');
    await reader.waitFor({ state: 'hidden' });
    assert.equal(await library.evaluate(node => node === document.activeElement), true);
    await context.setOffline(true);
    try {
      await library.click();
      await reader.locator('.sunna-quran-tabs button').nth(2).click();
      await reader.locator('.sunna-quran-links button').filter({ hasText: '2:255' }).click();
      await verse.locator('.sunna-quran-translation[lang="fr"]').waitFor();
      assert.equal(await verse.locator('button').getAttribute('aria-pressed'), 'true');
      await verse.locator('button').click();
      await page.keyboard.press('Escape');
    } finally { await context.setOffline(false); }
    const daily = worship.locator('.sunna-open-verse');
    const dailyRef = (await daily.locator('xpath=..').locator('header p').innerText()).match(/\d+:\d+/u)?.[0];
    assert.ok(dailyRef);
    await daily.click();
    await reader.locator(`[data-quran-verse="${dailyRef}"] .sunna-arabic`).waitFor();
    await page.keyboard.press('Escape');
    const calendarChoice = page.locator('.sunna-calendar-toggle');
    const showHijri = async () => {
      if (await calendarChoice.getAttribute('data-calendar-mode') !== 'hijri') await calendarChoice.click();
      assert.equal(await calendarChoice.getAttribute('data-calendar-mode'), 'hijri');
    };
    await showHijri();
    await page.locator('.app-sidebar .main-nav button').filter({ has: page.locator('[data-icon="calendar"]') }).click();
    await page.locator('.calendar-mode-calendar').waitFor();
    assert.match(await page.locator('.calendar-mode-calendar').getAttribute('aria-label'), /hijri|islamic|ислам|хидж/i);

    if (capture) {
      await mkdir(resolve(gallery, language), { recursive: true });
      await page.goto(`/sunna?lang=${language}#today`);
      await page.locator('.workspace-startup-gate').waitFor({ state: 'hidden' });
      await page.locator('.email-verification-notice').waitFor({ state: 'hidden' });
      const dismissGoogle = page.locator('.google-connect-dismiss');
      if (await dismissGoogle.isVisible()) await dismissGoogle.click();
      const demoTask = page.locator('.today-tasks-panel button.primary-button').first();
      if (await demoTask.isVisible()) {
        await demoTask.click();
        const composer = page.locator('.task-composer-modal');
        await composer.getByRole('textbox').first().fill(language === 'ru' ? 'Подготовить план на неделю' : 'Prepare the weekly plan');
        await composer.locator('button[type="submit"]').first().click();
        await composer.waitFor({ state: 'hidden' });
      }
      await showHijri();
      for (const id of ['today', 'calendar', 'ibadat']) {
        if (id === 'today') await nav.getByRole('button', { name: language === 'ru' ? 'Сегодня' : 'Today', exact: true }).click();
        if (id === 'calendar') await nav.getByRole('button', { name: language === 'ru' ? 'Календарь' : 'Calendar', exact: true }).click();
        if (id === 'ibadat') await nav.getByRole('button', { name: language === 'ru' ? 'Ибадат' : 'Ibadat', exact: true }).click();
        const ready = id === 'calendar' ? page.locator('.calendar-mode-calendar') : page.locator(`.sunna-worship[data-sunna-view="${id}"] .sunna-times dd time`).last();
        await ready.waitFor();
        await page.evaluate(async () => {
          await document.fonts.ready;
          window.scrollTo(0, 0);
          document.querySelectorAll('.app-stage, .workspace').forEach(node => node.scrollTo(0, 0));
        });
        const file = resolve(gallery, language, `${id}.jpg`);
        const screenshot = await page.screenshot({path: file, type:'jpeg', quality: 85, animations: 'disabled'});
        images.push({id, language, viewport:[1440,1000], pixels:jpegDimensions(screenshot), sha256:createHash('sha256').update(screenshot).digest('hex')});
      }
    }

    if (language === 'ru') {
      for (const width of [1440, 768, 390, 360]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto('/sunna?lang=ru#ibadat');
        await worship.waitFor();
        assert.ok(await worship.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
        for (const dark of [false, true]) {
          const toggle = page.locator('.theme-mode-toggle');
          if (await toggle.getAttribute('aria-pressed') !== String(dark)) await toggle.click();
          await page.locator(`.theme-mode-toggle[aria-pressed="${dark}"][aria-busy="false"]`).waitFor();
          await page.screenshot({ path: resolve(output, `ibadat-${dark ? 'dark' : 'light'}-${width}.png`), animations: 'disabled' });
        }
        if (width < 600) {
          await page.locator('.app-brand-header > button[aria-haspopup="dialog"]').click();
          const drawer = page.locator('.sunna-mobile-menu[open]');
          assert.equal(await drawer.locator('.sunna-calendar-toggle').count(), 0);
          await drawer.getByRole('button', { name: 'Закрыть', exact: true }).click();
          assert.ok(await page.locator('.app-brand-header .sunna-calendar-toggle').isVisible());
        }
      }
    }
    await context.close();
  }
  if (capture) await writeFile(resolve(gallery,'manifest.json'), JSON.stringify({direction:'sunna',plan:'free',syntheticData:true,images},null,2)+'\n');
  console.log('PASS: Sunna logo, ticking clock, free Ibadat, ayat and bookmark, Qibla, four schools, six buttons, gallery switching and responsive light/dark views.');
} finally { await browser.close(); }
