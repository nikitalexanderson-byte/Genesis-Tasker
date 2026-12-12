import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// Keep only surface names and counts. Never save the matched console or response.
export function trackPrivateMarkers(context, markers) {
  const consoleHits = new Set();
  let consoleMessages = 0;
  context.on('console', message => {
    consoleMessages++;
    for (const [type, value] of Object.entries(markers)) {
      if (message.text().includes(value)) consoleHits.add(type);
    }
  });
  return async (page, output, filename='surface-scan.json') => {
    const observed = await page.evaluate(async entries => {
      const hits = {};
      function scan(surface, value) {
        for (const [type, marker] of entries) {
          if (value.includes(marker)) (hits[surface] ??= {})[type] = true;
        }
      }
      const localStorageClasses = {};
      for (const [key, value] of Object.entries(localStorage)) {
        const stored = JSON.stringify([key, value]);
        scan('localStorage', stored);
        if (entries.some(([, marker]) => stored.includes(marker))) {
          const known = ['genesis-calendar-v2:', 'genesis-workspace-sync-state-v1:', 'genesis-last-user-v2'];
          const family = known.find(prefix => key.startsWith(prefix)) ?? 'other';
          localStorageClasses[family] = (localStorageClasses[family] ?? 0) + 1;
        }
      }
      scan('sessionStorage', JSON.stringify(Object.entries(sessionStorage)));
      let notifications = 0;
      for (const registration of await navigator.serviceWorker.getRegistrations()) {
        for (const item of await registration.getNotifications()) {
          notifications++;
          scan('notifications', JSON.stringify([item.title, item.body, item.data, item.tag]));
        }
      }
      let cacheEntries = 0, cacheBytes = 0;
      for (const name of await caches.keys()) {
        const cache = await caches.open(name);
        for (const request of await cache.keys()) {
          const response = await cache.match(request);
          if (!response || response.type === 'opaque') throw new Error('Uninspectable CacheStorage entry');
          scan('cache-url', request.url);
          const bytes = await response.arrayBuffer();
          cacheBytes += bytes.byteLength;
          cacheEntries++;
          scan('cache-response', new TextDecoder().decode(bytes));
        }
      }
      return {hits, localStorageClasses, notifications, cacheEntries, cacheBytes};
    }, Object.entries(markers));
    const serverLog = readFileSync(path.join(output, 'local-api.log'), 'utf8');
    const serverHits = Object.entries(markers).filter(([, value]) => serverLog.includes(value)).map(([type]) => type);
    const result = {
      markers: Object.fromEntries(Object.entries(markers).map(([type, value]) => [type, createHash('sha256').update(value).digest('hex')])),
      consoleMessages, consoleHits: [...consoleHits], serverHits, ...observed
    };
    writeFileSync(path.join(output, filename), JSON.stringify(result, null, 2));
    assert.deepEqual(result.hits, {}, 'Private marker in browser storage or a displayed notification');
    assert.deepEqual(result.consoleHits, [], 'Private marker in a browser console message');
    assert.deepEqual(serverHits, [], 'Private marker in the PHP development server journal');
    return result;
  };
}
