<?php
declare(strict_types=1);
require_once __DIR__ . '/e2ee-store.php';

/** A proof binds the exact proposal. Scope freshness, device authorization and
 * archive availability must be checked by the transaction which applies it. */
function genesisRecoveryReplacementCommand(mixed $source): array
{
    $plan = genesisE2eeExactFields($source, ['protocol','ownerId','operationId','personalScopeId','previousAuthority','replacementKit','scopes','originalArchives']);
    $owner = genesisE2eeIdentifier($plan['ownerId']);
    $operation = genesisE2eeIdentifier($plan['operationId']);
    $personalId = genesisE2eeIdentifier($plan['personalScopeId']);
    $previous = genesisE2eePublicKeys($plan['previousAuthority']);
    $replacement = genesisE2eeRecoveryKit($plan['replacementKit'], $owner)['authority'];
    if ($plan['protocol'] !== 2 || $previous['signingKey'] === $replacement['signingKey'] ||
        $previous['receivingKey'] === $replacement['receivingKey'] ||
        !is_array($plan['scopes']) || !array_is_list($plan['scopes']) || !$plan['scopes'] || count($plan['scopes']) > 4096 ||
        !is_array($plan['originalArchives']) || !array_is_list($plan['originalArchives']) || count($plan['originalArchives']) > 4096) {
        genesisE2eeInvalid();
    }
    $personal = null;
    $previousScope = '';
    foreach ($plan['scopes'] as $entry) {
        $scope = genesisE2eeExactFields($entry, ['scopeId','generation','directoryRevision','checkpointHash','cryptoEpoch','securityEpoch','genesisAuthority','rotationHash','historyCapsulesHash']);
        $id = genesisE2eeIdentifier($scope['scopeId']);
        if (strcmp($id, $previousScope) <= 0 || genesisE2eeInteger($scope['directoryRevision'],1) >= GENESIS_E2EE_EXTENDED_DIRECTORY_MAX_EVENTS) genesisE2eeInvalid();
        $previousScope = $id;
        foreach (['generation','cryptoEpoch','securityEpoch'] as $field) genesisE2eeInteger($scope[$field],1);
        foreach (['checkpointHash','rotationHash','historyCapsulesHash'] as $field) genesisE2eeDecode($scope[$field],32);
        genesisE2eePublicKeys($scope['genesisAuthority']);
        if ($id === $personalId) $personal = $scope;
    }
    if ($personal === null) genesisE2eeInvalid();
    $previousArchive = '';
    $replacements = [];
    foreach ($plan['originalArchives'] as $entry) {
        $archive = genesisE2eeExactFields($entry, ['sourceId','sourceHash','replacementId','replacementHash','contentManifestHash']);
        $sourceId = genesisE2eeIdentifier($archive['sourceId']);
        $replacementId = genesisE2eeIdentifier($archive['replacementId']);
        if (strcmp($sourceId, $previousArchive) <= 0 || $sourceId === $replacementId || isset($replacements[$replacementId])) genesisE2eeInvalid();
        $previousArchive = $sourceId;
        $replacements[$replacementId] = true;
        foreach (['sourceHash','replacementHash','contentManifestHash'] as $field) genesisE2eeDecode($archive[$field],32);
    }
    return ['protocol'=>1,'ownerId'=>$owner,'scopeId'=>$personal['scopeId'],'deviceId'=>'recovery','action'=>'approve-recovery-replacement-v2',
        'expectedRevision'=>$personal['directoryRevision'],'checkpointHash'=>$personal['checkpointHash'],'securityEpoch'=>$personal['securityEpoch'],
        'operationId'=>$operation,'payload'=>['plan'=>$plan]];
}

function genesisVerifyRecoveryReplacement(mixed $plan, mixed $proofs, array $expectedPrevious, array $expectedReplacement): string
{
    $command = genesisRecoveryReplacementCommand($plan);
    $value = $command['payload']['plan'];
    $proofs = genesisE2eeExactFields($proofs, ['previous','replacement']);
    $previous = genesisE2eePublicKeys($expectedPrevious);
    $replacement = genesisE2eePublicKeys($expectedReplacement);
    foreach (['signingKey','receivingKey'] as $field) {
        if (!hash_equals($previous[$field], $value['previousAuthority'][$field]) ||
            !hash_equals($replacement[$field], $value['replacementKit']['authority'][$field])) genesisE2eeInvalid();
    }
    foreach (['previous'=>$previous,'replacement'=>$replacement] as $role=>$authority) {
        genesisE2eeVerifyCommand(['command'=>$command,'signature'=>$proofs[$role]], $authority['signingKey']);
    }
    return genesisE2eeCommandHash($command);
}

/** Checks a prepared rotation against the signed plan and current database
 * state while the account-level caller owns the write transaction. */
function genesisVerifyRecoveryScopeReplacement(PDO $db, array $scope, array $anchor, mixed $rotation, mixed $history): void
{
    if (!$db->inTransaction()) throw new LogicException('E2EE_TRANSACTION_CONTEXT_INVALID');
    $current = ['scopeId'=>$scope['scope_id'],'generation'=>(int)$scope['generation'],
        'directoryRevision'=>(int)$scope['directory_revision'],'checkpointHash'=>$scope['checkpoint_hash'],
        'cryptoEpoch'=>(int)$scope['crypto_epoch'],'securityEpoch'=>(int)$scope['security_epoch']];
    foreach ($current as $key=>$value) {
        if ($anchor[$key] !== $value) throw new DomainException('E2EE_DIRECTORY_CONFLICT');
    }
    if (!in_array($scope['state'], ['active','retirement'], true)) throw new DomainException('E2EE_SCOPE_NOT_ACTIVE');
    $initial = genesisE2eeRow($db,'SELECT signed_command FROM e2ee_events WHERE scope_id=? AND revision=1',[$scope['scope_id']]);
    if (!$initial) throw new DomainException('E2EE_DIRECTORY_CONFLICT');
    $bootstrap = json_decode($initial['signed_command'],true,512,JSON_THROW_ON_ERROR)['command'];
    if ($bootstrap['action'] !== 'bootstrap' ||
        genesisE2eeCanonical($bootstrap['payload']['recoveryKit']['authority']) !== genesisE2eeCanonical($anchor['genesisAuthority'])) {
        throw new DomainException('E2EE_AUTHORITY_CHANGED');
    }
    $rotation = genesisE2eeExactFields($rotation, ['cryptoEpoch','securityEpoch','keyId','capsules','recoveryCapsule','retiredManifestHash','retiredObjectCount']);
    $digest = static fn(mixed $value): string => rtrim(strtr(base64_encode(hash('sha256',genesisE2eeCanonical($value),true)),'+/','-_'),'=');
    if (!hash_equals($anchor['rotationHash'],$digest($rotation)) || !hash_equals($anchor['historyCapsulesHash'],$digest($history))) genesisE2eeInvalid();
    $keyId = genesisE2eeIdentifier($rotation['keyId']);
    $epochs = genesisE2eeEpochKeys($db,$scope['scope_id']);
    if ($rotation['cryptoEpoch'] !== $current['cryptoEpoch'] + 1 || $rotation['securityEpoch'] !== $current['securityEpoch'] + 1 ||
        in_array($keyId,$epochs,true)) genesisE2eeInvalid();
    $manifest = genesisE2eeManifest($db,$scope);
    if ($rotation['retiredManifestHash'] !== $manifest['manifestHash'] || $rotation['retiredObjectCount'] !== $manifest['objectCount']) {
        throw new DomainException('E2EE_MANIFEST_MISMATCH');
    }
    genesisE2eeCapsule($rotation['recoveryCapsule']);
    if (!is_array($history) || !array_is_list($history) || count($history) !== count($epochs)) throw new DomainException('E2EE_HISTORY_INCOMPLETE');
    $previousEpoch = 0;
    foreach ($history as $entry) {
        $grant = genesisE2eeExactFields($entry,['cryptoEpoch','keyId','capsule']);
        $epoch = genesisE2eeInteger($grant['cryptoEpoch'],1);
        if ($epoch <= $previousEpoch || ($epochs[$epoch] ?? null) !== $grant['keyId']) throw new DomainException('E2EE_HISTORY_INCOMPLETE');
        $previousEpoch = $epoch;
        genesisE2eeCapsule($grant['capsule']);
    }
    $q = $db->prepare('SELECT device_id,root_capsule FROM e2ee_devices WHERE scope_id=? AND revoked=0 ORDER BY device_id');
    $q->execute([$scope['scope_id']]);
    $devices = $q->fetchAll(PDO::FETCH_KEY_PAIR);
    $q->closeCursor();
    $capsules = $rotation['capsules'];
    if (!$devices || count($devices) > GENESIS_E2EE_EXTENDED_ROTATION_MAX_RECIPIENTS ||
        !is_array($capsules) || !array_is_list($capsules) || count($capsules) !== count($devices)) {
        throw new DomainException('E2EE_ROTATION_INCOMPLETE');
    }
    foreach ($capsules as $entry) {
        $grant = genesisE2eeExactFields($entry,['deviceId','capsule']);
        $id = genesisE2eeIdentifier($grant['deviceId']);
        $capsule = genesisE2eeCapsule($grant['capsule']);
        if (!isset($devices[$id]) || genesisE2eeCanonical($capsule) === genesisE2eeCanonical(json_decode($devices[$id],true,512,JSON_THROW_ON_ERROR))) {
            throw new DomainException('E2EE_ROTATION_INCOMPLETE');
        }
        unset($devices[$id]);
    }
}

/** Commits a previously staged account plan. The authenticated route must use
 * the existing recent-login policy before calling this writer. */
function genesisCommitRecoveryReplacement(string $owner, array $input, ?callable $authorize=null): array
{
    genesisE2eeExactFields($input,['plan','proofs','scopes','authorization']);
    $proofCommand = genesisRecoveryReplacementCommand($input['plan']);
    $plan = $proofCommand['payload']['plan'];
    if ($owner !== $plan['ownerId']) throw new GenesisResourceLimitException(403,'E2EE_SCOPE_FORBIDDEN');
    if (($_SERVER['HTTP_X_GENESIS_RECOVERY_PROTOCOL'] ?? '') !== '2') throw new GenesisResourceLimitException(409,'E2EE_UPGRADE_REQUIRED');
    if (!is_array($input['scopes']) || !array_is_list($input['scopes']) || count($input['scopes']) !== count($plan['scopes'])) genesisE2eeInvalid();
    $authorization = genesisE2eeExactFields($input['authorization'],['command','signature']);
    $command = genesisE2eeCommand($authorization['command']);
    $planHash = genesisE2eeCommandHash($proofCommand);
    $expected = array_replace($proofCommand,['action'=>'commit-recovery-replacement-v2','deviceId'=>$command['deviceId'],'payload'=>['planHash'=>$planHash]]);
    if (genesisE2eeCanonical($command) !== genesisE2eeCanonical($expected)) throw new DomainException('E2EE_CONTEXT_MISMATCH');
    $db = genesisDb();
    genesisBeginWriteTransaction($db);
    try {
        $personal = genesisE2eeScope($owner,$command['scopeId'],'manage');
        if ($personal['kind'] !== 'personal' || $personal['owner_id'] !== $owner || $personal['resource_id'] !== $owner) {
            throw new DomainException('E2EE_SCOPE_BINDING_MISMATCH');
        }
        $device = genesisE2eeRow($db,'SELECT * FROM e2ee_devices WHERE scope_id=? AND device_id=?',[$command['scopeId'],$command['deviceId']]);
        if (!$device || (int)$device['revoked'] || $device['user_id'] !== $owner || $device['role'] !== 'owner') {
            throw new DomainException('E2EE_REVOKED_DEVICE');
        }
        genesisE2eeVerifyCommand($authorization,$device['signing_key']);
        $operation = $plan['operationId'];
        $receipt = genesisE2eeRow($db,'SELECT payload_hash,result FROM e2ee_receipts WHERE scope_id=? AND operation_id=?',[$command['scopeId'],$operation]);
        $fingerprint = genesisE2eeCommandHash($command);
        if ($receipt) {
            if (!hash_equals($receipt['payload_hash'],$fingerprint)) throw new DomainException('E2EE_IDEMPOTENCY_CONFLICT');
            $result = json_decode($receipt['result'],true,512,JSON_THROW_ON_ERROR);
            $db->commit();
            return $result;
        }
        $nextKit = $plan['replacementKit'];
        $prior = ['signingKey'=>$personal['recovery_signing_key'],'receivingKey'=>$personal['recovery_receiving_key']];
        genesisVerifyRecoveryReplacement($plan,$input['proofs'],$prior,$nextKit['authority']);
        if ($authorize !== null) $authorize($owner,$command);
        $q = $db->prepare('SELECT scope_id FROM e2ee_scopes WHERE owner_id=? ORDER BY scope_id');
        $q->execute([$owner]);
        $owned = $q->fetchAll(PDO::FETCH_COLUMN);
        $q->closeCursor();
        if ($owned !== array_column($plan['scopes'],'scopeId')) throw new DomainException('E2EE_RECOVERY_SCOPE_SET_CHANGED');
        foreach ($plan['originalArchives'] as $archive) {
            $manifest = genesisE2eeRow($db,"SELECT payload_hash FROM e2ee_objects WHERE scope_id=? AND generation=? AND domain='attachment' AND object_id=?",
                [$personal['scope_id'],$personal['generation'],$archive['replacementId']]);
            if (!$manifest || !hash_equals($manifest['payload_hash'],$archive['contentManifestHash'])) throw new DomainException('E2EE_ORIGINAL_CUSTODY_UNAVAILABLE');
        }
        $accepted = [];
        foreach ($plan['scopes'] as $index=>$anchor) {
            $entry = genesisE2eeExactFields($input['scopes'][$index],['rotation','historyCapsules','directoryEvent']);
            $scope = genesisE2eeScope($owner,$anchor['scopeId'],'manage');
            if ($scope['owner_id'] !== $owner || !hash_equals($scope['recovery_signing_key'],$prior['signingKey']) ||
                !hash_equals($scope['recovery_receiving_key'],$prior['receivingKey'])) throw new DomainException('E2EE_AUTHORITY_CHANGED');
            $rotation = $entry['rotation'];
            $history = $entry['historyCapsules'];
            genesisVerifyRecoveryScopeReplacement($db,$scope,$anchor,$rotation,$history);
            $event = genesisE2eeExactFields($entry['directoryEvent'],['command','signature']);
            $signed = genesisE2eeVerifyCommand($event,$prior['signingKey']);
            $payload = genesisE2eeExactFields($signed['payload'],['protocol','planHash','kit','rotation','historyCapsules','originalArchives','selfProof']);
            $signature = $payload['selfProof'];
            unset($signed['payload']['selfProof']);
            $expected = ['protocol'=>1,'ownerId'=>$owner,'scopeId'=>$anchor['scopeId'],'deviceId'=>'recovery','action'=>'replace-recovery',
                'expectedRevision'=>$anchor['directoryRevision'],'checkpointHash'=>$anchor['checkpointHash'],'securityEpoch'=>$anchor['securityEpoch'],
                'operationId'=>$operation,'payload'=>['protocol'=>2,'planHash'=>$planHash,'kit'=>$nextKit,'rotation'=>$rotation,'historyCapsules'=>$history,
                    'originalArchives'=>$scope['kind']==='personal'?$plan['originalArchives']:[]]];
            if (genesisE2eeCanonical($signed) !== genesisE2eeCanonical($expected)) throw new DomainException('E2EE_CONTEXT_MISMATCH');
            genesisE2eeVerifyCommand(['command'=>$signed,'signature'=>$signature],$nextKit['authority']['signingKey']);

            genesisE2eeRetireManifest($db,$scope,['manifestHash'=>$rotation['retiredManifestHash'],'objectCount'=>$rotation['retiredObjectCount']],(int)$scope['crypto_epoch']);
            $update = $db->prepare('UPDATE e2ee_devices SET root_capsule=? WHERE scope_id=? AND device_id=?');
            foreach ($rotation['capsules'] as $grant) {
                $update->execute([genesisE2eeJson($grant['capsule']),$scope['scope_id'],$grant['deviceId']]);
            }
            $db->prepare('UPDATE e2ee_scopes SET crypto_epoch=?,security_epoch=?,key_id=?,recovery_signing_key=?,recovery_receiving_key=?,recovery_kit=?,recovery_capsule=?,seal_count=0 WHERE scope_id=?')
                ->execute([$rotation['cryptoEpoch'],$rotation['securityEpoch'],$rotation['keyId'],$nextKit['authority']['signingKey'],
                    $nextKit['authority']['receivingKey'],genesisE2eeJson($nextKit),genesisE2eeJson($rotation['recoveryCapsule']),$scope['scope_id']]);
            genesisE2eeCheckpointEvent($db,$scope,$event);
            $db->prepare('UPDATE e2ee_scopes SET recovery_replaced_at_revision=? WHERE scope_id=?')->execute([$scope['directory_revision'],$scope['scope_id']]);
            $accepted[] = ['scopeId'=>$scope['scope_id'],'directoryRevision'=>$scope['directory_revision'],'checkpointHash'=>$scope['checkpoint_hash']];
        }
        $result = ['protocol'=>2,'operationId'=>$operation,'planHash'=>$planHash,'scopes'=>$accepted];
        $db->prepare('INSERT INTO e2ee_receipts VALUES(?,?,?,?)')->execute([$command['scopeId'],$operation,$fingerprint,genesisE2eeJson($result)]);
        $db->commit();
        return $result;
    } catch (Throwable $error) {
        if ($db->inTransaction()) $db->rollBack();
        throw $error;
    }
}
