<?php
declare(strict_types=1);

/** Prepare a long, continuous signed history via the production rotation writer. */
function storeFillDirectory(int $revision, array $keysByDevice): void
{
    global $db, $owner, $scopeId, $authority, $session;
    genesisBeginWriteTransaction($db);
    try {
        $scope = genesisE2eeScope($owner, $scopeId);
        $manifest = genesisE2eeManifest($db, $scope);
        while ((int)$scope['directory_revision'] < $revision) {
            $receipt = genesisE2eeExecuteLocked($owner, storeCommand('rotate', [
                'revokedDeviceIds' => [],
                'cryptoEpoch' => (int)$scope['crypto_epoch'] + 1,
                'securityEpoch' => (int)$scope['security_epoch'] + 1,
                'keyId' => 'full-directory-root-' . $scope['directory_revision'],
                'capsules' => array_map(static fn(string $id, array $keys): array =>
                    ['deviceId' => $id, 'capsule' => storeCapsule($keys)], array_keys($keysByDevice), $keysByDevice),
                'recoveryCapsule' => storeCapsule($authority),
                'retiredManifestHash' => $manifest['manifestHash'],
                'retiredObjectCount' => $manifest['objectCount'],
            ]), $session, 'fixture-transaction');
            $scope = genesisE2eeScope($owner, $scopeId);
            if ($receipt['directoryRevision'] !== (int)$scope['directory_revision']) throw new RuntimeException('Unexpected fixture revision');
        }
        $db->commit();
    } catch (Throwable $error) {
        if ($db->inTransaction()) $db->rollBack();
        throw $error;
    }
}

function storeReadPagedDirectory(): array
{
    global $owner, $scopeId, $authority, $device;
    $input = ['scopeId' => $scopeId];
    $checkpoint = 'genesis';
    $revision = 0;
    do {
        $page = genesisE2eeDirectoryResponse($owner, $input);
        storeCheck($page['scopeId'] === $scopeId && $page['directoryPage']['offset'] === $revision);
        foreach ($page['events'] as $packet) {
            $command = $packet['command'];
            storeCheck($command['expectedRevision'] === $revision && $command['checkpointHash'] === $checkpoint);
            genesisE2eeVerifyCommand($packet, ($revision === 0 ? $authority : $device)['signingKey']);
            $hash = genesisE2eeCommandHash($command);
            $checkpoint = $revision++ === 0 ? $hash : storeB64(hash('sha256', $checkpoint . "\0" . $hash, true));
        }
        $offset = $page['directoryPage']['nextOffset'];
        $input = ['scopeId' => $scopeId, 'offset' => $offset,
            'directoryRevision' => $page['directoryRevision'], 'checkpointHash' => $page['checkpointHash']];
    } while ($offset !== null);
    storeCheck($revision === $page['directoryRevision'] && $checkpoint === $page['checkpointHash']);
    return $page;
}
