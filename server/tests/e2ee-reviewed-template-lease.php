<?php
declare(strict_types=1);
require __DIR__.'/e2ee-store.php';
require_once dirname(__DIR__).'/src/shared-projects.php';

$owner='reviewed-template-owner';
$space='reviewed-template-space';
$library='reviewed-template-library';
$foreign='reviewed-template-origin';
$foreignScope='project:'.$foreign;
$libraryScope='project:'.$library;
$template='reviewed-template';
$db->prepare("INSERT INTO users(id,google_sub,email,display_name,subscription_plan,subscription_valid_until,shared_projects_enabled,created_at,updated_at)
    VALUES(?,?,?,'Synthetic owner','business','2035-01-01T00:00:00Z',1,?,?)")->execute([$owner,$owner,$owner.'@example.invalid',$now,$now]);
$db->prepare('INSERT INTO shared_spaces(id,title,created_by,created_at,updated_at) VALUES(?,?,?,?,?)')
    ->execute([$space,'Synthetic space',$owner,$now,$now]);
$db->prepare("INSERT INTO shared_space_members(space_id,user_id,role,joined_at) VALUES(?,?,'owner',?)")->execute([$space,$owner,$now]);
foreach([$library,$foreign] as $project){
    $db->prepare('INSERT INTO shared_projects(id,space_id,title,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?)')
        ->execute([$project,$space,'Synthetic project',$owner,$now,$now]);
    $db->prepare("INSERT INTO shared_project_members(project_id,user_id,role,joined_at) VALUES(?,?,'owner',?)")
        ->execute([$project,$owner,$now]);
}
$db->prepare("INSERT INTO shared_templates(id,space_id,project_id,owner_id,title,kind,manifest_json,source_notices_json,project_count,task_count,created_at,updated_at)
    VALUES(?,?,?,?,?,'task','{}','[]',1,0,?,?)")->execute([$template,$space,$library,$owner,'Synthetic title',$now,$now]);
$db->prepare('INSERT INTO shared_template_sources(template_id,project_id) VALUES(?,?)')->execute([$template,$foreign]);
$db->prepare("INSERT INTO shared_audit_events(id,project_id,actor_id,action,object_id,created_at,details_json)
    VALUES(?,?,?,'template.updated',?,?,'{}')")->execute(['reviewed-template-audit',$library,$owner,$template,$now]);
$kit['ownerId']=$owner;
$kit['protectedKeys']['ownerId']=$owner;
foreach([$library,$foreign] as $project){
    $boot=['protocol'=>1,'ownerId'=>$owner,'scopeId'=>'project:'.$project,'deviceId'=>'device-a','action'=>'bootstrap',
        'expectedRevision'=>0,'checkpointHash'=>'genesis','securityEpoch'=>1,'operationId'=>$project.'-bootstrap',
        'payload'=>['kind'=>'project','resourceId'=>$project,'keyId'=>$project.'-key','generation'=>1,'recoveryKit'=>$kit,
            'recoveryCapsule'=>storeCapsule($authority),'deviceKeys'=>$public($device),'deviceCapsule'=>storeCapsule($device)]];
    $boot['payload']['selfProof']=storeSign(genesisE2eeCommandBytes($boot),$device['private']);
    genesisE2eeBootstrap($owner,['command'=>$boot,'signature'=>storeSign(genesisE2eeCommandBytes($boot),$authority['private'])]);
}
// Model an already migrated origin. The library uses the normal signed write and read entry points.
$db->prepare("UPDATE e2ee_scopes SET state='active' WHERE scope_id=?")->execute([$foreignScope]);
$scopeId=$libraryScope;
$libraryDirectory=genesisE2eeScope($owner,$scopeId);
$foreignDirectory=genesisE2eeScope($owner,$foreignScope);
$preview=genesisE2eeRead($owner,storeCommand('product-context',['protocol'=>6,'after'=>'']),$session)['templateMigrationPreview'];
$frame=static function(array $value):string {
    $bytes=genesisE2eeCanonical($value);
    return pack('N',strlen($bytes)).$bytes;
};
$reviewHash=storeB64(hash('sha256',$frame(['format'=>'genesis-template-migration-review-v1','scopeId'=>$scopeId,
    'checkpointHash'=>$libraryDirectory['checkpoint_hash'],'directoryRevision'=>(int)$libraryDirectory['directory_revision'],
    'deviceId'=>'device-a']).$frame($preview),true));
$readSource=fn()=>genesisE2eeRead($owner,storeCommand('product-context',['protocol'=>8,'reviewHash'=>$reviewHash]),$session)['reviewedSourceHash'];
$execute=fn(string $action,array $payload)=>genesisE2eeExecute($owner,storeCommand($action,$payload),$session);
$start=['migrationId'=>'reviewed-template-stage','sourceHash'=>$readSource(),'templateReviewHash'=>$reviewHash];

$db->prepare('UPDATE shared_templates SET title=? WHERE id=?')->execute(['Changed synthetic title',$template]);
storeReject(fn()=>$execute('migration-start',$start),'E2EE_SOURCE_CHANGED');
$start['sourceHash']=$readSource();
$oldStart=$start;
unset($oldStart['templateReviewHash']);
storeReject(fn()=>$execute('migration-start',$oldStart),'E2EE_TEMPLATE_SOURCE_REVIEW_REQUIRED');
storeCheck(genesisE2eeMigrationLease($db,$scopeId)===false);
$startPacket=storeCommand('migration-start',$start);
$lease=genesisE2eeExecute($owner,$startPacket,$session);
storeCheck(genesisE2eeExecute($owner,$startPacket,$session)===$lease);
storeCheck(genesisE2eeMigrationLease($db,$scopeId)['review_hash']===$reviewHash);
storeReject(fn()=>$db->prepare('INSERT INTO shared_template_sources(template_id,project_id) VALUES(?,?)')
    ->execute([$template,'unreviewed-template-origin']),'E2EE_LEGACY_WRITE_FORBIDDEN');

$readPayload=['migrationId'=>$lease['migrationId'],'fence'=>$lease['fence'],'sourceHash'=>$start['sourceHash'],
    'pathId'=>'project.content','table'=>'shared_templates','offset'=>0,'byteOffset'=>0];
$readOriginal=fn()=>genesisE2eeRead($owner,storeCommand('legacy-private-path',$readPayload),$session);
$original=$readOriginal();
storeCheck($original['table']==='shared_templates' && $original['sourceHash']===$start['sourceHash']);
$checkpoint=$db->prepare('UPDATE e2ee_scopes SET checkpoint_hash=? WHERE scope_id=?');
$checkpoint->execute([storeB64(random_bytes(32)),$foreignScope]);
$write=storePut('reviewed-template-shadow',0,$lease,'shared-project');
storeReject(fn()=>genesisE2eeExecute($owner,$write,$session),'E2EE_SOURCE_CHANGED');
storeReject(fn()=>$readOriginal(),'E2EE_SOURCE_CHANGED');
$checkpoint->execute([$foreignDirectory['checkpoint_hash'],$foreignScope]);
$receipt=genesisE2eeExecute($owner,$write,$session);

$db->prepare('INSERT INTO e2ee_devices SELECT scope_id,?,user_id,role,signing_key,receiving_key,root_capsule,revoked,enrolled_at
    FROM e2ee_devices WHERE scope_id=? AND device_id=?')->execute(['other-owner-device',$scopeId,'device-a']);
$shadow=['domain'=>'shared-project','objectId'=>'reviewed-template-shadow'];
storeReject(fn()=>genesisE2eeRead($owner,storeCommand('get',$shadow,'other-owner-device'),$session),'E2EE_MIGRATION_FENCED');
storeCheck(count(genesisE2eeRead($owner,storeCommand('get',$shadow),$session)['envelopes'])===1);
$originDevice=$db->prepare('UPDATE e2ee_devices SET revoked=? WHERE scope_id=? AND device_id=?');
$originDevice->execute([1,$foreignScope,'device-a']);
storeReject(fn()=>genesisE2eeRead($owner,storeCommand('get',$shadow),$session),'E2EE_SOURCE_CHANGED');
$originDevice->execute([0,$foreignScope,'device-a']);
$resume=$execute('migration-resume',['migrationId'=>$lease['migrationId'],'fence'=>$lease['fence'],'sourceHash'=>$start['sourceHash'],
    'pendingOperationId'=>$write['command']['operationId'],'pendingHash'=>genesisE2eeCommandHash($write['command'])]);
storeCheck($resume['fence']===$lease['fence']+1 && $resume['pendingReceipt']['result']===$receipt);
$finish=['migrationId'=>$lease['migrationId'],'fence'=>$resume['fence'],
    'verifiedCheckpoint'=>storeB64(random_bytes(32))]+genesisE2eeManifest($db,genesisE2eeScope($owner,$scopeId));
storeCheck($execute('migration-verify',$finish)['state']==='verified');
storeReject(fn()=>$execute('migration-commit',$finish+['generation'=>$lease['generation']]),'E2EE_TEMPLATE_REKEY_REQUIRED');
storeReject(fn()=>$execute('migration-commit',$finish+['generation'=>$lease['generation'],'reviewedSourceHash'=>$start['sourceHash']]),
    'E2EE_TEMPLATE_MIGRATION_PUBLICATIONS_MISMATCH');
storeCheck(genesisE2eeScope($owner,$scopeId)['state']==='verified');
storeCheck($execute('migration-cancel',['migrationId'=>$lease['migrationId'],'fence'=>$resume['fence']])['state']==='preparing');
storeReject(fn()=>genesisE2eeRead($owner,storeCommand('get',$shadow),$session),'E2EE_MIGRATION_FENCED');
$db->prepare('UPDATE shared_templates SET title=? WHERE id=?')->execute(['Synthetic title after cancellation',$template]);
echo "PASS reviewed template source, signed staging lease, stale directory and device refusal, resume, cutover fence, cancellation.\n";

// Keep the later independent membership fixture at its original generation.
$secondStart=array_replace($start,['migrationId'=>'reviewed-template-publications','sourceHash'=>$readSource()]);
genesisBeginWriteTransaction($db);
try {
    $transactionContext=storeB64(random_bytes(32));
    $apply=fn(array $packet)=>genesisE2eeExecuteLocked($owner,$packet,$session,$transactionContext);
    $staged=$apply(storeCommand('migration-start',$secondStart));
    $current=genesisE2eeScope($owner,$libraryScope);
    $reviewedLease=genesisE2eeMigrationLease($db,$libraryScope);
    $roster=genesisE2eeTemplateRosterFingerprint($template,$libraryScope,[['deviceId'=>'device-a','userId'=>$owner,
        'signingKey'=>$device['signingKey'],'receivingKey'=>$device['receivingKey']]]);
    $ids=[];
    foreach([null,'reviewed-template-audit'] as $eventId) {
        $id=genesisE2eeTemplateMigrationObjectId($current,$reviewedLease,$template,$eventId,$roster);
        $ids[]=$id;
        $apply(storePut($id,0,$staged,'shared-project'));
    }
    storeCheck(count(array_unique($ids))===2);
    $readback=['migrationId'=>$staged['migrationId'],'fence'=>$staged['fence'],'verifiedCheckpoint'=>storeB64(random_bytes(32))]
        +genesisE2eeManifest($db,$current);
    $apply(storeCommand('migration-verify',$readback));
    $commit=$readback+['generation'=>$staged['generation'],'reviewedSourceHash'=>$secondStart['sourceHash']];
    storeReject(fn()=>$apply(storeCommand('migration-commit',array_replace($commit,['reviewedSourceHash'=>$start['sourceHash']]))),
        'E2EE_SOURCE_CHANGED');
    $heads=genesisE2eeObjectHeads($db,$current);
    storeReject(fn()=>genesisE2eeVerifyTemplateMigrationPublications($db,$current,$reviewedLease,$secondStart['sourceHash'],
        [...$heads,['domain'=>'shared-project','objectId'=>'protected-template:unexpected','revision'=>1]]),
        'E2EE_TEMPLATE_MIGRATION_PUBLICATIONS_MISMATCH');
    $packet=storeCommand('migration-commit',$commit);
    $result=$apply($packet);
    storeCheck($result['state']==='active' && $apply($packet)===$result);
    storeCheck((int)$result['directoryRevision']===(int)$current['directory_revision']+1);
    storeCheck(genesisE2eeScope($owner,$scopeId)['state']==='active');
} finally {
    $db->rollBack();
}
echo "PASS reviewed cutover binds the exact template and audit publications and replays one receipt.\n";

// Model an active protected library to exercise membership after a future cutover.
require_once dirname(__DIR__).'/src/e2ee-membership.php';
require_once dirname(__DIR__).'/src/e2ee-membership-atomic-apply.php';
$recipient='reviewed-template-recipient';
$recipientDevice='recipient-template-device';
$db->prepare("INSERT INTO users(id,google_sub,email,display_name,subscription_plan,subscription_valid_until,shared_projects_enabled,created_at,updated_at)
    VALUES(?,?,?,'Synthetic recipient','business','2035-01-01T00:00:00Z',1,?,?)")
    ->execute([$recipient,$recipient,$recipient.'@example.invalid',$now,$now]);
$spaceGrant=['table'=>'shared_space_members','key'=>['space_id'=>$space,'user_id'=>$recipient],
    'expectedHash'=>'absent','after'=>['role'=>'member','can_organize_tasks'=>0,'all_projects'=>1,'permissions_json'=>null,
        'member_category_id'=>null,'project_access_restricted'=>0,'project_access_revision'=>1]];
$aclChange=static function(string $project, ?array $after) use($db,$recipient):array {
    $table='shared_project_members';
    $before=genesisE2eeRow($db,'SELECT * FROM shared_project_members WHERE project_id=? AND user_id=?',[$project,$recipient]);
    return ['table'=>$table,'key'=>['project_id'=>$project,'user_id'=>$recipient],
        'expectedHash'=>genesisE2eeAclBeforeHash($before,genesisE2eeAclSpec($table)),'after'=>$after];
};
genesisBeginWriteTransaction($db);
genesisE2eeApplyAclRows($db,genesisE2eeAclChanges($db,$owner,[
    $spaceGrant,$aclChange($library,['role'=>'viewer']),$aclChange($foreign,['role'=>'viewer'])])['rows']);
$db->commit();
$recipientKeys=storePair();
$addDevice=$db->prepare("INSERT INTO e2ee_devices VALUES(?,?,?,'reader',?,?,?,0,?)");
foreach([$libraryScope,$foreignScope] as $sharedScope){
    $addDevice->execute([$sharedScope,$recipientDevice,$recipient,$recipientKeys['signingKey'],
        $recipientKeys['receivingKey'],genesisE2eeJson(storeCapsule($recipientKeys)),$now]);
}
$db->prepare("UPDATE e2ee_scopes SET state='active' WHERE scope_id=?")->execute([$libraryScope]);
$db->prepare("INSERT INTO e2ee_product_entities(scope_id,generation,entity_id,kind,revision,domain,object_id,payload_hash,parent_id,author_id,metadata_json,updated_at)
    VALUES(?,1,?,'template',1,'shared-project',?,?,?,?,?,?)")
    ->execute([$libraryScope,'template:'.$template,$shadow['objectId'],$receipt['payloadHash'],'project:'.$library,$owner,'{"protocol":1}',$now]);
$scopeId=$libraryScope;
$stagedFiles=[];
foreach(['head','audit'] as $suffix){
    $objectId='protected-template:staged-'.$suffix;
    $file=genesisE2eeExecute($owner,storePut($objectId,0,[],'shared-project'),$session);
    storeReject(fn()=>genesisE2eeExecute($owner,storePut($objectId,1,[],'shared-project'),$session),'E2EE_PROTECTED_TEMPLATE_IMMUTABLE');
    storeCheck(genesisE2eeRow($db,"SELECT payload_hash FROM e2ee_objects WHERE scope_id=? AND domain='shared-project' AND object_id=?",
        [$libraryScope,$objectId])['payload_hash']===$file['payloadHash']);
    $stagedFiles[$suffix]=['scopeId'=>$libraryScope,'objectId'=>$objectId,'revision'=>1,'payloadHash'=>$file['payloadHash']];
}
$chunkId=genesisUuid().':000000';
$chunk=genesisE2eeExecute($owner,storePut($chunkId,0,[],'attachment'),$session);
storeReject(fn()=>genesisE2eeExecute($owner,storePut($chunkId,1,[],'attachment'),$session),'E2EE_ATTACHMENT_CHUNK_IMMUTABLE');
storeCheck(genesisE2eeRow($db,"SELECT payload_hash FROM e2ee_objects WHERE scope_id=? AND domain='attachment' AND object_id=?",
    [$libraryScope,$chunkId])['payload_hash']===$chunk['payloadHash']);
$versionId='product-version:'.genesisUuid();
$stagedVersion=genesisE2eeExecute($owner,storePut($versionId,0,[],'shared-project'),$session);
genesisBeginWriteTransaction($db);
try {
    $currentLibrary=genesisE2eeScope($owner,$libraryScope);
    $templateHead=genesisE2eeProductRow($db,$currentLibrary,'template:'.$template);
    $update=['action'=>'update','entityId'=>'template:'.$template,'kind'=>'template','expectedRevision'=>1,
        'domain'=>'shared-project','objectId'=>'product-version:'.genesisUuid(),'payloadHash'=>storeB64(random_bytes(32)),
        'parentId'=>'project:'.$library,'metadata'=>['protocol'=>1],'proposalId'=>null];
    $product=['intentId'=>'ordinary-template-update','operations'=>[$update]];
    $scopeId=$libraryScope;
    storeReject(fn()=>genesisE2eeProductCommit($db,$owner,$currentLibrary,$product,storeCommand('product-commit',$product)),
        'E2EE_TEMPLATE_WRITE_REVIEW_REQUIRED');
    storeCheck(genesisE2eeProductRow($db,$currentLibrary,'template:'.$template)===$templateHead);
    genesisE2eeApplyAclRows($db,genesisE2eeAclChanges($db,$owner,[$aclChange($foreign,['role'=>'commenter'])])['rows']);
    $remove=genesisE2eeAclChanges($db,$owner,[$aclChange($foreign,null)])['rows'];
    $rosters=genesisE2eeTemplateMembershipRosters($db,$remove);
    $fingerprint=static fn(array $keys):string=>storeB64(hash('sha256',genesisE2eeCanonical([
        'format'=>'genesis-protected-template-roster-v1','templateId'=>$template,'scopeId'=>$libraryScope,
        'devices'=>[
            ['deviceId'=>'device-a','userId'=>$owner]+$public($device),
            ['deviceId'=>$recipientDevice,'userId'=>$recipient]+$public($keys),
        ],
    ]),true));
    storeCheck($rosters===[$template=>$fingerprint($recipientKeys)]);
    storeCheck($rosters[$template]!==$fingerprint(storePair()));
    storeCheck(genesisE2eeTemplateRostersForResources($db,[$library],[])===$rosters);
    storeCheck(genesisE2eeTemplateRostersForResources($db,[],[$space])===$rosters);
    storeCheck(genesisE2eeTemplateRostersForResources($db,[$foreign,$library],[$space])===$rosters);
    storeCheck(genesisE2eeTemplateRostersForResources($db,['unrelated-project'],['unrelated-space'])===[]);
    $currentScopes=[$foreignScope=>genesisE2eeScope($owner,$foreignScope),$libraryScope=>genesisE2eeScope($owner,$libraryScope)];
    $plan=genesisMembershipAtomicPreviewTemplates($db,$owner,$remove,0);
    $plans=$plan['templatePlans'];
    storeCheck($plan['next']===null && count($plans)===1);
    storeCheck($plans[0]['templateId']===$template && $plans[0]['libraryScopeId']===$libraryScope &&
        $plans[0]['revision']===1 && $plans[0]['payloadHash']===$receipt['payloadHash']);
    storeCheck($plans[0]['auditEventIds']===['reviewed-template-audit']);
    storeCheck($plans[0]['priorRosterHash']===$rosters[$template] &&
        $plans[0]['nextRosterHash']===genesisE2eeTemplateRosterFingerprint($template,$libraryScope,[['deviceId'=>'device-a','userId'=>$owner]+$public($device)]));
    storeCheck(array_column($plans[0]['directories'],'scopeId')===[$libraryScope,$foreignScope]);
    foreach($plans[0]['directories'] as $directory){
        $state=$currentScopes[$directory['scopeId']];
        storeCheck($directory['ownerId']===$state['owner_id'] && $directory['checkpointHash']===$state['checkpoint_hash'] &&
            $directory['directoryRevision']===(int)$state['directory_revision']);
    }
    $changesHash=genesisMembershipAtomicDigest(['format'=>'genesis-membership-template-roster-changes-v1','changes'=>[
        ['templateId'=>$template,'priorRosterHash'=>$plans[0]['priorRosterHash'],'nextRosterHash'=>$plans[0]['nextRosterHash']],
    ]]);
    storeCheck($plan['rosterChangesHash']===$changesHash);
    $libraryPreview=genesisMembershipAtomicPreviewLibrary($db,$owner,$remove,$template,$changesHash);
    storeCheck($libraryPreview['scopePlan']['scopeId']===$libraryScope&&$libraryPreview['rosterChangesHash']===$changesHash);
    storeCheck($libraryPreview['scopePlan']['manifest']===genesisE2eeManifest($db,$currentLibrary));
    storeReject(fn()=>genesisMembershipAtomicPreviewLibrary($db,$owner,$remove,'unrelated-template',$changesHash),'E2EE_MEMBERSHIP_STALE');
    storeReject(fn()=>genesisMembershipAtomicPreviewLibrary($db,$owner,$remove,$template,storeB64(random_bytes(32))),'E2EE_MEMBERSHIP_STALE');
    $intent=genesisMembershipAtomicPlan(['format'=>'genesis-membership-atomic-plan-v2','actorId'=>$owner,
        'intentId'=>'reviewed-template-consent-test','spaceId'=>$space,'reviewFingerprint'=>storeB64(random_bytes(32)),
        'scopeIds'=>[$foreignScope],
        'pages'=>[genesisMembershipAtomicPageRef(0,['kind'=>'operation','items'=>[
            ['kind'=>'project-grants','spaceId'=>$space,'userId'=>$recipient,'allProjects'=>false],
        ]])],
    ]);
    $binding=['intentId'=>$intent['intentId'],'planHash'=>genesisMembershipAtomicDigest($intent),
        'rosterChangesHash'=>$changesHash,'reviewFingerprint'=>storeB64(random_bytes(32))];
    $consents=[];
    foreach($plans[0]['directories'] as $directory){
        $scopeId=$directory['scopeId'];
        $consents[]=storeCommand('membership-template-owner-consent',$binding);
    }
    genesisMembershipAtomicCheckStagedTemplateConsents($db,$owner,$intent,$remove,$consents);
    storeReject(fn()=>genesisMembershipAtomicCheckStagedTemplateConsents($db,$owner,$intent,$remove,[$consents[0]]),
        'E2EE_TEMPLATE_OWNER_CONSENT_INCOMPLETE');
    storeReject(fn()=>genesisMembershipAtomicCheckStagedTemplateConsents($db,$owner,$intent,$remove,[$consents[0],$consents[0]]),
        'E2EE_TEMPLATE_OWNER_CONSENT_INCOMPLETE');
    storeReject(fn()=>genesisMembershipAtomicCheckStagedTemplateConsents($db,$owner,
        array_replace($intent,['intentId'=>'another-template-review']),$remove,$consents),'E2EE_MEMBERSHIP_STALE');
    $vector=json_decode(file_get_contents(dirname(__DIR__,2).'/tests/fixtures/e2ee/template-owner-review-v1.json'),true,64,JSON_THROW_ON_ERROR);
    $vectorItems=[['proof'=>$vector['proofs'][0],'upload'=>$vector['uploads'][0],'operation'=>null]];
    storeCheck(genesisMembershipAtomicTemplateReviewFingerprint($vector['review'],[[$vector['review']['templatePlans'][0],null,true]],$vectorItems)===$vector['expected']);
    $grouped=json_decode(file_get_contents(dirname(__DIR__,2).'/tests/fixtures/e2ee/template-owner-review-v2.json'),true,64,JSON_THROW_ON_ERROR);
    $groupedItems=array_map(static fn(array $proof,array $upload)=>['proof'=>$proof,'upload'=>$upload,'operation'=>null],
        $grouped['proofs'],$grouped['uploads']);
    $groupedPlans=array_map(static fn(array $plan)=>[$plan,null,true],$grouped['review']['templatePlans']);
    storeCheck(genesisMembershipAtomicTemplateReviewFingerprint($grouped['review'],$groupedPlans,$groupedItems,true)===$grouped['expected']);
    $scopeId=$libraryScope;
    $makeReplacement=static function(?string $event)use($template,$plans,$stagedFiles,$stagedVersion,$versionId,$library):array{
        $suffix=$event===null?'head':'audit';
        $upload=$stagedFiles[$suffix];
        $proof=['format'=>'genesis-protected-template-rekey-proof-v1','templateId'=>$template,'eventId'=>$event,
            'previous'=>['objectId'=>'protected-template:previous-'.$suffix,'revision'=>1,'size'=>128,'sha256'=>storeB64(random_bytes(32))],
            'successor'=>['objectId'=>$upload['objectId'],'revision'=>2,'size'=>128,'sha256'=>storeB64(random_bytes(32))],
            'rosterHash'=>$plans[0]['nextRosterHash']];
        $proof['fingerprint']=genesisMembershipAtomicDigest($proof);
        $operation=null;
        if($event===null){
            $operation=['action'=>'update','entityId'=>'template:'.$template,'kind'=>'template','expectedRevision'=>1,
                'domain'=>'shared-project','objectId'=>$versionId,'payloadHash'=>$stagedVersion['payloadHash'],'parentId'=>'project:'.$library,
                'metadata'=>['protocol'=>1],'proposalId'=>null];
        }
        return ['proof'=>$proof,'upload'=>$upload,'operation'=>$operation];
    };
    $files=[$makeReplacement(null),$makeReplacement('reviewed-template-audit')];
    $page=genesisMembershipAtomicPage(['kind'=>'template-replacements','items'=>$files]);
    $signReview=static function(array $items)use($binding,$plans,$currentLibrary):array{
        global $scopeId;
        $binding['reviewFingerprint']=genesisMembershipAtomicTemplateReviewFingerprint($binding,[[$plans[0],$currentLibrary,false]],$items);
        $signed=[];
        foreach($plans[0]['directories'] as $directory){
            $scopeId=$directory['scopeId'];$signed[]=storeCommand('membership-template-owner-consent',$binding);
        }
        return $signed;
    };
    $signedReview=$signReview($files);
    storeReject(fn()=>genesisMembershipAtomicVerifyTemplateReplacements($db,$owner,$intent,$remove,$signedReview,$page['items']),
        'E2EE_TEMPLATE_REKEY_REQUIRED');
    $scopeId=$libraryScope;
    $bindingForPublication=$signedReview[0]['command']['payload'];
    $publicationPayload=['intentId'=>$bindingForPublication['intentId'],'planHash'=>$bindingForPublication['planHash'],
        'reviewFingerprint'=>$bindingForPublication['reviewFingerprint'],'operation'=>$files[0]['operation'],
        'replacementHash'=>genesisMembershipAtomicDigest(['proof'=>$files[0]['proof'],'upload'=>$files[0]['upload']])];
    $published=$files;
    $published[0]['publication']=storeCommand('membership-template-publication',$publicationPayload);
    $auditPublication=array_replace($publicationPayload,['operation'=>null,
        'replacementHash'=>genesisMembershipAtomicDigest(['proof'=>$files[1]['proof'],'upload'=>$files[1]['upload']])]);
    $published[1]['publication']=storeCommand('membership-template-publication',$auditPublication);
    $reviewed=genesisMembershipAtomicVerifyTemplateReplacements($db,$owner,$intent,$remove,$signedReview,$published);
    storeCheck(array_keys($reviewed['libraries'])===[$libraryScope]);
    $changeHash=genesisMembershipAtomicChangeHash($intent,$reviewed['fingerprint']);
    $libraryPacket=storeCommand('rotate-membership',['membershipHash'=>$changeHash]);
    $rotations=[$foreignScope=>[0,0],$libraryScope=>[0,1]];
    $baseScopes=[$foreignScope=>$currentScopes[$foreignScope]];
    $loadLibraryPacket=static function(int $page,int $item)use($libraryPacket):array{
        storeCheck($page===0&&$item===1);
        return $libraryPacket;
    };
    genesisMembershipAtomicVerifyTemplateRotations($db,$baseScopes,$reviewed['libraries'],$rotations,$changeHash,$loadLibraryPacket);
    storeReject(fn()=>genesisMembershipAtomicVerifyTemplateRotations($db,$baseScopes,$reviewed['libraries'],
        array_diff_key($rotations,[$libraryScope=>true]),$changeHash,$loadLibraryPacket),'E2EE_MEMBERSHIP_ROTATION_INCOMPLETE');
    storeReject(fn()=>genesisMembershipAtomicVerifyTemplateRotations($db,$baseScopes,$reviewed['libraries'],
        $rotations+['project:unrelated'=>[0,2]],$changeHash,$loadLibraryPacket),'E2EE_MEMBERSHIP_ROTATION_INCOMPLETE');
    storeReject(fn()=>genesisMembershipAtomicVerifyTemplateRotations($db,$baseScopes,$reviewed['libraries'],$rotations,
        genesisMembershipAtomicChangeHash($intent),$loadLibraryPacket),'E2EE_CONTEXT_MISMATCH');
    $missingAuditSignature=$published;unset($missingAuditSignature[1]['publication']);
    storeReject(fn()=>genesisMembershipAtomicVerifyTemplateReplacements($db,$owner,$intent,$remove,$signedReview,$missingAuditSignature),
        'E2EE_TEMPLATE_REKEY_REQUIRED');
    storeReject(fn()=>genesisE2eeExecuteLocked($owner,$published[0]['publication'],$session,genesisMembershipAtomicChangeHash($intent)),
        'E2EE_MEMBERSHIP_BATCH_REQUIRED');
    $badPublication=$published;
    $badPublication[0]['publication']=storeCommand('membership-template-publication',array_replace($publicationPayload,['intentId'=>'another-intent']));
    storeReject(fn()=>genesisMembershipAtomicVerifyTemplateReplacements($db,$owner,$intent,$remove,$signedReview,$badPublication),
        'E2EE_MEMBERSHIP_REVIEW_MISMATCH');
    $badPublication[0]['publication']=storeCommand('membership-template-publication',$publicationPayload,'device-a',['expectedRevision'=>99]);
    storeReject(fn()=>genesisMembershipAtomicVerifyTemplateReplacements($db,$owner,$intent,$remove,$signedReview,$badPublication),
        'E2EE_MEMBERSHIP_STALE');
    $badPublication[0]['publication']=storeCommand('membership-template-publication',$publicationPayload,$recipientDevice);
    storeReject(fn()=>genesisMembershipAtomicVerifyTemplateReplacements($db,$owner,$intent,$remove,$signedReview,$badPublication),
        'E2EE_OWNER_REQUIRED');
    $badAudit=$published;$badAudit[1]['publication']=$published[0]['publication'];
    storeReject(fn()=>genesisMembershipAtomicVerifyTemplateReplacements($db,$owner,$intent,$remove,$signedReview,$badAudit),
        'E2EE_MEMBERSHIP_ATOMIC_INVALID');
    $otherParent=$files;$otherParent[0]['operation']['parentId']=null;
    $signedOtherParent=$signReview($otherParent);
    storeReject(fn()=>genesisMembershipAtomicVerifyTemplateReplacements($db,$owner,$intent,$remove,$signedOtherParent,$otherParent),
        'E2EE_MEMBERSHIP_REVIEW_MISMATCH');
    storeReject(fn()=>genesisMembershipAtomicVerifyTemplateReplacements($db,$owner,$intent,$remove,$signedReview,[$files[0]]),
        'E2EE_MEMBERSHIP_REVIEW_MISMATCH');
    $wrongHash=$files;$wrongHash[1]['upload']['payloadHash']=storeB64(random_bytes(32));
    storeReject(fn()=>genesisMembershipAtomicVerifyTemplateReplacements($db,$owner,$intent,$remove,$signedReview,$wrongHash),
        'E2EE_MEMBERSHIP_REVIEW_MISMATCH');
    $signedWrongHash=$signReview($wrongHash);
    storeReject(fn()=>genesisMembershipAtomicVerifyTemplateReplacements($db,$owner,$intent,$remove,$signedWrongHash,$wrongHash),
        'E2EE_OBJECT_REFERENCE_MISMATCH');
    storeCheck(genesisE2eeProductRow($db,$currentLibrary,'template:'.$template)===$templateHead);
    storeCheck(genesisMembershipAtomicPreviewTemplates($db,$owner,$remove,1,$changesHash)
        ===['rosterChangesHash'=>$changesHash,'templatePlans'=>[],'next'=>null]);
    storeReject(fn()=>genesisMembershipAtomicPreviewTemplates($db,$owner,$remove,1,storeB64(random_bytes(32))),'E2EE_MEMBERSHIP_STALE');
    storeReject(fn()=>genesisMembershipAtomicPreviewTemplates($db,$owner,$remove,2),'E2EE_MEMBERSHIP_ATOMIC_INVALID');
    $scopePreview=genesisE2eeApplyAclRows($db,$remove,static fn()=>genesisMembershipAtomicPreviewScopePage(
        $db,[$foreignScope],$currentScopes,0));
    $previewRoles=array_column($scopePreview['scopePlans'][0]['roles'],'role','deviceId');
    storeCheck(array_key_exists($recipientDevice,$previewRoles) && $previewRoles[$recipientDevice]===null);
    storeCheck(genesisE2eeTemplateMembershipRosters($db,$remove)===$rosters);
    storeReject(fn()=>genesisE2eeApplyAclRows($db,$remove),'E2EE_TEMPLATE_REKEY_REQUIRED');
    storeCheck(genesisE2eeTemplateMembershipRosters($db,$remove)===$rosters);
    storeCheck(genesisE2eeRow($db,'SELECT role FROM shared_project_members WHERE project_id=? AND user_id=?',
        [$foreign,$recipient])['role']==='commenter');
    $scopeId=$libraryScope;
    $auditRead=['templateId'=>$template,'eventId'=>'reviewed-template-audit','after'=>1];
    storeCheck(genesisE2eeReadLocked($owner,storeCommand('template-audit-publications',$auditRead),$session)['replacements']===[]);
    genesisMembershipAtomicPublishTemplateReplacements($db,$reviewed['libraries'],$published);
    $live=genesisE2eeProductRow($db,$currentLibrary,'template:'.$template);
    storeCheck((int)$live['revision']===2&&$live['payload_hash']===$stagedVersion['payloadHash']);
    $publishedRead=genesisE2eeReadLocked($owner,storeCommand('template-audit-publications',$auditRead),$session);
    storeCheck($publishedRead['replacements']===[$published[1]]&&$publishedRead['next']===null);
    storeReject(fn()=>genesisE2eeAppendTemplateAuditPublication($db,$currentLibrary,$published[1]),'E2EE_MEMBERSHIP_STALE');
    storeReject(fn()=>genesisE2eeReadLocked($owner,storeCommand('template-audit-publications',
        array_replace($auditRead,['eventId'=>'unrelated-event'])),$session),'E2EE_PRODUCT_ENTITY_MISSING');
    genesisE2eeApplyAclRows($db,$remove,static function()use($db,$recipient,$currentLibrary,$auditRead):array{
        storeReject(fn()=>genesisE2eeReadTemplateAuditPublications($db,$recipient,$currentLibrary,$auditRead),'TEMPLATE_SOURCE_SCOPE_UNAVAILABLE');
        return [];
    });
    storeReject(fn()=>genesisE2eeApplyAclRows($db,$remove,reviewedTemplateChanges:[]),'E2EE_MEMBERSHIP_STALE');
    storeCheck(genesisE2eeTemplateMembershipRosters($db,$remove)===$rosters);
    genesisE2eeApplyAclRows($db,$remove,reviewedTemplateChanges:$reviewed['changes']);
    foreach($currentScopes as $scopeId=>$sharedDirectory){
        $verifiedScope=genesisMembershipAtomicPreviewScopePage($db,[$scopeId],[$scopeId=>$sharedDirectory],0)['scopePlans'][0];
        $capsules=[];$revoked=[];$roleChanges=[];
        foreach($verifiedScope['roles'] as $entry){
            $id=$entry['deviceId'];
            if($entry['role']===null){$revoked[]=$id;continue;}
            $capsules[]=['deviceId'=>$id,'capsule'=>storeCapsule($id==='device-a'?$device:$recipientKeys)];
            $roleChanges[]=['deviceId'=>$id,'role'=>$entry['role']];
        }
        $packet=storeCommand('rotate-membership',['membershipHash'=>$changeHash,'revokedDeviceIds'=>$revoked,'cryptoEpoch'=>2,
            'securityEpoch'=>2,'keyId'=>$scopeId.':synthetic-next','capsules'=>$capsules,'roleChanges'=>$roleChanges,
            'recoveryCapsule'=>storeCapsule($authority),'retiredManifestHash'=>$verifiedScope['manifest']['manifestHash'],
            'retiredObjectCount'=>$verifiedScope['manifest']['objectCount']]);
        $result=genesisE2eeExecuteLocked($owner,$packet,$session,$changeHash);
        storeCheck($result['cryptoEpoch']===2);
    }
    storeCheck(genesisE2eeTemplateMembershipRosters($db,$remove)===[$template=>$reviewed['changes'][$template]['after']]);
} finally {
    $db->rollBack();
}
storeCheck((int)$db->query('SELECT COUNT(*) FROM e2ee_template_audit_publications')->fetchColumn()===0);
storeCheck(genesisE2eeProductRow($db,$currentLibrary,'template:'.$template)===$templateHead);
storeCheck(genesisE2eeRow($db,'SELECT role FROM shared_project_members WHERE project_id=? AND user_id=?',
    [$foreign,$recipient])['role']==='viewer');
$scopeId=$foreignScope;
$beforeRotate=genesisE2eeScope($owner,$scopeId);
$retired=genesisE2eeManifest($db,$beforeRotate);
$rotate=storeCommand('rotate',['revokedDeviceIds'=>[$recipientDevice],'cryptoEpoch'=>2,'securityEpoch'=>2,'keyId'=>'synthetic-next-origin-root',
    'capsules'=>[['deviceId'=>'device-a','capsule'=>storeCapsule($device)]],'recoveryCapsule'=>storeCapsule($authority),
    'retiredManifestHash'=>$retired['manifestHash'],'retiredObjectCount'=>$retired['objectCount']]);
storeReject(fn()=>genesisE2eeExecute($owner,$rotate,$session),'E2EE_TEMPLATE_REKEY_REQUIRED');
storeCheck(genesisE2eeScope($owner,$scopeId)['checkpoint_hash']===$beforeRotate['checkpoint_hash']);
storeCheck((int)genesisE2eeRow($db,'SELECT revoked FROM e2ee_devices WHERE scope_id=? AND device_id=?',
    [$foreignScope,$recipientDevice])['revoked']===0);
$sameRecipients=$rotate['command']['payload'];
$sameRecipients['revokedDeviceIds']=[];
$sameRecipients['capsules'][]=['deviceId'=>$recipientDevice,'capsule'=>storeCapsule($recipientKeys)];
$rotated=$execute('rotate',$sameRecipients);
storeCheck($rotated['cryptoEpoch']===2 && $rotated['signInRequired']===false);
echo "PASS template recipient changes in an origin require rekey even when the library ACL is unchanged.\n";
