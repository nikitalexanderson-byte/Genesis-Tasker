import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';

const baseURL = process.argv[2] ?? 'http://127.0.0.1:4396';
assert.match(baseURL, /^http:\/\/127\.0\.0\.1:\d+$/, 'Use the isolated QA server');
const before = process.argv.includes('--before');
const output = resolve('output/qa/snow-location');
await mkdir(output, { recursive: true });

const berlin = { latitude: 52.52, longitude: 13.405, name: 'Берлин', country: 'Германия', region: '', timeZone: 'Europe/Berlin' };
const moscow = { latitude: 55.7558, longitude: 37.6173, name: 'Москва', timeZone: 'Europe/Moscow' };
const stamp = '2026-12-17T11:25:00.000Z';
const fixture = JSON.parse(await readFile('tests/fixtures/weather-v1.json', 'utf8'));
const berlinWeather = {
  ...fixture, location: { latitude: berlin.latitude, longitude: berlin.longitude, approximate: true },
  issuedAt: '2026-12-17T11:00:00Z', validAt: '2026-12-17T11:00:00Z', validUntil: '2026-12-17T12:00:00Z',
  expiresAt: '2026-12-17T12:00:00Z', retryAt: '2026-12-17T12:00:00Z', fetchedAt: stamp,
  current: { ...fixture.current, temperatureC: 7, precipitationKind: 'none', condition: 'cloudy',
    precipitationRateMmH: 0, phenomena: [] },
};

const browser = await chromium.launch({ channel: 'chromium' });
try {
  for (const selectedCity of before ? [false] : [false, true]) {
    const context = await browser.newContext({ baseURL, locale: 'ru-RU', timezoneId: moscow.timeZone,
      viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
    try {
      await context.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
      await context.route('https://get.geojs.io/v1/ip/geo.json', route => route.fulfill({
        json: { latitude: berlin.latitude, longitude: berlin.longitude, timezone: berlin.timeZone },
      }));
      await context.route('https://geocoding-api.open-meteo.com/v1/search?**', route => route.fulfill({
        json: { results: [{ latitude: moscow.latitude, longitude: moscow.longitude, timezone: moscow.timeZone }] },
      }));
      const forecastRequests = [];
      await context.route('**/api/weather/v1/current', route => {
        forecastRequests.push(route.request().postDataJSON());
        return route.fulfill({ json: { weather: berlinWeather } });
      });
      const response = await context.request.get('/api/qa/login?tier=free&calendar_direction=sunna');
      assert.ok(response.ok());
      const session = await (await context.request.get('/api/session')).json();
      await context.addInitScript(({ uid, saved }) => {
        if (saved) localStorage.setItem('genesis-solar-place-v1', JSON.stringify(saved));
        localStorage.setItem(`genesis-email-notice:${uid}`, String(Date.now() + 86400000));
        localStorage.setItem(`genesis-support-notice:${uid}`, JSON.stringify({
          cohort: 'free:false', nextAt: new Date(Date.now() + 86400000).toISOString(),
        }));
      }, { uid: session.user.uid, saved: selectedCity ? berlin : null });
      const page = await context.newPage();
      await page.clock.setFixedTime(new Date(stamp));
      await page.goto('/sunna?lang=ru#today');
      await page.locator('.genesis-app[data-calendar-direction="sunna"][aria-busy="false"]').waitFor();
      await page.locator('.workspace-startup-gate').waitFor({ state: 'hidden' });
      const today = page.locator('.today-view .hero-card');
      const worship = page.locator('.sunna-worship[data-sunna-view="today"] .sunna-card').first();
      if (before || selectedCity) {
        await today.locator('.solar-weather-reading').filter({ hasText: '+7' }).waitFor();
        await worship.getByText('Europe/Berlin', { exact: true }).waitFor();
        assert.ok(forecastRequests.some(request => request.longitude === berlin.longitude &&
          request.locationSource === (selectedCity ? 'selected-city' : 'network')));
        await today.locator('.solar-landscape-terrain[src*="/solar-landscapes-v1/temperate/12.webp"]').evaluate(async image => image.decode());
        assert.equal(await today.locator('.solar-landscape-hero').getAttribute('data-solar-snow-cover'), 'false');
      } else {
        await worship.getByText('Europe/Moscow', { exact: true }).waitFor();
        await today.locator('.solar-weather-city-button').waitFor();
        await today.locator('.solar-landscape-terrain[src*="/deep-snow/temperate/12.webp"]').evaluate(async image => image.decode());
        assert.equal(forecastRequests.length, 0, 'A time zone is an approximate season, not a confirmed weather location');
      }
      const id = before ? 'before' : selectedCity ? 'selected-berlin' : 'after';
      await today.screenshot({path: resolve(output, `${id}.png`), animations: 'disabled'});
      console.log(before ? 'Reproduced Berlin +7 °C and bare terrain with a Moscow device time zone.'
        : selectedCity ? 'Explicitly selected Berlin still shows its weather and terrain.'
          : 'Automatic Berlin was rejected. Moscow has a decoded winter landscape and an explicit city control.');
    } finally { await context.close(); }
  }
} finally { await browser.close(); }
