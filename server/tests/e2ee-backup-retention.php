<?php
declare(strict_types=1);
require __DIR__.'/e2ee-legacy-workspace.php';

// Only the quarantined database created by the suite runner may be snapshotted.
$configPath = realpath(GENESIS_LOCAL_TEST_CONFIG);
$directory = dirname($configPath);
$ownership = json_decode(file_get_contents($directory.'/owner.json'), true, flags: JSON_THROW_ON_ERROR);
if (($ownership['synthetic'] ?? false) !== true ||
    ($ownership['directory'] ?? '') !== str_replace('\\', '/', $directory) ||
    !hash_equals($ownership['configSha256'], hash_file('sha256', $configPath)) ||
    realpath(genesisConfig()['db_path']) !== realpath($directory.'/genesis.sqlite')) {
    throw new RuntimeException('An owned synthetic database is required');
}
$fixture = legacyWorkspaceFixture();
$scope = genesisE2eeScope($owner, $scopeId);
$manifest = genesisE2eeManifest($db, $scope);
$proof = ['migrationId'=>$fixture['payload']['migrationId'], 'fence'=>1,
    'verifiedCheckpoint'=>$scope['checkpoint_hash']] + $manifest;
genesisE2eeExecute($owner, storeCommand('migration-verify', $proof), $session);
genesisE2eeExecute($owner, storeCommand('migration-commit', $proof + ['generation'=>(int)$scope['generation']]), $session);
storeCheck(genesisE2eeScope($owner, $scopeId)['state'] === 'active');
storeReject(fn()=>genesisE2eeLegacyRequestGate('GET', 'sync/tasks', $owner), 'E2EE_UPGRADE_REQUIRED');

$snapshot = $directory.'/retention-drill.sqlite';
$snapshotConfig = $directory.'/retention-drill.config.php';
if (file_exists($snapshot) || file_exists($snapshotConfig)) throw new RuntimeException('A fresh drill is required');
try {
    // Same database/config capture operations as ops/backup-runtime.php.
    // This exercises logical recovery, independent of Hostinger's own snapshots.
    storeCheck(copy($configPath, $snapshotConfig));
    $db->exec('PRAGMA wal_checkpoint(FULL)');
    $db->exec('VACUUM INTO '.$db->quote($snapshot));
    $restored = new PDO('sqlite:'.$snapshot, options: [PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]);
    $restored->exec('PRAGMA query_only=ON');
    storeCheck($restored->query('PRAGMA integrity_check')->fetchColumn() === 'ok');
    $oldKeyRow = genesisE2eeRow($restored, 'SELECT workspace_key_enc FROM users WHERE id=?', [$owner]);
    $wrapped = base64_decode($oldKeyRow['workspace_key_enc'], true);
    $nonceBytes = SODIUM_CRYPTO_SECRETBOX_NONCEBYTES;
    $backupKey = base64_decode((require $snapshotConfig)['crypto_key'], true);
    $oldKey = sodium_crypto_secretbox_open(substr($wrapped, $nonceBytes), substr($wrapped, 0, $nonceBytes), $backupKey);
    storeCheck(is_string($oldKey) && hash_equals($fixture['raw'], $oldKey));
    sodium_memzero($oldKey);
    sodium_memzero($backupKey);
    $legacy = genesisE2eeRow($restored, 'SELECT title FROM projects WHERE user_id=?', [$owner]);
    storeCheck($legacy['title'] === 'Private project');
    $active = genesisE2eeRow($restored, 'SELECT state,checkpoint_hash FROM e2ee_scopes WHERE scope_id=?', [$scopeId]);
    storeCheck($active['state'] === 'active' && $active['checkpoint_hash'] === genesisE2eeScope($owner, $scopeId)['checkpoint_hash']);
    unset($restored);
} finally {
    unset($restored);
    foreach ([$snapshot, $snapshotConfig] as $path) {
        if (file_exists($path) && !unlink($path)) throw new RuntimeException('Synthetic snapshot cleanup failed');
    }
}
storeCheck(!file_exists($snapshot) && !file_exists($snapshotConfig));
echo "PASS synthetic backup rehearsal: old key and legacy row recoverable from a post-activation SQLite/config pair; active checkpoint matches; test snapshot files removed.\n";

// Rehearse the operator's stop condition on this owned fixture with normal database guards.
$boundKey = genesisE2eeRow($db, 'SELECT workspace_key_enc FROM users WHERE id=?', [$owner]);
$peer = genesisE2eeRow($db, 'SELECT id,workspace_key_enc FROM users WHERE id<>? AND workspace_key_enc IS NOT NULL LIMIT 1', [$owner]);
storeCheck(is_array($peer) && is_string(genesisDecrypt($peer['workspace_key_enc'])));
storeReject(fn()=>$db->prepare('UPDATE users SET workspace_key_enc=NULL WHERE id=? AND workspace_key_enc=?')
    ->execute([$owner,$boundKey['workspace_key_enc']]), 'E2EE_LEGACY_WRITE_FORBIDDEN');
storeCheck(hash_equals($fixture['raw'], genesisDecrypt(genesisE2eeRow($db, 'SELECT workspace_key_enc FROM users WHERE id=?', [$owner])['workspace_key_enc'])));
storeCheck(genesisE2eeRow($db, 'SELECT id,workspace_key_enc FROM users WHERE id=?', [$peer['id']]) === $peer);
$activeWrite = storePut('retention-drill-after-stop', 0, []);
$ack = genesisE2eeExecute($owner, $activeWrite, $session);
$read = genesisE2eeRead($owner, storeCommand('get', ['domain'=>'workspace','objectId'=>'retention-drill-after-stop']), $session);
storeCheck($read['envelopes'] === [$activeWrite['command']['payload']['envelope']]);
storeCheck(genesisE2eeExecute($owner, $activeWrite, $session) === $ack);
echo "PASS scoped old-key retirement stopped by the active database guard; original and neighbor wraps retained; signed active write, exact read and receipt replay passed.\n";
