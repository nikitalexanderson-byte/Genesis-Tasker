<?php
declare(strict_types=1);
if (getenv('GENESIS_IMPROVEMENTS_TEST') !== 'isolated') throw new RuntimeException('Isolated synthetic environment required.');
require __DIR__ . '/e2ee-store.php';

// The shared fixture supplies a real active directory with a retired epoch,
// a current writer and a durable receipt. Fill only its synthetic catalogue.
$attachment = storePut('old-attachment', 0, [], 'attachment');
$old = genesisE2eeExecute($owner, $attachment, $session);
$scope = genesisE2eeScope($owner, $scopeId);
$base = genesisE2eeManifest($db, $scope);
$sample = $attachment['command']['payload']['envelope'];
$insert = $db->prepare('INSERT INTO e2ee_objects VALUES(?,?,?,?,?,?,?)');
genesisBeginWriteTransaction($db);
for ($i = $base['objectCount']; $i < 9999; ++$i) {
    // Distinct signed historical objects, produced only for this catalogue.
    $packet = storePut(sprintf('history-%05d', $i), 0, [], 'attachment');
    $envelope = $packet['command']['payload']['envelope'];
    $insert->execute([$scopeId, $scope['generation'], 'attachment', $envelope['context']['objectId'], 1,
        genesisE2eeJson($envelope), storeB64(hash('sha256', genesisE2eeSignatureData($envelope), true))]);
}
$db->commit();

$near = genesisE2eeManifest($db, $scope);
storeCheck($near['objectCount'] === 9999);
$legacy = genesisE2eeObjectHeads($db, $scope);
storeCheck(storeB64(hash('sha256', genesisE2eeCanonical($legacy), true)) === $near['manifestHash']);
$last = storePut('live-0001', 0, [], 'attachment');
$lastResult = genesisE2eeExecute($owner, $last, $session);
storeCheck($lastResult['revision'] === 1 && genesisE2eeExecute($owner, $last, $session) === $lastResult);
$edge = genesisE2eeManifest($db, $scope);
storeCheck($edge['objectCount'] === 10000);

$pending = storePut('live-0002', 0, [], 'attachment');
$enabled = (genesisConfig()['e2ee_v1_paged_catalogue_scopes'] ?? []) === [$scopeId];
if (!$enabled) {
    storeReject(fn() => genesisE2eeExecute($owner, $pending, $session), 'E2EE_SCOPE_OBJECT_LIMIT');
    storeCheck(genesisE2eeManifest($db, $scope) === $edge);
    $active=genesisE2eeRead($owner,storeCommand('active-heads',['offset'=>9950,'manifestHash'=>$edge['manifestHash']]),$session);
    storeCheck($active['objectCount']===10000 && count($active['objects'])===50);
} else {
    $next = genesisE2eeExecute($owner, $pending, $session);
    storeCheck($next['revision'] === 1);
    $competing=storePut('live-0002',0,[],'attachment');
    storeReject(fn()=>genesisE2eeExecute($owner,$competing,$session),'E2EE_OBJECT_CONFLICT');
    storeCheck(genesisE2eeExecute($owner,$pending,$session)===$next);
    $active = genesisE2eeManifest($db, $scope);
    storeCheck($active['objectCount'] === 10001);
    storeReject(fn()=>genesisE2eeRead($owner,storeCommand('active-heads',['offset'=>9950,'manifestHash'=>$edge['manifestHash']]),$session),'E2EE_MANIFEST_MISMATCH');
    $page=genesisE2eeRead($owner,storeCommand('content-heads',['offset'=>10000,'manifestHash'=>$active['manifestHash']]),$session);
    storeCheck($page['objectCount']===10001 && count($page['objects'])===1);
}
$state=genesisE2eeManifest($db,$scope);
$rotate=storeCommand('rotate',['revokedDeviceIds'=>[],'cryptoEpoch'=>3,'securityEpoch'=>3,'keyId'=>'fresh-root-three',
    'capsules'=>[['deviceId'=>'device-a','capsule'=>storeCapsule($device)]],'recoveryCapsule'=>storeCapsule($authority),
    'retiredManifestHash'=>$state['manifestHash'],'retiredObjectCount'=>$state['objectCount']]);
storeCheck(genesisE2eeExecute($owner,$rotate,$session)['cryptoEpoch']===3);
if ($enabled) {
    $digest=hash_init('sha256');hash_update($digest,"\x05".pack('N',$state['objectCount']));
    $readCount=0;
    for($page=0;$readCount<$state['objectCount'];++$page){
        $slice=genesisE2eeRead($owner,storeCommand('sealed-heads',['cryptoEpoch'=>2,'page'=>$page]),$session);
        storeCheck(count($slice['objects'])===min(256,$state['objectCount']-$readCount));
        foreach($slice['objects'] as $head){hash_update($digest,genesisE2eeCanonical($head));++$readCount;}
    }
    storeCheck(storeB64(hash_final($digest,true))===$state['manifestHash']);
} else {
    $legacy=genesisE2eeRead($owner,storeCommand('sealed-heads',['cryptoEpoch'=>2]),$session);
    storeCheck(count($legacy['objects'])===10000 && storeB64(hash('sha256',genesisE2eeCanonical($legacy['objects']),true))===$state['manifestHash']);
}
$read=genesisE2eeRead($owner,storeCommand('get',['domain'=>'attachment','objectId'=>'old-attachment']),$session);
storeCheck($read['envelopes']===[$sample] && $old['payloadHash']===storeB64(hash('sha256',genesisE2eeSignatureData($read['envelopes'][0]),true)));
if ($enabled) {
    $limit=$db->prepare("UPDATE resource_quota_limits SET amount=? WHERE name='media_bytes_per_user'");
    $limit->execute([1]);
    $next=storePut('capacity-local-pending',0,[],'attachment');
    storeReject(fn()=>genesisE2eeExecute($owner,$next,$session),'E2EE_STORAGE_CAPACITY');
    $receipt=genesisE2eeRead($owner,storeCommand('receipt',['operationId'=>$next['command']['operationId'],'payloadHash'=>genesisE2eeCommandHash($next['command'])]),$session);
    storeCheck($receipt['receipt']===null && genesisE2eeManifest($db,$scope)===$state);
    $limit->execute([536870912]);
    // Re-open this isolated database twice after the rollout list is withdrawn.
    // An interrupted accepted write must resolve by its original signed receipt.
    $runtime=realpath((string)getenv('GENESIS_QA_TEST_DIR'));
    if (!$runtime || realpath(dirname(GENESIS_LOCAL_TEST_CONFIG))!==$runtime) throw new RuntimeException('E2EE_TEST_CONFIG_REQUIRED');
    $coldConfig=$runtime.'/tmp/catalogue-closed.php';
    file_put_contents($coldConfig,"<?php return array_replace(require dirname(__DIR__).'/config.php',['e2ee_v1_paged_catalogue_scopes'=>[]]);");
    $startWrite=static function(array $packet)use($owner,$session):array{
        $process=proc_open([PHP_BINARY,'-c',php_ini_loaded_file(),'-d','auto_prepend_file=',dirname(__DIR__,2).'/scripts/qa/e2ee-catalogue-cold.php'],
            [0=>['pipe','r'],1=>['pipe','w'],2=>['pipe','w']],$pipes);
        fwrite($pipes[0],genesisE2eeJson(['owner'=>$owner,'session'=>$session,'packet'=>$packet]));
        fclose($pipes[0]);
        return [$process,$pipes];
    };
    $finishWrite=static function(array $child):array{
        [$process,$pipes]=$child;
        $out=stream_get_contents($pipes[1]);fclose($pipes[1]);
        fclose($pipes[2]);
        if(proc_close($process)!==0)throw new RuntimeException('E2EE_COLD_CATALOGUE_WRITE_FAILED');
        return json_decode($out,true,32,JSON_THROW_ON_ERROR);
    };
    try {
        $result=$finishWrite($startWrite($next));
        storeCheck($result['revision']===1 && $finishWrite($startWrite($next))===$result);
        $contenders=[storePut('workspace-main',2,[]),storePut('workspace-main',2,[])];
        $children=array_map($startWrite,$contenders);
        $results=array_map($finishWrite,$children);
        $winner=isset($results[0]['revision'])?0:1;
        storeCheck($results[$winner]['revision']===3 && $results[1-$winner]===['conflict'=>true]);
        storeCheck($finishWrite($startWrite($contenders[$winner]))===$results[$winner]);
        $head=genesisE2eeRead($owner,storeCommand('get',['domain'=>'workspace','objectId'=>'workspace-main']),$session);
        storeCheck($head['envelopes']===[$contenders[$winner]['command']['payload']['envelope']]);
    } finally { unlink($coldConfig); }
}
$usage=genesisE2eeRow($db,'SELECT object_count,envelope_bytes FROM e2ee_catalogue_usage WHERE scope_id=? AND generation=?',[$scopeId,$scope['generation']]);
$actual=genesisE2eeRow($db,'SELECT COUNT(*) AS object_count,SUM(LENGTH(CAST(envelope AS BLOB))) AS envelope_bytes FROM e2ee_objects WHERE scope_id=? AND generation=?',[$scopeId,$scope['generation']]);
storeCheck($usage===$actual);
echo json_encode(['pass'=>true,'expansion'=>$enabled,'headCount'=>$usage['object_count'],'encryptedEnvelopeBytes'=>$usage['envelope_bytes'],
    'bytesRemaining'=>536870912-$usage['envelope_bytes'],'retiredCount'=>$state['objectCount'],'oldAttachmentIntegrity'=>true,
    'databaseLogicalBytes'=>(int)$db->query('PRAGMA page_size')->fetchColumn()*(int)$db->query('PRAGMA page_count')->fetchColumn(),
    'assertions'=>$checks],JSON_THROW_ON_ERROR).PHP_EOL;
