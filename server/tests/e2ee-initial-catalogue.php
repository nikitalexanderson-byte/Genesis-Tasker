<?php
declare(strict_types=1);
if (getenv('GENESIS_IMPROVEMENTS_TEST') !== 'isolated') throw new RuntimeException('Isolated synthetic environment required.');
require __DIR__.'/e2ee-store.php';

// The real writer crosses the compatibility boundary on the final synthetic
// row. The mounted fixture separately starts with only ordinary legacy maps.
$owner='synthetic-initial-catalogue';
$scopeId='personal:'.$owner;
$db->prepare('INSERT INTO users(id,google_sub,email,display_name,created_at,updated_at) VALUES(?,?,?,?,?,?)')
    ->execute([$owner,$owner,'initial@example.invalid','Synthetic',genesisNow(),genesisNow()]);
$c=$bootstrap['command'];
unset($c['payload']['selfProof']);
$c['ownerId']=$owner;
$c['scopeId']=$scopeId;
$c['payload']['resourceId']=$owner;
$c['payload']['recoveryKit']['ownerId']=$owner;
$c['payload']['recoveryKit']['protectedKeys']['ownerId']=$owner;
$c['payload']['selfProof']=storeSign(genesisE2eeCommandBytes($c),$device['private']);
$initialBootstrap=['command'=>$c,'signature'=>storeSign(genesisE2eeCommandBytes($c),$authority['private'])];
storeCheck(genesisE2eeBootstrap($owner,$initialBootstrap)['state']==='preparing');
storeCheck((genesisE2eeDirectory($owner,$scopeId)['pagedInitialPlanScope']??null)===$scopeId);
storeCheck(!genesisE2eePagedInitialPlan('personal:synthetic-e2ee-owner'));
$scope=genesisE2eeScope($owner,$scopeId);
$sourceHash=genesisE2eeSourceHash($db,$scope);
$migrationId='large-initial';
$lease=genesisE2eeExecute($owner,storeCommand('migration-start',['migrationId'=>$migrationId,'sourceHash'=>$sourceHash]),$session);
$leaseRef=['migrationId'=>$migrationId,'fence'=>$lease['fence']];
$file=storePut('initial-file',0,$leaseRef,'attachment');
$fileReceipt=genesisE2eeExecute($owner,$file,$session);
$scope=genesisE2eeScope($owner,$scopeId);
$sample=$file['command']['payload']['envelope'];

// Stage synthetic head metadata up to the existing compatibility boundary.
$insert=$db->prepare('INSERT INTO e2ee_objects VALUES(?,?,?,?,?,?,?)');
genesisBeginWriteTransaction($db);
for($i=0;$i<9999;$i++){
    $id=sprintf('shadow-%05d',$i);
    $insert->execute([$scopeId,$scope['generation'],'workspace',$id,1,storeB64(hash('sha256',$id,true)),genesisE2eeJson($sample)]);
}
$db->commit();
$edge=storePut('initial-over-10000',0,$leaseRef,'attachment');
storeCheck(genesisE2eeExecute($owner,$edge,$session)['revision']===1);
$manifest=genesisE2eeManifest($db,$scope);
storeCheck($manifest['objectCount']===10001);
$checkpoint=storeB64(random_bytes(32));
$verify=storeCommand('migration-verify',$leaseRef+$manifest+['verifiedCheckpoint'=>$checkpoint]);
storeCheck(genesisE2eeExecute($owner,$verify,$session)['state']==='verified');
$commit=storeCommand('migration-commit',$leaseRef+$manifest+['verifiedCheckpoint'=>$checkpoint,'generation'=>(int)$scope['generation']]);
$changedCount=$commit['command']['payload'];
$changedCount['objectCount']--;
storeReject(fn()=>genesisE2eeExecute($owner,storeCommand('migration-commit',$changedCount),$session),'E2EE_MIGRATION_UNVERIFIED');
$changedHash=$commit['command']['payload'];
$changedHash['manifestHash']=storeB64(random_bytes(32));
storeReject(fn()=>genesisE2eeExecute($owner,storeCommand('migration-commit',$changedHash),$session),'E2EE_MIGRATION_UNVERIFIED');
$db->exec("CREATE TEMP TRIGGER fail_second_initial_page BEFORE INSERT ON e2ee_retired_manifest_pages
    WHEN NEW.crypto_epoch=0 AND NEW.page_index=1 BEGIN SELECT RAISE(ABORT,'SYNTHETIC_PAGE_WRITE_INTERRUPTED'); END");
storeReject(fn()=>genesisE2eeExecute($owner,$commit,$session),'SYNTHETIC_PAGE_WRITE_INTERRUPTED');
storeCheck(genesisE2eeScope($owner,$scopeId)['state']==='verified');
foreach(['e2ee_retired_manifest_pages','e2ee_retired_manifests'] as $table)
    storeCheck(genesisE2eeRow($db,"SELECT 1 FROM $table WHERE scope_id=? AND crypto_epoch=0",[$scopeId])===false);
storeCheck(genesisE2eeRow($db,'SELECT 1 FROM e2ee_receipts WHERE scope_id=? AND operation_id=?',[$scopeId,$commit['command']['operationId']])===false);
$db->exec('DROP TRIGGER fail_second_initial_page');
$receipt=genesisE2eeExecute($owner,$commit,$session);
storeCheck($receipt['state']==='active' && genesisE2eeExecute($owner,$commit,$session)===$receipt);
storeCheck(genesisE2eeExecute($owner,$file,$session)===$fileReceipt);
storeReject(fn()=>genesisE2eeRead($owner,storeCommand('sealed-heads',['cryptoEpoch'=>0]),$session),'E2EE_CATALOGUE_PAGES_REQUIRED');
$hash=hash_init('sha256');
hash_update($hash,"\x05".pack('N',10001));
$seen=0;
for($page=0;$seen<10001;$page++){
    $rows=genesisE2eeRead($owner,storeCommand('sealed-heads',['cryptoEpoch'=>0,'page'=>$page]),$session)['objects'];
    storeCheck(count($rows)===min(256,10001-$seen));
    foreach($rows as $head){hash_update($hash,genesisE2eeCanonical($head));++$seen;}
}
storeCheck(storeB64(hash_final($hash,true))===$manifest['manifestHash']);
$read=genesisE2eeRead($owner,storeCommand('get',['domain'=>'attachment','objectId'=>'initial-file']),$session);
storeCheck($read['envelopes']===[$sample]);
echo json_encode(['pass'=>true,'count'=>$seen,'pages'=>$page,'epoch'=>0,'partialCommitRolledBack'=>true,
    'lostResponseIdempotent'=>true,'originalEnvelopeByteIdentity'=>true,'assertions'=>$checks],JSON_THROW_ON_ERROR).PHP_EOL;
