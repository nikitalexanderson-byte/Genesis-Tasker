import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve, join, basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const [readerSource, fixtureDirectory, countText] = process.argv.slice(2);
const owner = JSON.parse(readFileSync(join(fixtureDirectory, 'owner.json'), 'utf8'));
assert.equal(owner.synthetic, true);
assert.equal(resolve(owner.directory), resolve(fixtureDirectory));
assert.ok(['e2ee-catalogue-capacity', 'e2ee-catalogue-paged'].includes(basename(fixtureDirectory)));
assert.equal(basename(dirname(fixtureDirectory)), 'runtime');
const expectedCount = Number(countText);
assert.ok([10000, 10001].includes(expectedCount));
const fromReader = (name) => import(pathToFileURL(resolve(readerSource, 'app/e2ee', name)).href);
const { verifyDeviceDirectory } = await fromReader('directory.ts');
const { objectManifestHash } = await fromReader('files.ts');
const db = new DatabaseSync(join(fixtureDirectory, 'genesis.sqlite'), { readOnly: true });
try {
  const scope = db.prepare('SELECT * FROM e2ee_scopes WHERE owner_id=? AND kind=?').get('synthetic-e2ee-owner','personal');
  const pin = JSON.parse(scope.recovery_kit).authority;
  const events = db.prepare('SELECT signed_command FROM e2ee_events WHERE scope_id=? ORDER BY revision').all(scope.scope_id)
    .map(row => JSON.parse(row.signed_command));
  const checked = await verifyDeviceDirectory(scope.owner_id, scope.scope_id, pin, events);
  assert.equal(checked.checkpoint.hash, scope.checkpoint_hash);
  assert.equal(checked.cryptoEpoch, 3);
  assert.equal(checked.devices.get('device-a').role, 'owner');
  assert.equal(checked.devices.get('device-b').revoked, true);
  assert.equal(checked.sealedHeads.count, expectedCount);
  let rows;
  if (expectedCount === 10000) {
    rows = JSON.parse(db.prepare('SELECT objects_json FROM e2ee_retired_manifests WHERE scope_id=? AND crypto_epoch=?').get(scope.scope_id, 2).objects_json);
  } else {
    rows = db.prepare('SELECT heads_json FROM e2ee_retired_manifest_pages WHERE scope_id=? AND crypto_epoch=? ORDER BY page_index')
      .all(scope.scope_id, 2).flatMap(page => JSON.parse(page.heads_json));
  }
  assert.equal(rows.length, expectedCount);
  assert.equal(await objectManifestHash(rows), checked.sealedHeads.hash);
  console.log(JSON.stringify({ pass: true, count: expectedCount, cryptoEpoch: checked.cryptoEpoch,
    ownerRoleVerified: true, revokedDeviceVerified: true, directoryCheckpointVerified: true, manifestHashVerified: true }));
} finally { db.close(); }
