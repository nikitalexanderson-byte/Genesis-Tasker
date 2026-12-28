import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { createSecureContext, TLSSocket } from 'node:tls';
import { request } from 'playwright';
import { resolveBackendPhp, backendPhpEnvironment } from './backend-php.mjs';
import { cleanupBackendRuntime } from './backend-cleanup.mjs';
import { waitForQaBackend } from './backend-ready.mjs';

const runId = 'calendar-oauth-' + Date.now();
const output = path.resolve('output/qa', runId);
const runtime = path.join(output, 'runtime');
mkdirSync(output);
const php = await resolveBackendPhp();
const cert = path.join(output, 'qa-cert.pem');
const key = path.join(output, 'qa-key.pem');
const openssl = process.env.GENESIS_QA_OPENSSL ??
  (process.platform === 'win32' ? 'C:/Program Files/Git/usr/bin/openssl.exe' : 'openssl');
const hosts = ['oauth2.googleapis.com', 'openidconnect.googleapis.com', 'www.googleapis.com', 'tasks.googleapis.com'];
const setupCert = spawnSync(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
  '-keyout', key, '-out', cert, '-subj', '/CN=GENESIS calendar OAuth QA',
  '-addext', 'subjectAltName=' + hosts.map(host => 'DNS:' + host).join(',')], { windowsHide: true });
assert.equal(setupCert.status, 0, 'Create isolated TLS certificate');

const listen = server => new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => resolve(server.address().port));
});
const close = server => new Promise(resolve => server.close(resolve));
const owner = 'qa-' + runId + '-business';
const identity = { sub: 'synthetic-' + owner, email: owner + '@example.invalid', email_verified: true, name: 'QA Business' };
const identityScopes = 'openid email profile';
const tasksScope = 'https://www.googleapis.com/auth/tasks';
const calendarScope = 'https://www.googleapis.com/auth/calendar.app.created';
const scopes = [identityScopes, calendarScope, tasksScope].join(' ');
const grants = new Map();
const events = new Map();
let calendarCreates = 0;
const provider = createServer(async (req, res) => {
  const send = (payload, status = 200) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(payload));
  };
  try {
    const parts = [];
    for await (const part of req) parts.push(part);
    const body = Buffer.concat(parts).toString('utf8');
    const url = new URL(req.url, 'https://' + req.headers.host);
    if (url.hostname === 'oauth2.googleapis.com' && url.pathname === '/token' && req.method === 'POST') {
      const fields = new URLSearchParams(body);
      const code = fields.get('code');
      assert.equal(fields.get('client_id'), 'isolated-calendar-client');
      assert.ok(grants.has(code));
      assert.ok(fields.get('code_verifier'));
      const serviceGrant = grants.get(code);
      grants.delete(code);
      return send({ access_token: 'fixture-access', expires_in: 3600, scope: serviceGrant ?? identityScopes,
        ...(serviceGrant ? { refresh_token: 'fixture-calendar-refresh' } : {}) });
    }
    assert.equal(req.headers.authorization, 'Bearer fixture-access');
    if (url.hostname === 'openidconnect.googleapis.com' && url.pathname === '/v1/userinfo' && req.method === 'GET') return send(identity);
    if (url.hostname === 'tasks.googleapis.com' && req.method === 'GET') return send({ items: [] });
    if (url.hostname === 'www.googleapis.com') {
      if (req.method === 'POST' && url.pathname === '/calendar/v3/calendars') {
        calendarCreates += 1;
        return send({ id: 'fixture-calendar' });
      }
      const match = url.pathname.match(/^\/calendar\/v3\/calendars\/fixture-calendar\/events(?:\/([^/]+))?$/);
      if (match && req.method === 'GET') {
        const requested = url.searchParams.get('privateExtendedProperty')?.split('=')[1];
        return send({ items: [...events.values()].filter(event => !requested || event.extendedProperties.private.genesisTaskId === requested) });
      }
      if (match && (req.method === 'POST' || req.method === 'PUT')) {
        const id = match[1] ?? 'fixture-event-' + (events.size + 1);
        const event = { ...JSON.parse(body), id, status: 'confirmed', updated: new Date().toISOString() };
        events.set(id, event);
        return send(event);
      }
    }
    send({ error: 'ISOLATED_ROUTE_NOT_FOUND' }, 404);
  } catch {
    send({ error: 'ISOLATED_REQUEST_REJECTED' }, 500);
  }
});

const sockets = new Set();
const secureContext = createSecureContext({ key: readFileSync(key), cert: readFileSync(cert) });
const proxy = createServer((_req, res) => { res.writeHead(403); res.end(); });
proxy.on('connect', (req, socket, head) => {
  // All supported hosts terminate at the in-process fixture. No upstream forwarding.
  if (!hosts.some(host => req.url === host + ':443')) {
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
    return;
  }
  socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
  if (head.length) socket.unshift(head);
  const secure = new TLSSocket(socket, { isServer: true, secureContext });
  sockets.add(secure);
  secure.on('error', () => secure.destroy());
  secure.on('close', () => sockets.delete(secure));
  provider.emit('connection', secure);
});

let api;
let stopped;
const clients = [];
try {
  const proxyPort = await listen(proxy);
  const probe = createServer();
  const apiPort = await listen(probe);
  await close(probe);
  const origin = 'http://127.0.0.1:' + apiPort;
  const setup = spawnSync(php, ['scripts/qa/backend-fixture.php', '--dir=' + runtime, '--origin=' + origin,
    '--run-id=' + runId, '--calendar-directions', '--calendar-oauth'], { windowsHide: true, encoding: 'utf8' });
  assert.equal(setup.status, 0, setup.stderr);
  const proxyURL = 'http://127.0.0.1:' + proxyPort;
  api = spawn(php, ['-d', 'curl.cainfo=' + cert, '-d', 'disable_functions=mail', '-S', '127.0.0.1:' + apiPort,
    'scripts/qa/backend-router.php'], {
    env: { ...process.env, ...backendPhpEnvironment(php), HTTPS_PROXY: proxyURL, https_proxy: proxyURL,
      NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost',
      GENESIS_FULL_QA: 'isolated', GENESIS_FULL_QA_DIR: runtime.replaceAll('\\', '/') },
    windowsHide: true, stdio: 'ignore',
  });
  stopped = new Promise(resolve => api.once('close', resolve));
  await waitForQaBackend(api, origin, runId);
  async function client() {
    const result = await request.newContext({ baseURL: origin, extraHTTPHeaders: { Origin: origin } });
    clients.push(result);
    return result;
  }
  async function session(client) {
    return (await client.get('/api/session')).json();
  }
  const nativeClient = await client();
  const nativeSession = await session(nativeClient);
  for (const [data, status] of [[{ calendarDirection: 'sunna' }, 200], [{ calendarDirection: 'tao' }, 400], [{}, 200]]) {
    const challenge = await nativeClient.post('/api/auth/google/native/challenge', {
      headers: { 'X-CSRF-Token': nativeSession.csrf }, data,
    });
    assert.equal(challenge.status(), status);
    const result = await challenge.json();
    if (status === 200) assert.ok(result.nonce && result.serverClientId);
    else assert.equal(result.error, 'CALENDAR_DIRECTION_UNAVAILABLE');
  }

  async function exchange(client, purpose, direction, expectedPath, callbackOverride, service) {
    const query = new URLSearchParams({ purpose, return_to: expectedPath });
    if (direction) query.set('calendar_direction', direction);
    if (service) query.set('service', service);
    const start = await client.get('/api/auth/google/start?' + query, { maxRedirects: 0 });
    assert.equal(start.status(), 302);
    const providerUrl = new URL(start.headers().location);
    assert.equal(providerUrl.origin, 'https://accounts.google.com');
    assert.equal(providerUrl.searchParams.get('redirect_uri'), origin + '/api/auth/google/callback');
    const requestedScopes = purpose === 'services'
      ? service === 'tasks' ? identityScopes + ' ' + tasksScope : scopes
      : identityScopes;
    assert.equal(providerUrl.searchParams.get('scope'), requestedScopes);
    const code = 'fixture-code-' + grants.size + '-' + purpose;
    grants.set(code, purpose === 'services' ? requestedScopes : null);
    const params = new URLSearchParams({ state: providerUrl.searchParams.get('state'), code });
    if (callbackOverride) params.set('calendar_direction', callbackOverride);
    const callback = await client.get('/api/auth/google/callback?' + params, { maxRedirects: 0 });
    assert.equal(callback.status(), 302);
    const returnUrl = new URL(callback.headers().location);
    assert.equal(returnUrl.pathname, expectedPath);
    assert.equal(returnUrl.searchParams.get('auth_error'), null);
    return session(client);
  }
  const aurora = await client();
  const sunna = await client();
  const a = await exchange(aurora, 'login', 'aurora', '/aurora', 'sunna');
  const s = await exchange(sunna, 'login', 'sunna', '/sunna', 'aurora');
  assert.equal(a.user.uid, owner);
  assert.equal(s.user.uid, owner);
  assert.equal(a.calendarDirection, 'aurora');
  assert.equal(s.calendarDirection, 'sunna');
  const tasksOnly = await exchange(aurora, 'services', undefined, '/aurora', undefined, 'tasks');
  assert.equal(tasksOnly.user.googleTasksImportReady, true);
  assert.equal(tasksOnly.user.calendarConnected, false);
  assert.equal(calendarCreates, 0);

  const linked = await exchange(aurora, 'services', undefined, '/aurora');
  assert.equal(linked.calendarDirection, 'aurora');
  assert.equal(linked.user.calendarConnected, true);
  assert.equal(calendarCreates, 1);

  const id = 'calendar-switch-qa';
  const base = { id, title: 'Aurora personal task', dueDate: '2026-12-16', endDate: '2026-12-16', calendarMode: 'profane', done: false };
  async function saveTask(client, session, data) {
    const response = await client.put('/api/tasks/' + id, { headers: { 'X-CSRF-Token': session.csrf }, data });
    assert.ok(response.ok(), await response.text());
    return (await response.json()).task;
  }
  async function readTask(client) {
    const response = await client.get('/api/sync/tasks');
    assert.ok(response.ok(), await response.text());
    const rows = (await response.json()).tasks.filter(row => row.id === id);
    assert.equal(rows.length, 1);
    return rows[0];
  }
  const created = await saveTask(aurora, linked, base);
  const inSunna = await readTask(sunna);
  assert.equal(inSunna.googleEventId, created.googleEventId);
  await saveTask(sunna, s, { ...inSunna, title: 'Completed in Sunna', done: true });
  const updated = await readTask(aurora);
  assert.equal(updated.googleEventId, created.googleEventId);
  assert.equal(updated.title, 'Completed in Sunna');
  assert.equal(updated.done, true);
  assert.equal(events.size, 1);
  console.log('OAuth callback in Aurora and Sunna, one real PHP user, calendar consent, and one personal event ID across both modes: PASS (isolated Google fixture).');
} finally {
  for (const client of clients) await client.dispose();
  if (api && api.exitCode === null) { api.kill(); await stopped; }
  for (const socket of sockets) socket.destroy();
  await close(proxy);
  cleanupBackendRuntime(runtime, output);
}
