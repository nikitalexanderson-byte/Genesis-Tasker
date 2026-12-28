<?php
declare(strict_types=1);
require __DIR__ . '/e2ee-store.php';
require_once dirname(__DIR__) . '/src/e2ee-recovery-replacement.php';

$next = storePair();
$replacementKit = $kit;
$replacementKit['authority'] = $public($next);
$replacementKit['protectedKeys']['ciphertext'] = storeB64(random_bytes(256));
$scope = genesisE2eeScope($owner, $scopeId);
$plan = ['protocol'=>2,'ownerId'=>$owner,'operationId'=>'synthetic-recovery-replacement','personalScopeId'=>$scopeId,'previousAuthority'=>$kit['authority'],
    'replacementKit'=>$replacementKit,'scopes'=>[['scopeId'=>$scopeId,'generation'=>(int)$scope['generation'],
        'directoryRevision'=>(int)$scope['directory_revision'],'checkpointHash'=>$scope['checkpoint_hash'],
        'cryptoEpoch'=>(int)$scope['crypto_epoch'],'securityEpoch'=>(int)$scope['security_epoch'],'genesisAuthority'=>$kit['authority'],
        'rotationHash'=>storeB64(random_bytes(32)),'historyCapsulesHash'=>storeB64(random_bytes(32))]],
    'originalArchives'=>[['sourceId'=>'old-original','sourceHash'=>storeB64(random_bytes(32)),
        'replacementId'=>'new-original','replacementHash'=>storeB64(random_bytes(32)),'contentManifestHash'=>storeB64(random_bytes(32))]]];
$command = genesisRecoveryReplacementCommand($plan);
$bytes = genesisE2eeCommandBytes($command);
$proofs = ['previous'=>storeSign($bytes,$authority['private']),'replacement'=>storeSign($bytes,$next['private'])];
storeCheck(genesisVerifyRecoveryReplacement($plan,$proofs,$kit['authority'],$replacementKit['authority'])===genesisE2eeCommandHash($command));
$altered = $plan;
$altered['originalArchives'][0]['contentManifestHash'] = storeB64(random_bytes(32));
storeReject(fn()=>genesisVerifyRecoveryReplacement($altered,$proofs,$kit['authority'],$replacementKit['authority']),'E2EE_UNTRUSTED_COMMAND');
$altered = $plan;
$altered['scopes'][] = $altered['scopes'][0];
storeReject(fn()=>genesisRecoveryReplacementCommand($altered),'E2EE_INVALID_ENVELOPE');
$altered = array_replace($plan, ['personalScopeId'=>'personal:other-scope']);
storeReject(fn()=>genesisRecoveryReplacementCommand($altered),'E2EE_INVALID_ENVELOPE');
$wrongProof = $proofs;
$wrongProof['replacement'] = $proofs['previous'];
storeReject(fn()=>genesisVerifyRecoveryReplacement($plan,$wrongProof,$kit['authority'],$replacementKit['authority']),'E2EE_UNTRUSTED_COMMAND');
storeReject(fn()=>genesisVerifyRecoveryReplacement($plan,$proofs,$replacementKit['authority'],$kit['authority']),'E2EE_INVALID_ENVELOPE');
$manifest = genesisE2eeManifest($db,$scope);
$history = [];
foreach (genesisE2eeEpochKeys($db,$scopeId) as $epoch=>$keyId) {
    $history[] = ['cryptoEpoch'=>$epoch,'keyId'=>$keyId,'capsule'=>storeCapsule($next)];
}
$rotation = ['cryptoEpoch'=>(int)$scope['crypto_epoch']+1,'securityEpoch'=>(int)$scope['security_epoch']+1,
    'keyId'=>'replacement-fresh-root','capsules'=>[['deviceId'=>'device-a','capsule'=>storeCapsule($device)]],
    'recoveryCapsule'=>storeCapsule($next),'retiredManifestHash'=>$manifest['manifestHash'],'retiredObjectCount'=>$manifest['objectCount']];
$digest = static fn(mixed $value):string=>storeB64(hash('sha256',genesisE2eeCanonical($value),true));
$anchor = $plan['scopes'][0];
$anchor['rotationHash'] = $digest($rotation);
$anchor['historyCapsulesHash'] = $digest($history);
genesisBeginWriteTransaction($db);
try {
    genesisVerifyRecoveryScopeReplacement($db,$scope,$anchor,$rotation,$history);
    $stale = array_replace($anchor,['directoryRevision'=>$anchor['directoryRevision']-1]);
    storeReject(fn()=>genesisVerifyRecoveryScopeReplacement($db,$scope,$stale,$rotation,$history),'E2EE_DIRECTORY_CONFLICT');
    $short = array_slice($history,0,-1);
    $incomplete = array_replace($anchor,['historyCapsulesHash'=>$digest($short)]);
    storeReject(fn()=>genesisVerifyRecoveryScopeReplacement($db,$scope,$incomplete,$rotation,$short),'E2EE_HISTORY_INCOMPLETE');
    $missing = array_replace($rotation,['capsules'=>[]]);
    $incomplete = array_replace($anchor,['rotationHash'=>$digest($missing)]);
    storeReject(fn()=>genesisVerifyRecoveryScopeReplacement($db,$scope,$incomplete,$missing,$history),'E2EE_ROTATION_INCOMPLETE');
} finally { $db->rollBack(); }
storeCheck(genesisE2eeScope($owner,$scopeId)===$scope);

$submission = static function(array $candidate) use (&$rotation,$history,$authority,$next,$device):array {
    $proof = genesisRecoveryReplacementCommand($candidate);
    $hash = genesisE2eeCommandHash($proof);
    $proofBytes = genesisE2eeCommandBytes($proof);
    $authorization = array_replace($proof,['action'=>'commit-recovery-replacement-v2','deviceId'=>'device-a','payload'=>['planHash'=>$hash]]);
    $event = array_replace($proof,['action'=>'replace-recovery','payload'=>['protocol'=>2,'planHash'=>$hash,
        'kit'=>$candidate['replacementKit'],'rotation'=>$rotation,'historyCapsules'=>$history,'originalArchives'=>$candidate['originalArchives']]]);
    $event['payload']['selfProof'] = storeSign(genesisE2eeCommandBytes($event),$next['private']);
    return ['plan'=>$candidate,'proofs'=>['previous'=>storeSign($proofBytes,$authority['private']),'replacement'=>storeSign($proofBytes,$next['private'])],
        'scopes'=>[['rotation'=>$rotation,'historyCapsules'=>$history,'directoryEvent'=>['command'=>$event,'signature'=>storeSign(genesisE2eeCommandBytes($event),$authority['private'])]]],
        'authorization'=>['command'=>$authorization,'signature'=>storeSign(genesisE2eeCommandBytes($authorization),$device['private'])]];
};
$plan['scopes'] = [$anchor];
$_SERVER['HTTP_X_GENESIS_RECOVERY_PROTOCOL'] = '2';
storeReject(fn()=>genesisCommitRecoveryReplacement($owner,$submission($plan)),'E2EE_ORIGINAL_CUSTODY_UNAVAILABLE');
storeCheck(genesisE2eeScope($owner,$scopeId)===$scope);
$archive = storePut($plan['originalArchives'][0]['replacementId'],0,[],'attachment');
$archiveReceipt = genesisE2eeExecute($owner,$archive,$session);
$plan['originalArchives'][0]['contentManifestHash'] = $archiveReceipt['payloadHash'];
$manifest = genesisE2eeManifest($db,$scope);
$rotation['retiredManifestHash'] = $manifest['manifestHash'];
$rotation['retiredObjectCount'] = $manifest['objectCount'];
$plan['scopes'][0]['rotationHash'] = $digest($rotation);
$request = $submission($plan);
$receipt = genesisCommitRecoveryReplacement($owner,$request);
storeCheck($receipt['scopes'][0]['directoryRevision']===(int)$scope['directory_revision']+1);
storeCheck(genesisCommitRecoveryReplacement($owner,$request)===$receipt);
$directory = genesisE2eeDirectoryResponse($owner,['scopeId'=>$scopeId]);
storeCheck(end($directory['events'])['command']['payload']['originalArchives']===$plan['originalArchives']);
$active = genesisE2eeScope($owner,$scopeId);
storeCheck((int)$active['crypto_epoch']===(int)$scope['crypto_epoch']+1 && $active['recovery_signing_key']===$next['signingKey']);
$challenge = genesisE2eeCreateChallenge($owner,$scopeId,$session,['deviceId'=>'old-kit-enrollment','keys'=>$public($newDevice)]);
$oldGrant = ['challenge'=>$challenge,'capsule'=>storeCapsule($newDevice),'historyCapsules'=>[],
    'selfProof'=>storeSign("GENESIS-E2EE-ENROLLMENT\0v1\0".genesisE2eeCanonical($challenge),$newDevice['private'])];
storeReject(fn()=>genesisE2eeExecute($owner,storeCommand('enroll',$oldGrant,'recovery'),$session),'E2EE_UNTRUSTED_COMMAND');
storeCheck(count(genesisE2eeRead($owner,storeCommand('get',['domain'=>'workspace','objectId'=>'workspace-main']),$session)['envelopes'])===1);
unset($_SERVER['HTTP_X_GENESIS_RECOVERY_PROTOCOL']);
storeReject(fn()=>genesisE2eeDirectoryResponse($owner,['scopeId'=>$scopeId]),'E2EE_UPGRADE_REQUIRED');
echo 'PASS recovery replacement signatures, scope validation, atomic commit, exact replay and legacy guard' . PHP_EOL;
