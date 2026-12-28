<?php
declare(strict_types=1);
require __DIR__.'/e2ee-store.php';

$makeRotation = static function (array $recipients, array $revoked = []) use ($db,$owner,$scopeId,$device,$authority): array {
    $scope = genesisE2eeScope($owner,$scopeId);
    $heads = genesisE2eeManifest($db,$scope);
    return storeCommand('rotate', [
        'revokedDeviceIds'=>$revoked,
        'cryptoEpoch'=>(int)$scope['crypto_epoch']+1,
        'securityEpoch'=>(int)$scope['security_epoch']+1,
        'keyId'=>'capacity-root-'.$scope['crypto_epoch'],
        'capsules'=>array_map(fn(string $id):array=>['deviceId'=>$id,'capsule'=>storeCapsule($device)],$recipients),
        'recoveryCapsule'=>storeCapsule($authority),
        'retiredManifestHash'=>$heads['manifestHash'],
        'retiredObjectCount'=>$heads['objectCount'],
    ]);
};

// Populate the roster directly in the isolated database. This tests server
// admission and transactional behavior independently of client history parsing.
$registerFixtureRecipient = $db->prepare('INSERT INTO e2ee_devices(scope_id,device_id,user_id,role,signing_key,receiving_key,root_capsule,enrolled_at) VALUES(?,?,?,?,?,?,?,?)');
$recipients = ['device-a'];
for ($count = 2; $count <= 257; $count++) {
    $id = 'capacity-device-'.$count;
    $registerFixtureRecipient->execute([$scopeId,$id,$owner,'owner',$device['signingKey'],$device['receivingKey'],genesisE2eeJson(storeCapsule($device)),$now]);
    $recipients[] = $id;
    if ($count === 255) {
        $before = genesisE2eeScope($owner,$scopeId);
        $receipt = genesisE2eeExecute($owner,$makeRotation($recipients),$session);
        storeCheck($receipt['directoryRevision']===(int)$before['directory_revision']+1);
    }
}
$before = genesisE2eeScope($owner,$scopeId);
storeReject(fn()=>genesisE2eeExecute($owner,$makeRotation($recipients),$session),'E2EE_INVALID_ENVELOPE');
storeCheck(genesisE2eeScope($owner,$scopeId)===$before);
foreach (['capacity-device-258', 'capacity-device-259'] as $fixture) {
    $registerFixtureRecipient->execute([$scopeId,$fixture,$owner,'owner',$device['signingKey'],$device['receivingKey'],genesisE2eeJson(storeCapsule($device)),$now]);
}
$_SERVER['HTTP_X_GENESIS_DIRECTORY_PROTOCOL'] = '2';
storeReject(fn()=>genesisE2eeExecute($owner,$makeRotation([...$recipients,'capacity-device-258'],['capacity-device-259']),$session),'E2EE_INVALID_ENVELOPE');
storeCheck(genesisE2eeScope($owner,$scopeId)===$before);
storeCheck(!(bool)genesisE2eeRow($db,'SELECT revoked FROM e2ee_devices WHERE scope_id=? AND device_id=?',[$scopeId,'capacity-device-259'])['revoked']);
storeCheck(genesisE2eeExecute($owner,$makeRotation($recipients,['capacity-device-258','capacity-device-259']),$session)['directoryRevision']===(int)$before['directory_revision']+1);
unset($_SERVER['HTTP_X_GENESIS_DIRECTORY_PROTOCOL']);
$removed = array_pop($recipients);
storeCheck(genesisE2eeExecute($owner,$makeRotation($recipients,[$removed]),$session)['signInRequired']);

// The verified client history has room for one more protective operation.
$setRevision = $db->prepare('UPDATE e2ee_scopes SET directory_revision=? WHERE scope_id=?');
$setRevision->execute([2047,$scopeId]);
$challenge = genesisE2eeCreateChallenge($owner,$scopeId,$session,['deviceId'=>'one-device-more','keys'=>$public($newDevice)]);
$proof = storeSign("GENESIS-E2EE-ENROLLMENT\0v1\0".genesisE2eeCanonical($challenge),$newDevice['private']);
$currentEpoch = (int)genesisE2eeScope($owner,$scopeId)['crypto_epoch'];
$history = [];
foreach (genesisE2eeEpochKeys($db,$scopeId) as $epoch=>$keyId) {
    if ($epoch < $currentEpoch) $history[] = ['cryptoEpoch'=>$epoch,'keyId'=>$keyId,'capsule'=>storeCapsule($newDevice)];
}
$enrollment = storeCommand('enroll', [
    'challenge'=>$challenge,
    'capsule'=>storeCapsule($newDevice),
    'historyCapsules'=>$history,
    'selfProof'=>$proof,
]);
storeReject(fn()=>genesisE2eeExecute($owner,$enrollment,$session),'E2EE_DIRECTORY_CAPACITY');
storeCheck(!genesisE2eeRow($db,'SELECT 1 FROM e2ee_devices WHERE scope_id=? AND device_id=?',[$scopeId,'one-device-more']));
storeCheck((int)genesisE2eeRow($db,'SELECT consumed FROM e2ee_challenges WHERE id=?',[$challenge['id']])['consumed']===0);

$lastRotation = $makeRotation($recipients);
$lastReceipt = genesisE2eeExecute($owner,$lastRotation,$session);
storeCheck($lastReceipt['directoryRevision']===2048);
storeCheck(genesisE2eeExecute($owner,$lastRotation,$session)===$lastReceipt);
$full = genesisE2eeScope($owner,$scopeId);
storeReject(fn()=>genesisE2eeExecute($owner,$makeRotation($recipients),$session),'E2EE_DIRECTORY_CAPACITY');
storeCheck(genesisE2eeScope($owner,$scopeId)===$full);
$write = storePut('capacity-full-workspace',0,[]);
$writeReceipt = genesisE2eeExecute($owner,$write,$session);
$read = genesisE2eeRead($owner,storeCommand('get',['domain'=>'workspace','objectId'=>'capacity-full-workspace']),$session);
storeCheck($read['envelopes']===[$write['command']['payload']['envelope']]);
storeCheck(genesisE2eeExecute($owner,$write,$session)===$writeReceipt);
storeCheck((int)genesisE2eeScope($owner,$scopeId)['directory_revision']===2048);
$setRevision->execute([2049,$scopeId]);
storeReject(fn()=>genesisE2eeExecute($owner,$makeRotation($recipients),$session),'E2EE_UPGRADE_REQUIRED');
echo 'PASS directory capacity, preserved enrollment challenge, receipt replay, and full-scope content access'.PHP_EOL;
