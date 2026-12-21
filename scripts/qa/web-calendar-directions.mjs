
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { REGION_LANGUAGES } from '../../app/region-language.ts';
import { sunnaHijriMonth } from '../../app/sunna-calendar.ts';

const baseURL = process.argv[2] ?? 'http://127.0.0.1:4394';
assert.match(baseURL, /^http:\/\/127\.0\.0\.1:\d+$/, 'Use the isolated QA server');
const output = resolve('output/qa/sunna-preview');
await mkdir(output, { recursive: true });

const ramadan = sunnaHijriMonth(new Date(2025, 2, 11, 12));
assert.equal(ramadan.length, 29);
assert.equal(ramadan[0].getDate(), 1);
assert.equal(ramadan.at(-1).getDate(), 29);

const browser = await chromium.launch({ channel: 'chromium' });
async function json(response) {
  assert.ok(response.ok(), response.status() + ' ' + new URL(response.url()).pathname + ' ' + await response.text());
  return response.json();
}
async function signIn(context, direction, tier = 'business') {
  const query = new URLSearchParams({ tier, calendar_direction: direction });
  await json(await context.request.get('/api/qa/login?' + query));
  const result = await json(await context.request.get('/api/session'));
  assert.equal(result.calendarDirection, direction);
  return result;
}
const headers = session => ({ Origin: baseURL, 'X-CSRF-Token': session.csrf });

try {
  const publicContext = await browser.newContext({ baseURL, locale: 'en-US', reducedMotion: 'reduce' });
  const home = await publicContext.newPage();
  for (const language of REGION_LANGUAGES) {
    await home.goto('/?lang=' + language);
    const picker = home.locator('.welcome-nav .calendar-direction-picker');
    await picker.waitFor();
    assert.equal(await picker.getByRole('radio').count(), 7);
    assert.deepEqual(await picker.getByRole('radio').evaluateAll(radios => radios.map(radio => radio.value)), ['tasker', 'aurora', 'orthodox', 'sunna', 'tao', 'buddhist', 'catholic']);
    assert.equal(await picker.locator('.calendar-direction-cycle').first().locator('label[data-available="true"]').count(), 4);
    assert.equal(await home.locator('button.google-login-primary').count(), 1);
    assert.equal(await picker.getByRole('radio', { name: 'Genesis.Aurora' }).isChecked(), true);
    assert.equal(await home.locator('html').getAttribute('lang'), language);
    if (language === 'ar') assert.equal(await home.locator('html').getAttribute('dir'), 'rtl');
  }
  for (const width of [360, 390, 768, 1440]) {
    await home.setViewportSize({ width, height: 900 });
    await home.goto('/?lang=' + (width === 390 ? 'ar' : 'en'));
    const picker = home.locator('.welcome-nav .calendar-direction-picker');
    await picker.waitFor();
    assert.ok(await picker.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    const strip = picker.locator('.calendar-direction-options');
    const geometry = await strip.evaluate(node => ({
      rows: new Set([...node.querySelector('.calendar-direction-cycle').children].map(child => Math.round(child.getBoundingClientRect().top))).size,
      overflow: node.scrollWidth - node.clientWidth,
    }));
    assert.equal(geometry.rows, 1, `Single row at ${width}px`);
    assert.equal(await picker.locator('.calendar-direction-motion').count(), 0, 'Reduced motion keeps the strip still');
    if (width <= 390) {
      assert.ok(geometry.overflow > 0, `Horizontal scroll at ${width}px`);
      const last = strip.locator('input').last();
      await last.focus();
      await home.waitForFunction(() => {
        const node = document.querySelector('.calendar-direction-options');
        const container = node?.getBoundingClientRect();
        const end = node?.querySelector('.calendar-direction-cycle')?.lastElementChild?.getBoundingClientRect();
        return container && end && end.left >= container.left - 1 && end.right <= container.right + 1;
      });
    }
    await picker.locator('.calendar-direction-cycle').first().locator('label').filter({ hasText: 'Genesis.Sunna' }).click();
    assert.equal(await picker.getAttribute('data-direction'), 'sunna');
    await home.screenshot({ animations: 'disabled', path: resolve(output, 'after-home-' + width + '.png') });
  }
  await home.goto('/?lang=en');
  const picker = home.locator('.calendar-direction-picker');
  await picker.waitFor();
  const google = home.locator('button.google-login-primary');
  const choices = picker.locator('.calendar-direction-cycle').first().locator('label');
  const previewDirectories = {tasker:'tasker', aurora:'free', orthodox:'orthodox', sunna:'sunna', tao:'tao', buddhist:'buddhist', catholic:'catholic'};
  const previewNames = {tasker:'GENESIS TASKER', aurora:'GENESIS. AURORA', orthodox:'GENESIS. ORTHODOX', sunna:'GENESIS. SUNNA', tao:'GENESIS. TAOISM', buddhist:'GENESIS. BODHI', catholic:'GENESIS. CATHOLIC'};
  for (const [direction, directory] of Object.entries(previewDirectories)) {
    await choices.filter({ has: home.locator('input[value="' + direction + '"]') }).click();
    assert.match(await home.locator('#features h2').last().innerText(), new RegExp(previewNames[direction].replace('.', '\\.'), 'u'));
    const images = await home.locator('#features .public-previews img').evaluateAll(nodes => nodes.map(node => node.getAttribute('src')));
    assert.ok(images.length >= 2 && images.every(source => source.startsWith('/product-preview/' + directory + '/')), direction);
    assert.equal(await home.locator('#pricing .public-plan').getByText(/Gno Meter/i).count() > 0, direction === 'aurora');
    assert.ok((await publicContext.request.get(images[0])).ok(), images[0]);
  }
  await choices.filter({ hasText: 'Genesis.Aurora' }).click();
  assert.equal(await picker.locator('.calendar-direction-wheel, .calendar-direction-arrow').count(), 0);
  for (const future of ['Genesis.Taoism', 'Genesis.Bodhi', 'Genesis.Catholic']) {
    await choices.filter({ hasText: future }).click();
    assert.equal(await google.isDisabled(), true);
    assert.match(await picker.locator('#calendar-direction-description').innerText(), /Coming soon/);
  }
  await choices.filter({ hasText: 'Genesis.Orthodox' }).click();
  assert.equal(await google.isEnabled(), true);
  await picker.getByRole('link', { name: 'Open calendar' }).click();
  await home.waitForURL(url => url.pathname === '/orthodox/app' && url.searchParams.get('lang') === 'en');
  await picker.getByRole('radio', { name: 'Genesis.Orthodox' }).waitFor();
  assert.equal(await picker.getByRole('radio', { name: 'Genesis.Orthodox' }).isChecked(), true);
  const oldPrototype = await publicContext.request.get('/orthodox/index.html?lang=ru', { maxRedirects: 0 });
  assert.equal(oldPrototype.status(), 302);
  assert.equal(oldPrototype.headers().location, '/orthodox/app?lang=ru');
  await home.goBack();
  await picker.waitFor();
  await choices.filter({ hasText: 'Genesis.Aurora' }).click();
  assert.equal(await picker.getAttribute('data-direction'), 'aurora');
  assert.equal(await google.isEnabled(), true);
  await picker.getByRole('radio', { name: 'Genesis.Aurora' }).press('ArrowRight');
  assert.equal(await picker.getByRole('radio', { name: 'Genesis.Orthodox' }).isChecked(), true);
  await picker.getByRole('radio', { name: 'Genesis.Orthodox' }).press('ArrowRight');
  assert.equal(await picker.getByRole('radio', { name: 'Genesis.Sunna' }).isChecked(), true);
  await home.locator('.welcome-nav').getByRole('link', { name: 'Sign In', exact: true }).click();
  assert.equal(new URL(home.url()).hash, '#sign-in');
  assert.equal(await picker.getAttribute('data-direction'), 'sunna');
  await home.goto('/login?lang=en#sign-in');
  await picker.waitFor();
  assert.equal(await picker.getAttribute('data-direction'), 'sunna');
  const loginRequest = home.waitForRequest(request => new URL(request.url()).pathname === '/api/auth/google/start');
  await home.route('**/api/auth/google/start?**', route => route.fulfill({ status: 204 }));
  await home.locator('button.google-login-primary').click();
  assert.equal(new URL((await loginRequest).url()).searchParams.get('calendar_direction'), 'sunna');
  console.log('Landing: seven buttons, four sign-in options, 18 locales, RTL, four widths and keyboard.');
  await home.goto('/tasker?lang=en#sign-in');
  await picker.waitFor();
  assert.ok(await picker.getByRole('radio', { name: 'Genesis Tasker' }).isChecked());
  assert.equal(await home.locator('img[src*="/calendar-sacred.jpg"]').count(), 0);
  assert.equal(await home.locator('.public-plan').getByText(/Gno Meter/).count(), 0);
  await publicContext.close();

  const motionContext = await browser.newContext({ baseURL, locale: 'en-US', reducedMotion: 'no-preference', viewport: { width: 1440, height: 900 } });
  const motionPage = await motionContext.newPage();
  await motionPage.goto('/?lang=en');
  const animated = motionPage.locator('.welcome-nav .calendar-direction-picker');
  const rail = animated.locator('.calendar-direction-options');
  const pause = animated.getByRole('button', { name: 'Pause calendar scrolling' });
  const resume = animated.getByRole('button', { name: 'Resume calendar scrolling' });
  await pause.waitFor();
  assert.equal(await animated.getByRole('radio').count(), 7);
  assert.ok(await animated.getByRole('radio', { name: 'Genesis.Aurora', exact: true }).isChecked());
  const placement = await rail.evaluate(node => {
    const header = node.closest('.welcome-nav').getBoundingClientRect();
    const mark = node.closest('.welcome-nav').querySelector('.welcome-brand').getBoundingClientRect();
    const picker = node.closest('fieldset').getBoundingClientRect();
    const bounds = node.getBoundingClientRect();
    return { width: bounds.width, center: Math.abs((picker.left + picker.right - header.left - header.right) / 2),
      sameRow: bounds.top < mark.bottom && mark.top < bounds.bottom, shadow: getComputedStyle(node).maskImage };
  });
  assert.ok(placement.width > 660 && placement.sameRow && placement.center < 2);
  assert.match(placement.shadow, /linear-gradient/u);
  await motionPage.waitForFunction(() => document.querySelector('.calendar-direction-options').scrollLeft > 18);
  await rail.hover();
  assert.equal(await animated.getAttribute('data-direction-playing'), 'false');
  await pause.click();
  await resume.waitFor();
  const cycleWidth = await rail.evaluate(node => node.firstElementChild.getBoundingClientRect().width);
  await rail.evaluate((node, width) => { node.scrollLeft = width - 18; }, cycleWidth);
  await resume.click();
  await motionPage.waitForFunction(() => document.querySelector('.calendar-direction-options').scrollLeft < 100);
  await pause.click();
  await rail.evaluate((node, width) => { node.scrollLeft = width; }, cycleWidth);
  await animated.locator('.calendar-direction-copy').first().locator('label').filter({ hasText: 'Genesis.Sunna' }).click();
  assert.equal(await animated.getAttribute('data-direction'), 'sunna');
  assert.equal(await animated.getByRole('radio', { name: 'Genesis.Sunna', exact: true }).isChecked(), true);
  await motionPage.screenshot({ animations: 'disabled', path: resolve(output, 'direction-carousel-wide.png') });
  console.log('Calendar strip: in the desktop header, shadow edges, hover pause, seamless loop, and selectable repeated labels.');
  await motionContext.close();

  const auroraContext = await browser.newContext({ baseURL, locale: 'en-US' });
  const sunnaContext = await browser.newContext({ baseURL, locale: 'en-US' });
  const taskerContext = await browser.newContext({ baseURL, locale: 'en-US' });
  const orthodoxContext = await browser.newContext({ baseURL, locale: 'en-US' });
  const outsiderContext = await browser.newContext({ baseURL, locale: 'en-US' });
  const aurora = await signIn(auroraContext, 'aurora');
  let sunna = await signIn(sunnaContext, 'sunna');
  const outsider = await signIn(outsiderContext, 'aurora', 'outsider');
  const tasker = await signIn(taskerContext, 'tasker');
  const orthodox = await signIn(orthodoxContext, 'orthodox');
  assert.equal(orthodox.user.uid, aurora.user.uid);
  assert.equal(tasker.user.uid, aurora.user.uid);
  assert.equal(aurora.user.uid, sunna.user.uid);
  assert.notEqual(aurora.user.uid, outsider.user.uid);
  assert.notEqual(aurora.loginId, sunna.loginId);
  const locked = await sunnaContext.request.get('/api/auth/google/start?calendar_direction=aurora&return_to=%2Faurora', { maxRedirects: 0 });
  assert.equal(locked.status(), 302);
  assert.equal(new URL(locked.headers().location).pathname, '/sunna');

  await json(await sunnaContext.request.post('/api/auth/logout', { headers: headers(sunna), data: {} }));
  assert.equal((await json(await sunnaContext.request.get('/api/session'))).calendarDirection, null);
  const reopened = await signIn(sunnaContext, 'aurora');
  assert.equal(reopened.user.uid, aurora.user.uid);
  await json(await sunnaContext.request.post('/api/auth/logout', { headers: headers(reopened), data: {} }));
  sunna = await signIn(sunnaContext, 'sunna');

  const { space } = await json(await sunnaContext.request.post('/api/shared/spaces', {
    headers: headers(sunna), data: { title: 'Calendar directions collaboration QA' },
  }));
  const { project } = await json(await sunnaContext.request.post('/api/shared/spaces/' + space.id + '/projects', {
    headers: headers(sunna), data: { title: 'Calendar directions project QA', layout: 'board' },
  }));
  const projectPath = '/api/shared/projects/' + project.id;
  const board = await json(await sunnaContext.request.get(projectPath));
  const { task } = await json(await sunnaContext.request.post(projectPath + '/tasks', {
    headers: headers(sunna), data: { title: 'Shared record from Sunna', statusId: board.statuses[0].id, requestId: randomUUID() },
  }));
  const taskPath = projectPath + '/tasks/' + task.id;
  const shared = (await json(await auroraContext.request.get(taskPath))).task;
  assert.equal(shared.id, task.id);
  await json(await auroraContext.request.patch(taskPath, {
    headers: headers(aurora), data: { title: 'Updated from Aurora', expectedRevision: shared.revision, requestId: randomUUID() },
  }));
  const updated = (await json(await sunnaContext.request.get(taskPath))).task;
  assert.equal(updated.id, task.id);
  assert.equal(updated.title, 'Updated from Aurora');
  assert.equal((await json(await taskerContext.request.get(taskPath))).task.id, task.id);
  assert.equal((await json(await orthodoxContext.request.get(taskPath))).task.id, task.id);
  const orthodoxPage = await orthodoxContext.newPage();
  await orthodoxPage.clock.setFixedTime(new Date('2026-04-12T12:00:00Z'));
  await orthodoxPage.goto('/orthodox/?lang=en#calendar');
  await orthodoxPage.waitForURL(url => url.pathname === '/orthodox/app' && url.searchParams.get('lang') === 'en' && url.hash === '#calendar');
  await orthodoxPage.locator('[data-calendar-direction="orthodox"][data-sacred-features="false"]').waitFor();
  await orthodoxPage.locator('.workspace-startup-gate').waitFor({ state: 'hidden' });
  const orthodoxToggle = orthodoxPage.locator('.topbar-actions .orthodox-calendar-toggle');
  assert.equal(await orthodoxToggle.getAttribute('data-calendar-mode'), 'gregorian');
  const civilToday = orthodoxPage.locator('.calendar-mode-day.today');
  const civilKey = await civilToday.getAttribute('data-calendar-date');
  const gregorianDay = await civilToday.locator('.calendar-mode-primary strong').innerText();
  await orthodoxToggle.click();
  assert.equal(await orthodoxToggle.getAttribute('data-calendar-mode'), 'julian');
  assert.equal(await civilToday.getAttribute('data-calendar-date'), civilKey);
  assert.notEqual(await civilToday.locator('.calendar-mode-primary strong').innerText(), gregorianDay);
  assert.equal(await civilToday.getAttribute('data-orthodox-feast'), 'true');
  await civilToday.locator('.calendar-day-open').click();
  assert.match(await orthodoxPage.locator('.orthodox-day-details').innerText(), /Holy Pascha/);
  await orthodoxPage.keyboard.press('Escape');
  await orthodoxPage.locator('.day-details-modal').waitFor({state:'hidden'});
  await orthodoxPage.locator('.main-nav').getByRole('button', { name: 'Today', exact: true }).click();
  await orthodoxPage.locator('[data-orthodox-hero="julian"] [data-orthodox-art="christ.jpg"]').waitFor();
  assert.equal(await orthodoxPage.locator('.solar-landscape-hero').count(), 0);
  await orthodoxToggle.click();
  await orthodoxPage.locator('[data-orthodox-hero="gregorian"] .solar-orthodox-church').waitFor();
  await orthodoxPage.locator('.account-open').click();
  await orthodoxPage.locator('[data-settings-tab="region"]').click();
  await orthodoxPage.getByRole('combobox', {name:'Daily reading'}).selectOption('psalter');
  await orthodoxPage.locator('[data-orthodox-reading="psalter"]').waitFor({state:'attached'});
  await orthodoxPage.keyboard.press('Escape');
  await orthodoxPage.locator('.main-nav').getByRole('button', { name: 'Faith', exact: true }).click();
  await orthodoxPage.locator('.orthodox-worship h1').filter({ hasText: 'Iconostasis' }).waitFor();
  const archive = await json(await orthodoxContext.request.get('/orthodox/library/v1/index.json'));
  const publishedIcons = new Map(archive.map(icon => [icon.id, icon]));
  assert.equal(publishedIcons.size, archive.length);
  for (const id of [6338594, 16605740, 25075863, 26285223, 25804947, 86772181]) {
    assert.equal(publishedIcons.has(id), false, 'Exhibition photo or detail is still indexed: ' + id);
  }
  assert.ok(publishedIcons.has(67773299), 'The complete Novgorod icon should remain searchable');
  await orthodoxPage.waitForFunction(() => /Results\s+[2-9],\d{3}/.test(document.querySelector('.orthodox-icon-results')?.textContent ?? ''));
  assert.equal(await orthodoxPage.locator('.orthodox-icon-grid button').count(), 48);
  await orthodoxPage.locator('[data-icon-of-day] a').last().waitFor();
  const firstIcon = orthodoxPage.locator('.orthodox-icon-grid button').first();
  const iconDialog = orthodoxPage.locator('.orthodox-icon-dialog');
  await firstIcon.hover();
  await orthodoxPage.waitForTimeout(800);
  assert.equal(await iconDialog.count(), 0);
  await firstIcon.click();
  await iconDialog.waitFor();
  await orthodoxPage.keyboard.press('Escape');
  await iconDialog.waitFor({ state: 'detached' });
  const correctedIcon = publishedIcons.get(13503505);
  assert.ok(correctedIcon, 'The museum reproduction of the Church Militant is missing');
  const iconSearch = orthodoxPage.locator('.orthodox-icon-search input');
  await iconSearch.fill('Благословенно воинство');
  await orthodoxPage.locator('.orthodox-icon-grid').getByRole('button', { name: correctedIcon.title, exact: true }).click();
  await iconDialog.waitFor();
  assert.equal(await iconDialog.getByRole('link', { name: 'Open full resolution', exact: true }).getAttribute('href'), correctedIcon.original);
  await orthodoxPage.keyboard.press('Escape');
  await iconDialog.waitFor({ state: 'detached' });
  await iconSearch.fill('');
  await orthodoxPage.getByRole('combobox', { name: 'Icon painter' }).selectOption('rublev');
  assert.ok(await orthodoxPage.locator('.orthodox-icon-grid button').count() > 0);
  assert.ok(await orthodoxPage.locator('.orthodox-icon-grid button').count() < 48);
  await orthodoxPage.getByRole('combobox', { name: 'Icon painter' }).selectOption('');
  await orthodoxPage.getByRole('tab', { name: 'Prayer book', exact: true }).click();
  assert.ok(await orthodoxPage.locator('.orthodox-worship details').count() >= 17);
  assert.ok(await orthodoxPage.locator('.orthodox-prayer-library a').count() >= 400);
  await orthodoxPage.locator('.main-nav').getByRole('button', { name: 'Gospel', exact: true }).click();
  await orthodoxPage.getByRole('combobox', { name: 'Book' }).selectOption('3');
  await orthodoxPage.getByRole('button', { name: 'Chapter 3', exact: true }).click();
  assert.match(await orthodoxPage.locator('.orthodox-scripture-verses').innerText(), /For God so loved the world/);
  await orthodoxPage.getByRole('tab', { name: 'Lives of the Saints' }).click();
  await orthodoxPage.locator('.orthodox-menaion-text').waitFor();
  await orthodoxPage.getByRole('searchbox', { name: 'Find a saint' }).fill('Nicholas');
  await orthodoxPage.getByRole('button', { name: 'Saint Nicholas of Myra', exact: true }).click();
  await orthodoxPage.getByRole('heading', { name: 'Saint Nicholas of Myra' }).waitFor();
  await orthodoxPage.locator('.main-nav').getByRole('button', { name: 'Today', exact: true }).click();
  for (const width of [360, 390, 768, 1440]) {
    await orthodoxPage.setViewportSize({width,height:900});
    for (const theme of ['standart', 'standart-dark']) {
      if (await orthodoxPage.locator('html').getAttribute('data-genesis-theme') !== theme) {
        await orthodoxPage.locator('.theme-mode-toggle').filter({visible:true}).click();
      }
      await orthodoxPage.locator('html[data-genesis-theme="' + theme + '"]').waitFor({state:'attached'});
      const panel = await orthodoxPage.locator('.orthodox-reading').boundingBox();
      assert.ok(panel && panel.x >= -1 && panel.x + panel.width <= width + 1, theme + ' ' + width);
    }
  }
  console.log('Orthodox desktop: Pascha on the same civil day, two panoramas, reading settings, icons, prayer book and both schemes.');
  await orthodoxContext.close();
  const taskerPage = await taskerContext.newPage();
  await taskerPage.goto('/tasker?lang=en#stoicheion');
  await taskerPage.locator('[data-calendar-direction="tasker"][data-sacred-features="false"]').waitFor();
  await taskerPage.locator('.today-view .hero-card').waitFor();
  assert.equal(await taskerPage.locator('.calendar-mode-cycle, .sunna-worship, .sacred-features-setting').count(), 0);
  await taskerContext.close();
  const sameLoginTasker = await auroraContext.newPage();
  await sameLoginTasker.goto('/tasker?lang=en#today');
  await sameLoginTasker.locator('[data-calendar-direction="tasker"][data-sacred-features="false"]').waitFor();
  assert.equal((await json(await auroraContext.request.get('/api/session'))).calendarDirection, 'aurora');
  await sameLoginTasker.close();
  assert.ok([403, 404].includes((await outsiderContext.request.get(taskPath)).status()));
  console.log('PHP API: one account, separate sessions, immutable direction, same shared task ID, outsider denied.');

  const page = await sunnaContext.newPage();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/aurora?lang=en#calendar');
  await page.locator('[data-calendar-direction="sunna"]').waitFor();
  assert.equal(new URL(page.url()).pathname, '/sunna');
  await page.locator('.calendar-mode-calendar').waitFor();
  await page.locator('.workspace-startup-gate').waitFor({ state: 'hidden' });
  await page.locator('.calendar-mode-header').evaluate(node => node.scrollIntoView({ block: 'center' }));
  const calendarChoice = page.locator('.topbar .sunna-calendar-toggle');
  if (await calendarChoice.getAttribute('data-calendar-mode') !== 'hijri') await calendarChoice.click();
  assert.equal(await calendarChoice.getAttribute('data-calendar-mode'), 'hijri');
  await page.screenshot({ path: resolve(output, 'after-sunna-hijri-1440.png') });
  assert.equal(await page.getByRole('button', { name: 'Oracle', exact: true }).count(), 0);
  await calendarChoice.click();
  assert.equal(await calendarChoice.getAttribute('data-calendar-mode'), 'gregorian');
  await page.screenshot({ path: resolve(output, 'after-sunna-gregorian-1440.png') });
  const calendar = page.locator('.calendar-mode-calendar');
  const themeToggle = page.locator('.theme-mode-toggle');
  const initialDark = await themeToggle.getAttribute('aria-pressed') === 'true';
  for (const dark of [initialDark, !initialDark]) {
    const pressed = String(dark);
    if (await themeToggle.getAttribute('aria-pressed') !== pressed) await themeToggle.click();
    await page.locator('.theme-mode-toggle[aria-pressed="' + pressed + '"][aria-busy="false"]').waitFor();
    for (const width of [360, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.locator('.workspace-startup-gate').waitFor({ state: 'hidden' });
      await page.locator('.calendar-mode-header').evaluate(node => node.scrollIntoView({ block: 'center' }));
      assert.ok(await calendar.evaluate(node => node.getBoundingClientRect().width > 0));
      await page.screenshot({ path: resolve(output, 'after-sunna-' + (dark ? 'dark' : 'light') + '-' + width + '.png') });
    }
  }
  await page.getByRole('button', { name: 'Open account settings', exact: true }).click();
  await page.locator('.appearance-settings-stack').waitFor({ state: 'attached' });
  assert.equal(await page.locator('.sacred-features-setting').count(), 0);

  const auroraPage = await auroraContext.newPage();
  await auroraPage.goto('/aurora?lang=en#today');
  await auroraPage.locator('[data-calendar-direction="aurora"][data-sacred-features="true"]').waitFor();
  console.log('Browser: Aurora retains sacred features. Sunna keeps both calendars in two schemes, with no Oracle or sacred toggle.');
} finally {
  await browser.close();
}
