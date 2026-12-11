import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const origin = process.env.GENESIS_QA_WEB_ORIGIN;
assert.match(origin ?? '', /^http:\/\/127\.0\.0\.1:\d+$/);
const output = process.env.GENESIS_QA_WEB_OUTPUT;
const copy = JSON.parse(readFileSync('contracts/e2ee/migration-copy-v1.json', 'utf8'));
const baseline = process.env.GENESIS_QA_RECOVERY_BASELINE === '1';
const browser = await chromium.launch();
const result = { browser: browser.version(), baseline, cases: [] };
const save = () => writeFileSync(path.join(output, 'visual.json'), JSON.stringify(result, null, 2));
try {
  const context = await browser.newContext({ baseURL: origin, viewport: { width: 1440, height: 980 } });
  await context.route(/^https?:/, route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const login = await context.request.get('/api/qa/login?tier=business');
  assert.equal((await login.json()).synthetic, true);
  const page = await context.newPage();
  for (const [language, labels] of Object.entries(copy)) {
    if (baseline && !['ru', 'en'].includes(language)) continue;
    for (const theme of ['standart', 'standart-dark']) {
      const session = await (await context.request.get('/api/session')).json();
      const prefs = await context.request.put('/api/account/preferences', {
        headers: { Origin: origin, 'X-CSRF-Token': session.csrf },
        data: { language, theme, expectedThemeRevision: session.user.themeRevision },
      });
      assert(prefs.ok(), 'Synthetic preferences returned ' + prefs.status());
      await page.goto('/?lang=' + language + '#today');
      await page.waitForFunction(t => document.documentElement.dataset.genesisTheme === t, theme);
      await page.locator('.account-chip .account-open').click();
      await page.locator('[data-settings-tab=account]').click();
      await page.getByRole('button', {name: labels.title, exact: true}).click();
      const dialog = page.locator('.private-migration-dialog');
      await dialog.getByRole('button', {name: labels.generate, exact: true}).click();
      await dialog.getByRole('button', {name: labels.saved, exact: true}).waitFor();
      if (!baseline) await dialog.getByText(labels.secretNote, {exact: true}).waitFor();
      assert(await dialog.getByRole('button', {name: labels.saved, exact: true}).isDisabled());
      for (const width of [360, 390, 768, 1440]) {
        await page.setViewportSize({width, height: 980});
        await page.evaluate(() => document.fonts.ready);
        const overflow = await dialog.evaluate(el => Math.max(el.scrollWidth - el.clientWidth,
          document.documentElement.scrollWidth - document.documentElement.clientWidth));
        const shot = [language, theme, width].join('-') + '.png';
        if (['ru', 'en'].includes(language)) await page.screenshot({path: path.join(output, shot), animations: 'disabled'});
        result.cases.push({language, theme, width, overflow, ...( ['ru', 'en'].includes(language) ? {shot} : {})});
        save();
        assert(overflow <= 1, 'Horizontal overflow in ' + shot);
      }
      await page.setViewportSize({width: 1440, height: 980});
      // Discard the unsaved, unsubmitted synthetic kit by closing the page.
      await page.goto('about:blank');
    }
  }
  const status = await (await context.request.get('/api/e2ee/v1/status')).json();
  assert.equal(status.scopes.length, 0);
  result.status = 'PASS';
} finally {
  save();
  await browser.close();
}
