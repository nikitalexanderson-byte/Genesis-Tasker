<?php
declare(strict_types=1);

// Extend the real membership fixture with a second owner and a library in a
// different space. The encrypted bodies are opaque test data.
$sourceScope='project:'.$project;
$recipientId='template-recipient-device';
$recipientKeys=storePair();
genesisBeginWriteTransaction($db);
try {
    $rows=[];
    $users=[$recipient,...array_column($externalLibraries,0)];
    foreach($users as $user){
        $rows[]=['table'=>'shared_space_members','key'=>['space_id'=>$space,'user_id'=>$user],'expectedHash'=>'absent',
            'after'=>['role'=>'guest','can_organize_tasks'=>0,'all_projects'=>0,'permissions_json'=>null,
                'member_category_id'=>null,'project_access_restricted'=>0,'project_access_revision'=>1]];
        $rows[]=['table'=>'shared_project_members','key'=>['project_id'=>$project,'user_id'=>$user],
            'expectedHash'=>'absent','after'=>['role'=>'viewer']];
    }
    genesisE2eeApplyAclRows($db,genesisE2eeAclChanges($db,$owner,$rows)['rows']);
    $db->commit();
}catch(Throwable $error){$db->rollBack();throw $error;}

$enroll=static function(string $actor,string $id,array $keys)use($session,$public):void{
    global $scopeId,$owner;
    $challenge=genesisE2eeCreateChallenge($actor,$scopeId,$session,['deviceId'=>$id,'keys'=>$public($keys)]);
    $proof=storeSign("GENESIS-E2EE-ENROLLMENT\0v1\0".genesisE2eeCanonical($challenge),$keys['private']);
    $history=[];
    foreach(genesisE2eeEpochKeys(genesisDb(),$scopeId) as $epoch=>$key){
        if($epoch<(int)genesisE2eeScope($owner,$scopeId)['crypto_epoch'])
            $history[]=['cryptoEpoch'=>$epoch,'keyId'=>$key,'capsule'=>storeCapsule($keys)];
    }
    genesisE2eeExecute($actor,storeCommand('enroll',['challenge'=>$challenge,'capsule'=>storeCapsule($keys),
        'historyCapsules'=>$history,'selfProof'=>$proof]),$session);
};
$scopeId=$sourceScope;
$enroll($recipient,$recipientId,$recipientKeys);
$libraries=[];
foreach($externalLibraries as [$libraryOwner,,$libraryProject,,$templateId,$eventId]){
    $libraryScope='project:'.$libraryProject;
    $libraryAuthority=storePair();
    $libraryDevice=storePair();
    $libraryKit=['protocol'=>1,'ownerId'=>$libraryOwner,'authority'=>$public($libraryAuthority),
        'protectedKeys'=>array_replace($kit['protectedKeys'],['ownerId'=>$libraryOwner])];
    $bootstrap=['protocol'=>1,'ownerId'=>$libraryOwner,'scopeId'=>$libraryScope,'deviceId'=>'device-a','action'=>'bootstrap',
        'expectedRevision'=>0,'checkpointHash'=>'genesis','securityEpoch'=>1,'operationId'=>'atomic-library-bootstrap-'.$libraryScope,
        'payload'=>['kind'=>'project','resourceId'=>$libraryProject,'keyId'=>'atomic-library-root','generation'=>1,
            'recoveryKit'=>$libraryKit,'recoveryCapsule'=>storeCapsule($libraryAuthority),
            'deviceKeys'=>$public($libraryDevice),'deviceCapsule'=>storeCapsule($libraryDevice)]];
    $bootstrap['payload']['selfProof']=storeSign(genesisE2eeCommandBytes($bootstrap),$libraryDevice['private']);
    genesisE2eeBootstrap($libraryOwner,['command'=>$bootstrap,'signature'=>storeSign(genesisE2eeCommandBytes($bootstrap),$libraryAuthority['private'])]);
    $asLibraryOwner=static function(callable $action)use($libraryOwner,$libraryScope,$libraryDevice){
        global $owner,$scopeId,$device;
        $prior=[$owner,$scopeId,$device];
        [$owner,$scopeId,$device]=[$libraryOwner,$libraryScope,$libraryDevice];
        try{return $action();}
        finally{[$owner,$scopeId,$device]=$prior;}
    };
    $asLibraryOwner(function()use($enroll,$owner,$recipient,$recipientId,$recipientKeys,$candidate){
        $enroll($owner,'device-history',$candidate);
        $enroll($recipient,$recipientId,$recipientKeys);
    });

    // The library's initial migration is outside this membership case.
    $db->prepare("UPDATE e2ee_scopes SET state='active' WHERE scope_id=?")->execute([$libraryScope]);
    $put=static fn(string $id)=>$asLibraryOwner(fn()=>genesisE2eeExecute($libraryOwner,storePut($id,0,[],'shared-project'),$session));
    $priorId='product-version:'.genesisUuid();
    $priorProduct=$put($priorId);
    $db->prepare("INSERT INTO e2ee_product_entities(scope_id,generation,entity_id,kind,revision,domain,object_id,payload_hash,parent_id,author_id,metadata_json,updated_at)
        VALUES(?,1,?,'template',1,'shared-project',?,?,?,?,?,?)")->execute([$libraryScope,'template:'.$templateId,$priorId,
            $priorProduct['payloadHash'],$libraryScope,$libraryOwner,genesisE2eeJson(['protocol'=>1]),$now]);
    $nextId='product-version:'.genesisUuid();
    $nextProduct=$put($nextId);
    $fixtureFiles=[];
    foreach(['head','history'] as $label){
        $before='protected-template:atomic-before-'.$label;
        $after='protected-template:atomic-after-'.$label;
        $put($before);
        $upload=$put($after);
        $fixtureFiles[$label]=['proof'=>[
            'format'=>'genesis-protected-template-rekey-proof-v1','templateId'=>$templateId,'eventId'=>$label==='history'?$eventId:null,
            'previous'=>['objectId'=>$before,'revision'=>1,'size'=>128,'sha256'=>storeB64(random_bytes(32))],
            'successor'=>['objectId'=>$after,'revision'=>2,'size'=>128,'sha256'=>storeB64(random_bytes(32))],
        ],'upload'=>['scopeId'=>$libraryScope,'objectId'=>$after,'revision'=>1,'payloadHash'=>$upload['payloadHash']],
            'operation'=>$label==='history'?null:['action'=>'update','entityId'=>'template:'.$templateId,'kind'=>'template','expectedRevision'=>1,
                'domain'=>'shared-project','objectId'=>$nextId,'payloadHash'=>$nextProduct['payloadHash'],'parentId'=>$libraryScope,
                'metadata'=>['protocol'=>1],'proposalId'=>null]];
    }

    $libraries[$libraryScope]=compact('libraryOwner','templateId','eventId','libraryAuthority','libraryDevice',
        'asLibraryOwner','nextProduct','fixtureFiles');
}

$operation=['kind'=>'project-remove','projectId'=>$project,'userId'=>$recipient];
$scopeId=$sourceScope;
$historyObject='product-version:'.genesisUuid();
$historyBody=genesisE2eeExecute($owner,storePut($historyObject,0,[],'shared-project'),$session);
$historyWrite=['action'=>'create','entityId'=>'history:'.genesisUuid(),'kind'=>'history','expectedRevision'=>0,
    'domain'=>'shared-project','objectId'=>$historyObject,'payloadHash'=>$historyBody['payloadHash'],
    'parentId'=>$sourceScope,'metadata'=>['protocol'=>1],'proposalId'=>null];
$product=['intentId'=>'atomic-template-membership-history','operations'=>[$historyWrite]];
$value=atomicPlan('atomic-template-publication',$operation,[['scopeId'=>$sourceScope]+$product]);
storeReject(fn()=>atomicStage($value),'E2EE_TEMPLATE_REKEY_REQUIRED');
$profile=atomicPreview($value,['templateReview'=>true]);
storeCheck(count($profile['templatePlans'])===count($libraries)&&$profile['next']===null);
$proofs=[];$plans=[];
foreach($profile['templatePlans'] as $plan){
    $libraryScope=$plan['libraryScopeId'];
    ['templateId'=>$templateId,'eventId'=>$eventId,'fixtureFiles'=>$fixtureFiles]=$libraries[$libraryScope];
    storeCheck($plan['templateId']===$templateId && $plan['auditEventIds']===[$eventId]);
    storeCheck(!in_array($libraryScope,$value['plan']['scopeIds'],true));
    foreach($fixtureFiles as $item){
        $item['proof']['rosterHash']=$plan['nextRosterHash'];
        $item['proof']['fingerprint']=genesisMembershipAtomicDigest($item['proof']);
        $proofs[]=$item;
    }
    $plans[]=[$plan,null,false];
}
$binding=['intentId'=>$value['plan']['intentId'],'planHash'=>$value['planHash'],'rosterChangesHash'=>$profile['rosterChangesHash']];
$binding['reviewFingerprint']=genesisMembershipAtomicTemplateReviewFingerprint($binding,$plans,$proofs,count($libraries)>1);
$scopeId=$sourceScope;
$consents=[storeCommand('membership-template-owner-consent',$binding)];
foreach($libraries as $library)$consents[]=$library['asLibraryOwner'](fn()=>storeCommand('membership-template-owner-consent',$binding));
foreach($proofs as &$item){
    $payload=['intentId'=>$binding['intentId'],'planHash'=>$binding['planHash'],'reviewFingerprint'=>$binding['reviewFingerprint'],
        'replacementHash'=>genesisMembershipAtomicDigest(['proof'=>$item['proof'],'upload'=>$item['upload']]),'operation'=>$item['operation']];
    $item['publication']=$libraries[$item['upload']['scopeId']]['asLibraryOwner'](fn()=>storeCommand('membership-template-publication',$payload));
}
unset($item);
$value['changeHash']=genesisMembershipAtomicChangeHash($value['plan'],$binding['reviewFingerprint']);
$sourcePlans=atomicPreview($value,['templateReview'=>'scope-plans'])['scopePlans'];
$libraryPlans=[];
foreach($profile['templatePlans'] as $plan){
    $libraryScope=$plan['libraryScopeId'];
    ['templateId'=>$templateId,'libraryOwner'=>$libraryOwner]=$libraries[$libraryScope];
    $libraryPlans[$libraryScope]=atomicPreview($value,['templateReview'=>'library-scope','templateId'=>$templateId,
        'rosterChangesHash'=>$profile['rosterChangesHash']])['scopePlan'];
    $libraryOwnerPayload=[
        'intentId'=>$binding['intentId'],'planHash'=>$binding['planHash'],'after'=>0,'templateReview'=>'library-scope',
        'templateId'=>$templateId,'rosterChangesHash'=>$binding['rosterChangesHash'],
        'libraryOwner'=>['ownerId'=>$libraryOwner,'scopeId'=>$libraryScope],
        'templateHash'=>genesisMembershipAtomicDigest($plan),
    ];
    $libraryOwnerRequest=$libraryOwnerPayload+['authorization'=>atomicAuth('membership-atomic-preview',$libraryOwnerPayload)];
    $beforeLibraryReview=atomicSnapshot();
    $libraryOwnerView=genesisMembershipAtomicPreview($libraryOwner,$libraryOwnerRequest);
    storeCheck($libraryOwnerView['scopePlan']===$libraryPlans[$libraryScope] && $libraryOwnerView['template']===$plan);
    storeCheck($libraryOwnerView['recipientDeviceIds']===['device-history']);
    storeCheck(genesisMembershipAtomicPreview($libraryOwner,$libraryOwnerRequest)===$libraryOwnerView);
    storeReject(fn()=>genesisMembershipAtomicPreview($recipient,$libraryOwnerRequest),'E2EE_OWNER_REQUIRED');
    $wrongRoster=array_replace($libraryOwnerRequest,['rosterChangesHash'=>storeB64(random_bytes(32))]);
    storeReject(fn()=>genesisMembershipAtomicPreview($libraryOwner,$wrongRoster),'E2EE_CONTEXT_MISMATCH');
    $differentScope=array_replace($libraryOwnerPayload,['libraryOwner'=>['ownerId'=>$libraryOwner,'scopeId'=>$sourceScope]]);
    storeReject(fn()=>genesisMembershipAtomicPreview($libraryOwner,$differentScope+['authorization'=>atomicAuth('membership-atomic-preview',$differentScope)]),'E2EE_OWNER_REQUIRED');
    $staleTemplate=array_replace($libraryOwnerPayload,['templateHash'=>storeB64(random_bytes(32))]);
    storeReject(fn()=>genesisMembershipAtomicPreview($libraryOwner,$staleTemplate+['authorization'=>atomicAuth('membership-atomic-preview',$staleTemplate)]),'E2EE_MEMBERSHIP_STALE');
    storeCheck(atomicSnapshot()===$beforeLibraryReview);
    $libraries[$libraryScope]['request']=$libraryOwnerRequest;
}
$packets=['kind'=>'rotation-packets','items'=>[]];
foreach([...$sourcePlans,...array_values($libraryPlans)] as $row){
    $scopeId=$row['scopeId'];
    $library=$libraries[$scopeId]??null;
    $capsules=[];$revoked=[];$roles=[];
    foreach($row['roles'] as $entry){
        $id=$entry['deviceId'];
        if($entry['role']===null){$revoked[]=$id;continue;}
        $keys=match($id){
            'device-history'=>$candidate,'device-member'=>$memberDevice,$recipientId=>$recipientKeys,
            'device-a'=>$library['libraryDevice']??$device,
            default=>throw new RuntimeException('Unexpected fixture recipient: '.$id),
        };
        $roles[]=['deviceId'=>$id,'role'=>$entry['role']];
        $capsules[]=['deviceId'=>$id,'capsule'=>storeCapsule($keys)];
    }
    $payload=['membershipHash'=>$value['changeHash'],'revokedDeviceIds'=>$revoked,'cryptoEpoch'=>$row['cryptoEpoch']+1,
        'securityEpoch'=>$row['securityEpoch']+1,'keyId'=>$scopeId.':publication-rotation','capsules'=>$capsules,'roleChanges'=>$roles,
        'recoveryCapsule'=>storeCapsule($library['libraryAuthority']??$authority),
        'retiredManifestHash'=>$row['manifest']['manifestHash'],'retiredObjectCount'=>$row['manifest']['objectCount']];
    $packets['items'][]=$library?$library['asLibraryOwner'](fn()=>storeCommand('rotate-membership',$payload)):storeCommand('rotate-membership',$payload);
}
$scopeId=$sourceScope;
$historyPacket=storeCommand('product-commit-bound',$product+['membershipHash'=>$value['changeHash']]);
$commit=atomicSeal($value,$packets,[['kind'=>'product-packets','items'=>[$historyPacket]],
    ['kind'=>'template-consents','items'=>$consents],['kind'=>'template-replacements','items'=>$proofs]]);
$beforePublication=atomicSnapshot();
// Simulate a storage failure at the final write, after publication and rotation.
$db->exec("CREATE TEMP TRIGGER atomic_test_receipt_failure BEFORE UPDATE OF state ON e2ee_membership_atomic_plans
    WHEN NEW.state='committed' BEGIN SELECT RAISE(ABORT,'SYNTHETIC_ATOMIC_RECEIPT_WRITE_FAILURE'); END");
try {
    try{
        genesisMembershipAtomicCommit($owner,$commit,$session);
        throw new RuntimeException('Fixture commit unexpectedly succeeded');
    }catch(Throwable $error){
        if(!str_contains($error->getMessage(),'SYNTHETIC_ATOMIC_RECEIPT_WRITE_FAILURE'))throw $error;
        storeCheck(true);
    }
    storeCheck(atomicSnapshot()===$beforePublication);
}finally{
    $db->exec('DROP TRIGGER temp.atomic_test_receipt_failure');
}
$receipt=genesisMembershipAtomicCommit($owner,$commit,$session);
storeCheck($receipt['changeHash']===$value['changeHash']);
$afterPublication=atomicSnapshot();
foreach($libraries as $library)storeReject(fn()=>genesisMembershipAtomicPreview($library['libraryOwner'],$library['request']),
    'E2EE_MEMBERSHIP_OUTCOME_REVIEW_REQUIRED');
storeCheck(atomicSnapshot()===$afterPublication);
$receiptPayload=array_diff_key($commit,['authorization'=>true]);
$receiptRead=$receiptPayload+['authorization'=>atomicAuth('membership-atomic-receipt',$receiptPayload)];
storeCheck(genesisMembershipAtomicReceipt($owner,$receiptRead)===$receipt);
storeCheck(genesisMembershipAtomicCommit($owner,$commit,$session)===$receipt && atomicSnapshot()===$afterPublication);
storeCheck(genesisE2eeProductRow($db,genesisE2eeScope($owner,$sourceScope),$historyWrite['entityId'])['payload_hash']===$historyBody['payloadHash']);
storeCheck(array_column($receipt['pages'],'kind')===['products','scopes']);
storeCheck(count($db->query('SELECT revision FROM e2ee_template_audit_publications')->fetchAll())===count($libraries));
foreach($libraries as $libraryScope=>$library){
    ['libraryOwner'=>$libraryOwner,'templateId'=>$templateId,'eventId'=>$eventId,'asLibraryOwner'=>$asLibraryOwner,
        'nextProduct'=>$nextProduct]=$library;
    storeCheck(genesisE2eeProductRow($db,genesisE2eeScope($libraryOwner,$libraryScope),'template:'.$templateId)['payload_hash']===$nextProduct['payloadHash']);
    $historyProofs=array_values(array_filter($proofs,static fn(array $item)=>$item['proof']['eventId']===$eventId));
    storeCheck(count($historyProofs)===1);
    $historyRead=['templateId'=>$templateId,'eventId'=>$eventId,'after'=>1];
    $ownerRead=$asLibraryOwner(fn()=>storeCommand('template-audit-publications',$historyRead));
    storeCheck(genesisE2eeRead($libraryOwner,$ownerRead,$session)['replacements']===$historyProofs);
    foreach([[$owner,'device-history',$candidate],[$recipient,$recipientId,$recipientKeys]] as [$reader,$id,$keys]){
        $read=$asLibraryOwner(fn()=>storeCommand('template-audit-publications',$historyRead,$id));
        $read['signature']=storeSign(genesisE2eeCommandBytes($read['command']),$keys['private']);
        if($reader===$recipient)storeReject(fn()=>genesisE2eeRead($reader,$read,$session),'TEMPLATE_SOURCE_SCOPE_UNAVAILABLE');
        else storeCheck(genesisE2eeRead($reader,$read,$session)['replacements']===$historyProofs);
    }
}
echo 'PASS protected publication across '.(count($libraries)+1)." owners via stage, seal, commit, receipt, and ordinary audit read.\n";
