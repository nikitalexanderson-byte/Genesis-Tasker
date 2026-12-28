<?php
declare(strict_types=1);
require __DIR__ . '/e2ee-store.php';
require __DIR__ . '/e2ee-full-directory-fixture.inc';

$devices = ['device-a' => $device];
foreach (['extension-b', 'extension-c', 'extension-d'] as $id) {
    $keys = storePair();
    $challenge = genesisE2eeCreateChallenge($owner, $scopeId, $session, ['deviceId' => $id, 'keys' => $public($keys)]);
    $history = [];
    $scope = genesisE2eeScope($owner, $scopeId);
    foreach (genesisE2eeEpochKeys($db, $scopeId) as $epoch => $keyId) {
        if ($epoch < (int)$scope['crypto_epoch']) $history[] = ['cryptoEpoch' => $epoch, 'keyId' => $keyId, 'capsule' => storeCapsule($keys)];
    }
    genesisE2eeExecute($owner, storeCommand('enroll', [
        'challenge' => $challenge, 'capsule' => storeCapsule($keys), 'historyCapsules' => $history,
        'selfProof' => storeSign("GENESIS-E2EE-ENROLLMENT\0v1\0" . genesisE2eeCanonical($challenge), $keys['private']),
    ]), $session);
    $devices[$id] = $keys;
}
storeFillDirectory(2047, $devices);

foreach (['extension-b', 'extension-c', 'extension-d'] as $id) {
    $scope = genesisE2eeScope($owner, $scopeId);
    $revision = (int)$scope['directory_revision'];
    $manifest = genesisE2eeManifest($db, $scope);
    unset($devices[$id]);
    $payload = [
        'revokedDeviceIds' => [$id], 'cryptoEpoch' => (int)$scope['crypto_epoch'] + 1,
        'securityEpoch' => (int)$scope['security_epoch'] + 1, 'keyId' => 'protective-root-' . $revision,
        'capsules' => array_map(static fn(string $recipient, array $keys): array =>
            ['deviceId' => $recipient, 'capsule' => storeCapsule($keys)], array_keys($devices), $devices),
        'recoveryCapsule' => storeCapsule($authority),
        'retiredManifestHash' => $manifest['manifestHash'], 'retiredObjectCount' => $manifest['objectCount'],
    ];
    $packet = storeCommand('rotate', $payload);
    unset($_SERVER['HTTP_X_GENESIS_DIRECTORY_PROTOCOL']);
    if ($revision >= 2048) {
        storeReject(fn() => genesisE2eeExecute($owner, $packet, $session),
            $revision === 2048 ? 'E2EE_DIRECTORY_CAPACITY' : 'E2EE_UPGRADE_REQUIRED');
        storeCheck(genesisE2eeScope($owner, $scopeId) === $scope);
    }
    if ($revision <= 2048) {
        $legacy = genesisE2eeDirectoryResponse($owner, ['scopeId' => $scopeId]);
        storeCheck(count($legacy['events']) === $revision && !isset($legacy['directoryPage']));
    }
    $_SERVER['HTTP_X_GENESIS_DIRECTORY_PROTOCOL'] = '2';
    $incomplete = $payload;
    array_pop($incomplete['capsules']);
    storeReject(fn() => genesisE2eeExecute($owner, storeCommand('rotate', $incomplete), $session), 'E2EE_ROTATION_INCOMPLETE');
    storeCheck(genesisE2eeScope($owner, $scopeId) === $scope);
    storeCheck(!(bool)genesisE2eeRow($db, 'SELECT revoked FROM e2ee_devices WHERE scope_id=? AND device_id=?', [$scopeId, $id])['revoked']);
    $receipt = genesisE2eeExecute($owner, $packet, $session);
    storeCheck($receipt['directoryRevision'] === $revision + 1 && $receipt['signInRequired']);
    storeCheck(genesisE2eeExecute($owner, $packet, $session) === $receipt);
    unset($_SERVER['HTTP_X_GENESIS_DIRECTORY_PROTOCOL']);
    storeCheck(genesisE2eeExecute($owner, $packet, $session) === $receipt);
    if ($revision >= 2048) {
        storeReject(fn() => genesisE2eeDirectoryResponse($owner, ['scopeId' => $scopeId]), 'E2EE_UPGRADE_REQUIRED');
        storeReject(fn() => genesisE2eeRead($owner, storeCommand('get', ['domain' => 'workspace', 'objectId' => 'workspace-main']), $session), 'E2EE_UPGRADE_REQUIRED');
    }
}
$_SERVER['HTTP_X_GENESIS_DIRECTORY_PROTOCOL'] = '2';
storeReject(fn() => genesisE2eeDirectoryResponse($owner, ['scopeId' => $scopeId, 'offset' => 128,
    'directoryRevision' => 2049, 'checkpointHash' => $scope['checkpoint_hash']]), 'E2EE_DIRECTORY_CONFLICT');
$page = storeReadPagedDirectory();
storeCheck($page['directoryRevision'] === 2050);
$read = genesisE2eeRead($owner, storeCommand('get', ['domain' => 'workspace', 'objectId' => 'workspace-main']), $session);
storeCheck(count($read['envelopes']) === 1 && $read['envelopes'][0]['context']['revision'] === 2);
$write = storePut('extension-workspace', 0, []);
storeCheck(genesisE2eeExecute($owner, $write, $session)['revision'] === 1);
echo 'PASS personal directory extension, continuous signed pages, refusals, replay and content access' . PHP_EOL;
