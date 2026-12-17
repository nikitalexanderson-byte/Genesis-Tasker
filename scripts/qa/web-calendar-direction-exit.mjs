import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright';

const baseURL = process.argv[2] ?? 'http://127.0.0.1:4394';
assert.match(baseURL, /^http:\/\/127\.0\.0\.1:\d+$/, 'Use the isolated QA server');
const browser = await chromium.launch({ channel: 'chromium' });
const context = await browser.newContext({ baseURL, locale: 'ru-RU', viewport: { width: 1440, height: 900 } });
const markerKey = 'genesis-local-sign-out-v1';
const queueFixture = 'genesis-pending-mutations-v2:direction-qa-sentinel';
const draftFixture = 'genesis-shared-work-drafts-v1:direction-qa-sentinel';

async function session() {
  const response = await context.request.get('/api/session');
  assert.ok(response.ok());
  return response.json();
}

async function login(direction, tier) {
  const response = await context.request.get('/api/qa/login?' + new URLSearchParams({ tier, calendar_direction: direction }));
  assert.ok(response.ok(), await response.text());
  return session();
}

function taskRecord(page, key, title) {
  return page.evaluate(({ key, title }) => JSON.parse(localStorage.getItem(key) ?? '{}').tasks?.filter(task => task.title === title) ?? [], { key, title });
}

try {
  const originalSession = await login('aurora', 'business');
  const owner = originalSession.user.uid;
  const workspaceKey = 'genesis-calendar-v2:' + owner;
  const title = 'Личное дело между направлениями ' + randomUUID().slice(0, 8);
  const page = await context.newPage();
  const other = await context.newPage();
  await page.goto('/aurora?lang=ru#today');
  await page.locator('main[data-calendar-direction="aurora"][aria-busy="false"]').waitFor();
  await page.getByRole('button', { name: 'Создать задачу', exact: true }).first().click();
  const composer = page.getByRole('dialog', { name: 'Создать · Личное дело', exact: true });
  await composer.getByRole('textbox', { name: 'Новая задача', exact: true }).fill(title);
  await composer.getByRole('button', { name: 'Добавить задачу', exact: true }).click();
  const complete = page.getByRole('button', { name: 'Завершить задачу «' + title + '»', exact: true });
  await complete.click();
  const done = 'Вернуть задачу «' + title + '»';
  await page.getByRole('button', { name: done, exact: true }).waitFor();
  await page.waitForFunction(({ key, title }) => JSON.parse(localStorage.getItem(key) ?? '{}').tasks?.some(task => task.title === title), { key: workspaceKey, title });
  const [record] = await taskRecord(page, workspaceKey, title);
  assert.ok(record.id);

  await other.goto('/aurora?lang=ru#today');
  await other.getByRole('button', { name: done, exact: true }).waitFor();
  await other.evaluate(({ queueFixture, draftFixture }) => {
    localStorage.setItem(queueFixture, 'queue-receipt');
    sessionStorage.setItem(draftFixture, 'other-tab-draft');
  }, { queueFixture, draftFixture });

  await page.locator('button.account-open').click();
  await page.locator('button[data-settings-tab="account"]').click();
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Выйти для смены направления', exact: true }).click();
  await page.locator('button.google-login-primary').waitFor();
  await other.locator('button.google-login-primary').waitFor();
  assert.equal((await session()).user, null);
  assert.equal(await page.evaluate(key => localStorage.getItem(key), queueFixture), 'queue-receipt');
  assert.equal(await other.evaluate(key => sessionStorage.getItem(key), draftFixture), 'other-tab-draft');
  assert.equal((await taskRecord(page, workspaceKey, title))[0].id, record.id);

  const accidental = await login('aurora', 'outsider');
  assert.notEqual(accidental.user.uid, owner);
  await page.reload();
  await page.locator('button.google-login-primary').waitFor();
  assert.equal(await page.locator('main[data-calendar-direction]').count(), 0);
  assert.equal(await page.evaluate(key => JSON.parse(localStorage.getItem(key)).calendarOwner, markerKey), owner);

  await page.route('**/api/auth/google/start?**', route => route.fulfill({ status: 204 }));
  const oauthStart = page.waitForRequest(request => new URL(request.url()).pathname === '/api/auth/google/start');
  await page.locator('.calendar-direction-cycle').first().locator('label').filter({ hasText: 'Genesis.Sunna' }).click();
  await page.locator('button.google-login-primary').click();
  assert.equal(new URL((await oauthStart).url()).searchParams.get('calendar_direction'), 'sunna');
  assert.equal((await session()).user, null);

  const reopened = await login('sunna', 'business');
  assert.equal(reopened.user.uid, owner);
  assert.notEqual(reopened.loginId, originalSession.loginId);
  await page.goto('/sunna?lang=ru#today');
  await page.locator('main[data-calendar-direction="sunna"][aria-busy="false"]').waitFor();
  assert.equal(await page.getByRole('button', { name: done, exact: true }).count(), 1);
  assert.equal(await page.evaluate(key => localStorage.getItem(key), markerKey), null);
  const restored = await taskRecord(page, workspaceKey, title);
  assert.deepEqual(restored.map(task => task.id), [record.id]);
  assert.equal(await page.evaluate(key => localStorage.getItem(key), queueFixture), 'queue-receipt');
  console.log('Direction exit: actual local task retained with the same ID and completion, other tab locked, other owner blocked, same owner resumed.');

  // The release entry does not auto-register a service worker on loopback.
  // Register its actual worker explicitly for this isolated offline navigation.
  await page.evaluate(async () => {
    await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    await navigator.serviceWorker.ready;
  });
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  await page.reload();
  await page.locator('main[data-calendar-direction="sunna"][aria-busy="false"]').waitFor();
  await context.setOffline(true);
  await page.reload();
  await page.locator('main[data-calendar-direction="sunna"][aria-busy="false"]').waitFor();
  assert.equal(await page.getByRole('button', { name: done, exact: true }).count(), 1);
  assert.equal((await taskRecord(page, workspaceKey, title))[0].id, record.id);
  console.log('PWA: cold offline reload restored the verified Sunna view and the same completed task.');
} finally {
  await browser.close();
}
