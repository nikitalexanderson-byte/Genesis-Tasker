<?php
declare(strict_types=1);
require __DIR__.'/e2ee-store.php';
require_once dirname(__DIR__).'/src/shared-projects.php';

// Reuse only synthetic signing helpers; all content/ACL rows are isolated by backend-run.
$owner='synthetic-group-owner';$scopeId='project:synthetic-group';$project='synthetic-group';$space='synthetic-space';
foreach([$owner,'synthetic-reader','synthetic-commenter','synthetic-writer'] as $id)
    $db->prepare("INSERT INTO users(id,google_sub,email,display_name,subscription_plan,subscription_valid_until,shared_projects_enabled,created_at,updated_at) VALUES(?,?,?,?,'business','2035-01-01T00:00:00Z',1,?,?)")
        ->execute([$id,$id,$id.'@example.invalid','Synthetic',$now,$now]);
$db->prepare('INSERT INTO shared_spaces(id,title,created_by,created_at,updated_at) VALUES(?,?,?,?,?)')->execute([$space,'Synthetic group',$owner,$now,$now]);
$db->prepare('INSERT INTO shared_projects(id,space_id,title,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?)')->execute([$project,$space,'Synthetic project',$owner,$now,$now]);
foreach([$owner=>'owner','synthetic-reader'=>'viewer','synthetic-commenter'=>'commenter','synthetic-writer'=>'member'] as $id=>$role) {
    $db->prepare('INSERT INTO shared_space_members(space_id,user_id,role,joined_at) VALUES(?,?,?,?)')->execute([$space,$id,$id===$owner?'owner':'member',$now]);
    $db->prepare('INSERT INTO shared_project_members(project_id,user_id,role,joined_at) VALUES(?,?,?,?)')->execute([$project,$id,$role,$now]);
}
$db->prepare('INSERT INTO shared_task_series(id,project_id,owner_id,rule_json,template_json,cursor_date,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)')
    ->execute(['series-e2ee',$project,$owner,'{"limit":10}','{}','2026-11-18',$now,$now]);
$db->prepare('INSERT INTO shared_automation_rules(id,project_id,owner_id,title,definition_json,checked_at,created_at,updated_at,enabled) VALUES(?,?,?,?,?,?,?,?,1)')
    ->execute(['rule-e2ee',$project,$owner,'Synthetic rule','{}',$now,$now,$now]);
$kit['ownerId']=$owner;$kit['protectedKeys']['ownerId']=$owner;
$c=['protocol'=>1,'ownerId'=>$owner,'scopeId'=>$scopeId,'deviceId'=>'device-a','action'=>'bootstrap','expectedRevision'=>0,'checkpointHash'=>'genesis','securityEpoch'=>1,
    'operationId'=>'group-bootstrap','payload'=>['kind'=>'project','resourceId'=>$project,'keyId'=>'fresh-group-root','generation'=>1,'recoveryKit'=>$kit,
    'recoveryCapsule'=>storeCapsule($authority),'deviceKeys'=>$public($device),'deviceCapsule'=>storeCapsule($device)]];
$c['payload']['selfProof']=storeSign(genesisE2eeCommandBytes($c),$device['private']);
genesisE2eeBootstrap($owner,['command'=>$c,'signature'=>storeSign(genesisE2eeCommandBytes($c),$authority['private'])]);
// Even an authorized shared owner cannot export a personal legacy workspace
// through group ACLs or conservative multi-project deny predicates.
storeReject(fn()=>genesisE2eeRead($owner,storeCommand('legacy-workspace',['migrationId'=>'group-read','fence'=>1,'sourceHash'=>storeB64(random_bytes(32))]),$session),'E2EE_SCOPE_FORBIDDEN');
storeReject(fn()=>genesisE2eeRead($owner,storeCommand('legacy-aurora',['migrationId'=>'group-read','fence'=>1,'sourceHash'=>storeB64(random_bytes(32))]),$session),'E2EE_SCOPE_FORBIDDEN');
storeReject(fn()=>genesisE2eeRead($owner,storeCommand('legacy-stoicheion',['migrationId'=>'group-read','fence'=>1,'sourceHash'=>storeB64(random_bytes(32))]),$session),'E2EE_SCOPE_FORBIDDEN');
storeReject(fn()=>genesisE2eeRead($owner,storeCommand('legacy-advice',['migrationId'=>'group-read','fence'=>1,'sourceHash'=>storeB64(random_bytes(32))]),$session),'E2EE_SCOPE_FORBIDDEN');
storeReject(fn()=>genesisE2eeRead($owner,storeCommand('legacy-tasks',['migrationId'=>'group-read','fence'=>1,'sourceHash'=>storeB64(random_bytes(32))]),$session),'E2EE_SCOPE_FORBIDDEN');
storeReject(fn()=>genesisE2eeRead($owner,storeCommand('legacy-archives',['migrationId'=>'group-read','fence'=>1,'sourceHash'=>storeB64(random_bytes(32)),'table'=>'stages','offset'=>0]),$session),'E2EE_SCOPE_FORBIDDEN');
$scope=genesisE2eeScope($owner,$scopeId);
$template='migration-template';
$foreignProject='synthetic-template-source';
$db->prepare('INSERT INTO shared_projects(id,space_id,title,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?)')
    ->execute([$foreignProject,$space,'Synthetic template source',$owner,$now,$now]);
$db->prepare('INSERT INTO shared_templates(id,space_id,project_id,owner_id,title,kind,manifest_json,source_notices_json,project_count,task_count,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
    ->execute([$template,$space,$project,$owner,'Synthetic template','task','{}','[]',1,0,$now,$now]);
$addTemplateSource=$db->prepare('INSERT INTO shared_template_sources(template_id,project_id) VALUES(?,?)');
$addTemplateSource->execute([$template,$project]);
$source=genesisE2eeSourceHash($db,$scope);
$addTemplateSource->execute([$template,$foreignProject]);
$db->prepare('UPDATE shared_templates SET deleted_at=? WHERE id=?')->execute([$now,$template]);
$templatePreview=fn(string $after='')=>genesisE2eeRead($owner,storeCommand('product-context',['protocol'=>5,'after'=>$after]),$session);
storeReject(fn()=>$templatePreview(),'TEMPLATE_SOURCE_SCOPE_UNAVAILABLE');
$db->prepare('INSERT INTO shared_project_members(project_id,user_id,role,joined_at) VALUES(?,?,?,?)')
    ->execute([$foreignProject,$owner,'owner',$now]);
$preview=$templatePreview();
storeCheck($preview['templateMigrationPreview']===['projectId'=>$project,'spaceId'=>$space,
    'templates'=>[['projectId'=>$project,'spaceId'=>$space,'templateId'=>$template,'sourceProjectIds'=>[$project,$foreignProject]]],
    'nextAfter'=>null] && $preview['checkpointHash']===$scope['checkpoint_hash']);
storeCheck($templatePreview($template)['templateMigrationPreview']['templates']===[]);
$review=fn(string $after='')=>genesisE2eeRead($owner,storeCommand('product-context',['protocol'=>6,'after'=>$after]),$session);
storeReject(fn()=>$review(),'E2EE_TEMPLATE_KEY_UNAVAILABLE');
$foreignScope='project:'.$foreignProject;
$foreignBootstrap=$c;
$foreignBootstrap['scopeId']=$foreignScope;
$foreignBootstrap['operationId']='template-source-bootstrap';
$foreignBootstrap['payload']['resourceId']=$foreignProject;
$foreignBootstrap['payload']['keyId']='fresh-template-source-root';
unset($foreignBootstrap['payload']['selfProof']);
$foreignBootstrap['payload']['selfProof']=storeSign(genesisE2eeCommandBytes($foreignBootstrap),$device['private']);
genesisE2eeBootstrap($owner,['command'=>$foreignBootstrap,'signature'=>storeSign(genesisE2eeCommandBytes($foreignBootstrap),$authority['private'])]);
storeReject(fn()=>$review(),'E2EE_TEMPLATE_KEY_UNAVAILABLE');
$reviewLocked=fn(string $after='')=>genesisE2eeReadLocked($owner,storeCommand('product-context',['protocol'=>6,'after'=>$after]),$session);
genesisBeginWriteTransaction($db);
try {
    $db->prepare("UPDATE e2ee_scopes SET state='active' WHERE scope_id=?")->execute([$foreignScope]);
    $foreignDirectory=genesisE2eeScope($owner,$foreignScope);
    $boundPage=$preview['templateMigrationPreview']+['sourceCheckpoints'=>[
        ['projectId'=>$foreignProject,'scopeId'=>$foreignScope,'directoryRevision'=>(int)$foreignDirectory['directory_revision'],
            'checkpointHash'=>$foreignDirectory['checkpoint_hash']]
    ]];
    storeCheck($reviewLocked()['templateMigrationPreview']===$boundPage);
    $header=genesisE2eeCanonical(['format'=>'genesis-template-migration-review-v1','scopeId'=>$scopeId,
        'checkpointHash'=>$scope['checkpoint_hash'],'directoryRevision'=>(int)$scope['directory_revision'],'deviceId'=>'device-a']);
    $pageBytes=genesisE2eeCanonical($boundPage);
    $reviewHash=storeB64(hash('sha256',pack('N',strlen($header)).$header.pack('N',strlen($pageBytes)).$pageBytes,true));
    $validateReview=fn()=>genesisE2eeReadLocked($owner,storeCommand('product-context',['protocol'=>7,'reviewHash'=>$reviewHash]),$session);
    $readReviewedSource=fn()=>genesisE2eeReadLocked($owner,storeCommand('product-context',['protocol'=>8,'reviewHash'=>$reviewHash]),$session);
    storeCheck($validateReview()['templateMigrationReviewHash']===$reviewHash);
    $reviewedSource=$readReviewedSource()['reviewedSourceHash'];
    genesisE2eeDecode($reviewedSource,32);
    storeCheck($readReviewedSource()['reviewedSourceHash']===$reviewedSource);
    $db->prepare('UPDATE shared_templates SET title=? WHERE id=?')->execute(['Changed synthetic title',$template]);
    storeCheck($validateReview()['templateMigrationReviewHash']===$reviewHash);
    storeCheck($readReviewedSource()['reviewedSourceHash']!==$reviewedSource);
    $setCheckpoint=$db->prepare('UPDATE e2ee_scopes SET checkpoint_hash=? WHERE scope_id=?');
    $setCheckpoint->execute([storeB64(random_bytes(32)),$foreignScope]);
    storeReject(fn()=>$validateReview(),'E2EE_SOURCE_CHANGED');
    storeReject(fn()=>$readReviewedSource(),'E2EE_SOURCE_CHANGED');
    $setCheckpoint->execute([$foreignDirectory['checkpoint_hash'],$foreignScope]);
    storeCheck($validateReview()['templateMigrationReviewHash']===$reviewHash);
    storeCheck($reviewLocked($template)['templateMigrationPreview']['sourceCheckpoints']===[]);
    $foreignDevice=genesisE2eeRow($db,'SELECT receiving_key FROM e2ee_devices WHERE scope_id=?',[$foreignScope]);
    $receivingKey=$db->prepare('UPDATE e2ee_devices SET receiving_key=? WHERE scope_id=?');
    $receivingKey->execute([$public($authority)['receivingKey'],$foreignScope]);
    storeReject(fn()=>$reviewLocked(),'E2EE_TEMPLATE_KEY_UNAVAILABLE');
    $receivingKey->execute([$foreignDevice['receiving_key'],$foreignScope]);
    $db->prepare('UPDATE e2ee_devices SET revoked=1 WHERE scope_id=?')->execute([$foreignScope]);
    storeReject(fn()=>$reviewLocked(),'E2EE_TEMPLATE_KEY_UNAVAILABLE');
} finally {
    $db->rollBack();
}
genesisBeginWriteTransaction($db);
try {
    $appendTemplate=$db->prepare('INSERT INTO shared_templates(id,space_id,project_id,owner_id,title,kind,manifest_json,source_notices_json,project_count,task_count,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)');
    for($index=0;$index<50;$index++) {
        $id=sprintf('zz-template-%03d',$index);
        $appendTemplate->execute([$id,$space,$project,$owner,'Synthetic template page','task','{}','[]',1,0,$now,$now]);
        $addTemplateSource->execute([$id,$foreignProject]);
    }
    $db->prepare("UPDATE e2ee_scopes SET state='active' WHERE scope_id=?")->execute([$foreignScope]);
    $first=$reviewLocked()['templateMigrationPreview'];
    $last=$reviewLocked($first['nextAfter'])['templateMigrationPreview'];
    storeCheck(count($first['templates'])===50 && $first['nextAfter']==='zz-template-048');
    storeCheck(count($last['templates'])===1 && $last['nextAfter']===null);
    $frame=static function(array $page):string {
        $data=genesisE2eeCanonical($page);
        return pack('N',strlen($data)).$data;
    };
    $prefix=pack('N',strlen($header)).$header.$frame($first);
    $matchReview=fn(string $hash)=>genesisE2eeReadLocked($owner,storeCommand('product-context',[
        'protocol'=>7,'reviewHash'=>$hash]),$session);
    storeReject(fn()=>$matchReview(storeB64(hash('sha256',$prefix,true))),'E2EE_SOURCE_CHANGED');
    $fullHash=storeB64(hash('sha256',$prefix.$frame($last),true));
    storeCheck($matchReview($fullHash)['templateMigrationReviewHash']===$fullHash);
    storeCheck(genesisE2eeRow($db,'SELECT 1 FROM e2ee_migrations WHERE scope_id=?',[$scopeId])===false);
} finally {
    $db->rollBack();
}
storeReject(fn()=>genesisE2eeSourceHash($db,$scope),'E2EE_TEMPLATE_SOURCE_REVIEW_REQUIRED');
storeReject(fn()=>genesisE2eeExecute($owner,storeCommand('migration-start',[
    'migrationId'=>'blocked-template-migration','sourceHash'=>$source]),$session),'E2EE_TEMPLATE_SOURCE_REVIEW_REQUIRED');
storeCheck(genesisE2eeScope($owner,$scopeId)['state']===$scope['state']);
storeCheck(genesisE2eeRow($db,'SELECT 1 FROM e2ee_migrations WHERE scope_id=?',[$scopeId])===false);
storeCheck(genesisE2eeRow($db,'SELECT deleted_at FROM shared_templates WHERE id=?',[$template])['deleted_at']===$now);
storeCheck(genesisE2eeRow($db,'SELECT 1 FROM shared_template_sources WHERE template_id=? AND project_id=?',[$template,$foreignProject])!==false);
$db->prepare('INSERT INTO e2ee_migrations(scope_id,migration_id,device_id,source_hash,target_generation,fence,lease_until) VALUES(?,?,?,?,?,?,?)')
    ->execute([$scopeId,'earlier-template-migration','device-a',$source,$scope['generation'],1,time()+60]);
$db->prepare("UPDATE e2ee_scopes SET state='uploading' WHERE scope_id=?")->execute([$scopeId]);
storeReject(fn()=>genesisE2eeExecute($owner,storePut('template-migration-shadow',0,[
    'migrationId'=>'earlier-template-migration','fence'=>1],'shared-project'),$session),'E2EE_TEMPLATE_SOURCE_REVIEW_REQUIRED');
storeReject(fn()=>genesisE2eeRead($owner,storeCommand('get',[
    'domain'=>'shared-project','objectId'=>'template-migration-shadow']),$session),'E2EE_TEMPLATE_SOURCE_REVIEW_REQUIRED');
storeReject(fn()=>genesisE2eeRead($owner,storeCommand('read',[
    'domain'=>'shared-project','after'=>'','limit'=>1]),$session),'E2EE_TEMPLATE_SOURCE_REVIEW_REQUIRED');
storeCheck(genesisE2eeRow($db,'SELECT 1 FROM e2ee_objects WHERE scope_id=?',[$scopeId])===false);
genesisE2eeExecute($owner,storeCommand('migration-cancel',['migrationId'=>'earlier-template-migration','fence'=>1]),$session);
storeCheck(genesisE2eeScope($owner,$scopeId)['state']==='preparing');
$db->prepare('DELETE FROM e2ee_migrations WHERE scope_id=?')->execute([$scopeId]);
$db->prepare('DELETE FROM shared_template_sources WHERE template_id=? AND project_id=?')->execute([$template,$foreignProject]);
$db->prepare('UPDATE shared_templates SET deleted_at=NULL WHERE id=?')->execute([$template]);
$db->prepare('INSERT INTO shared_templates(id,space_id,project_id,owner_id,title,kind,manifest_json,source_notices_json,project_count,task_count,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
    ->execute(['foreign-template',$space,$foreignProject,$owner,'Synthetic external template','task','{}','[]',1,0,$now,$now]);
$audit=$db->prepare('INSERT INTO shared_audit_events(id,project_id,actor_id,action,object_id,created_at,details_json) VALUES(?,?,?,?,?,?,?)');
$audit->execute(['system-template-audit',$project,$owner,'template.applied','system:event',$now,'{}']);
$source=genesisE2eeSourceHash($db,$scope);
$audit->execute(['foreign-template-audit',$project,$owner,'template.applied','foreign-template',$now,'{}']);
storeReject(fn()=>genesisE2eeExecute($owner,storeCommand('migration-start',[
    'migrationId'=>'foreign-template-audit-attempt','sourceHash'=>$source]),$session),'E2EE_TEMPLATE_SOURCE_REVIEW_REQUIRED');
storeCheck(genesisE2eeRow($db,'SELECT 1 FROM e2ee_migrations WHERE scope_id=?',[$scopeId])===false);
$db->prepare('DELETE FROM shared_audit_events WHERE id=?')->execute(['foreign-template-audit']);
$source=genesisE2eeSourceHash($db,$scope);
$db->prepare('UPDATE shared_task_series SET checked_at=? WHERE id=?')->execute(['before-lease','series-e2ee']);
storeCheck(genesisE2eeSourceHash($db,$scope)!==$source);$source=genesisE2eeSourceHash($db,$scope);
$start=storeCommand('migration-start',['migrationId'=>'group-attempt-one','sourceHash'=>$source]);$lease=genesisE2eeExecute($owner,$start,$session);
foreach(['UPDATE shared_task_series SET checked_at=\'bypass\' WHERE id=\'series-e2ee\'',
    'UPDATE shared_automation_rules SET checked_at=\'bypass\' WHERE id=\'rule-e2ee\''] as $sql)
    storeReject(fn()=>$db->exec($sql),'E2EE_LEGACY_WRITE_FORBIDDEN');
storeReject(fn()=>$db->prepare("UPDATE shared_project_members SET role='member' WHERE project_id=? AND user_id=?")->execute([$project,'synthetic-reader']),'E2EE_ACL_ROTATION_REQUIRED');
// Real expiry permits legacy changes, but resuming cannot silently accept the new source.
$db->prepare('UPDATE e2ee_migrations SET lease_until=0 WHERE scope_id=?')->execute([$scopeId]);
$db->prepare('UPDATE shared_automation_rules SET checked_at=? WHERE id=?')->execute(['after-expiry','rule-e2ee']);
storeReject(fn()=>genesisE2eeExecute($owner,storeCommand('migration-resume',['migrationId'=>'group-attempt-one','fence'=>1,'sourceHash'=>$source,'pendingOperationId'=>null,'pendingHash'=>null]),$session),'E2EE_SOURCE_CHANGED');
genesisE2eeExecute($owner,storeCommand('migration-cancel',['migrationId'=>'group-attempt-one','fence'=>1]),$session);
$source=genesisE2eeSourceHash($db,$scope);
$lease=genesisE2eeExecute($owner,storeCommand('migration-start',['migrationId'=>'group-attempt-two','sourceHash'=>$source]),$session);
storeCheck($lease['fence']===2 && $lease['generation']===2);
$pending=storePut('group-document',0,$lease,'shared-project');
$db->prepare('UPDATE e2ee_migrations SET lease_until=0 WHERE scope_id=?')->execute([$scopeId]);
$resume=storeCommand('migration-resume',['migrationId'=>'group-attempt-two','fence'=>2,'sourceHash'=>$source,
    'pendingOperationId'=>$pending['command']['operationId'],'pendingHash'=>genesisE2eeCommandHash($pending['command'])]);
$renewed=genesisE2eeExecute($owner,$resume,$session);storeCheck($renewed['fence']===3 && $renewed['pendingReceipt']===null);
storeCheck(genesisE2eeExecute($owner,$resume,$session)===$renewed);
storeReject(fn()=>genesisE2eeExecute($owner,$pending,$session),'E2EE_MIGRATION_FENCED');
$lease['fence']=3;$pending=storePut('group-document',0,$lease,'shared-project');$saved=genesisE2eeExecute($owner,$pending,$session);
$receipt=genesisE2eeRead($owner,storeCommand('receipt',['operationId'=>$pending['command']['operationId'],'payloadHash'=>genesisE2eeCommandHash($pending['command'])]),$session);
storeCheck($receipt['receipt']['result']===$saved);
$manifest=genesisE2eeManifest($db,genesisE2eeScope($owner,$scopeId));$checkpoint=storeB64(random_bytes(32));
genesisE2eeExecute($owner,storeCommand('migration-verify',['migrationId'=>'group-attempt-two','fence'=>3]+$manifest+['verifiedCheckpoint'=>$checkpoint]),$session);
genesisE2eeExecute($owner,storeCommand('migration-commit',['migrationId'=>'group-attempt-two','fence'=>3,'manifestHash'=>$manifest['manifestHash'],'verifiedCheckpoint'=>$checkpoint,'generation'=>2,'objectCount'=>$manifest['objectCount']]),$session);
storeCheck(genesisE2eeRow($db,'SELECT 1 FROM shared_template_sources WHERE template_id=? AND project_id=?',[$template,$project])!==false);
$contextRead=genesisE2eeRead($owner,storeCommand('product-context',['protocol'=>1]),$session);storeCheck(isset($contextRead['context']));
storeReject(fn()=>$templatePreview(),'E2EE_SCOPE_FORBIDDEN');
$sources=genesisE2eeRead($owner,storeCommand('product-context',['protocol'=>3,'templateId'=>$template]),$session);
storeCheck($sources['templateSources']===['projectId'=>$project,'spaceId'=>$space,'templateId'=>$template,'sourceProjectIds'=>[$project]]);
storeReject(fn()=>genesisE2eeRead($owner,storeCommand('product-context',['protocol'=>3,'templateId'=>'different-template']),$session),'E2EE_PRODUCT_ENTITY_MISSING');
$sourcesBatch=genesisE2eeRead($owner,storeCommand('product-context',['protocol'=>4,'templateIds'=>[$template]]),$session);
storeCheck($sourcesBatch['templateSources']===[$sources['templateSources']] &&
    $sourcesBatch['checkpointHash']===$sources['checkpointHash'] && $sourcesBatch['directoryRevision']===$sources['directoryRevision']);
storeReject(fn()=>genesisE2eeRead($owner,storeCommand('product-context',['protocol'=>4,'templateIds'=>[$template,'different-template']]),$session),'E2EE_PRODUCT_ENTITY_MISSING');
storeReject(fn()=>genesisE2eeRead($owner,storeCommand('product-context',['protocol'=>4,'templateIds'=>[$template,$template]]),$session),'E2EE_PRODUCT_METADATA_INVALID');
$initialBootstrap=genesisE2eeRead($owner,storeCommand('product-bootstrap-state',['afterPart'=>null]),$session);storeCheck($initialBootstrap['bootstrap']===null&&$initialBootstrap['part']===null);
$lastBootstrap=genesisE2eeRead($owner,storeCommand('product-bootstrap-state',['afterPart'=>4095]),$session);storeCheck($lastBootstrap['bootstrap']===null&&$lastBootstrap['part']===null);
storeReject(fn()=>genesisE2eeRead($owner,storeCommand('product-bootstrap-state',['afterPart'=>4096]),$session),'E2EE_INVALID_ENVELOPE');
foreach(['UPDATE shared_task_series SET cursor_date=\'2027-01-01\' WHERE id=\'series-e2ee\'',
    'UPDATE shared_automation_rules SET enabled=1 WHERE id=\'rule-e2ee\''] as $sql)
    storeReject(fn()=>$db->exec($sql),'E2EE_LEGACY_WRITE_FORBIDDEN');
storeReject(fn()=>$db->prepare('DELETE FROM shared_project_members WHERE project_id=? AND user_id=?')->execute([$project,'synthetic-reader']),'E2EE_ACL_ROTATION_REQUIRED');
storeReject(fn()=>$db->prepare("UPDATE shared_space_members SET role='guest' WHERE space_id=? AND user_id=?")->execute([$space,'synthetic-writer']),'E2EE_ACL_ROTATION_REQUIRED');
// Each role is server-derived, independently approved by the pinned owner and signed by the candidate.
$members=[];
foreach(['reader','commenter','writer'] as $role) {
    $id='synthetic-'.$role;$pair=storePair();$deviceId='device-'.$role;$binding=str_repeat(substr($role,0,1),32);
    $challenge=genesisE2eeCreateChallenge($id,$scopeId,$binding,['deviceId'=>$deviceId,'keys'=>$public($pair)]);storeCheck($challenge['role']===$role);
    $proof=storeSign("GENESIS-E2EE-ENROLLMENT\0v1\0".genesisE2eeCanonical($challenge),$pair['private']);
    $approval=storeCommand('enroll',['challenge'=>$challenge,'capsule'=>storeCapsule($pair),'historyCapsules'=>[],'selfProof'=>$proof]);
    genesisE2eeExecute($id,$approval,$binding);$members[$role]=['id'=>$id,'deviceId'=>$deviceId,'pair'=>$pair,'binding'=>$binding];
}
function groupPut(array $member,string $domain,string $objectId,int $expected=0):array {
    $packet=storePut($objectId,$expected,[],$domain);$c=&$packet['command'];$e=&$c['payload']['envelope'];
    $c['deviceId']=$member['deviceId'];$e['context']['deviceId']=$member['deviceId'];$e['signature']=storeSign(genesisE2eeSignatureData($e),$member['pair']['private']);
    $packet['signature']=storeSign(genesisE2eeCommandBytes($c),$member['pair']['private']);return $packet;
}
$reader=$members['reader'];$commenter=$members['commenter'];$writer=$members['writer'];
storeReject(fn()=>genesisE2eeExecute($reader['id'],groupPut($reader,'shared-project','forbidden'),$reader['binding']),'SHARED_PROJECT_FORBIDDEN');
storeReject(fn()=>genesisE2eeExecute($commenter['id'],groupPut($commenter,'shared-project','forbidden'),$commenter['binding']),'SHARED_PROJECT_FORBIDDEN');
storeCheck(genesisE2eeExecute($writer['id'],groupPut($writer,'shared-project','writer-document'),$writer['binding'])['revision']===1);
storeCheck(genesisE2eeExecute($commenter['id'],groupPut($commenter,'shared-comment','comment'),$commenter['binding'])['revision']===1);
storeReject(fn()=>genesisE2eeExecute($commenter['id'],groupPut($commenter,'shared-comment','comment',1),$commenter['binding']),'E2EE_COMMENT_IMMUTABLE');
$bad=storeCommand('enroll',$approval['command']['payload']);$bad['command']['deviceId']=$reader['deviceId'];
$bad['signature']=storeSign(genesisE2eeCommandBytes($bad['command']),$reader['pair']['private']);
storeReject(fn()=>genesisE2eeExecute($reader['id'],$bad,$reader['binding']),'E2EE_DIRECTORY_FORBIDDEN');

// Real signed start/stage/readback/complete and lost-ACK replay of one root.
$productObject='product-version:10000000-0000-4000-8000-000000000001';
$productEnvelope=genesisE2eeExecute($owner,storePut($productObject,0,[],'shared-project'),$session);
$productOperation=['action'=>'create','entityId'=>'project:'.$project,'kind'=>'project','expectedRevision'=>0,'domain'=>'shared-project',
    'objectId'=>$productObject,'payloadHash'=>$productEnvelope['payloadHash'],'parentId'=>null,'metadata'=>['protocol'=>1],'proposalId'=>null];
genesisE2eeExecute($owner,storeCommand('product-bootstrap-start',['intentId'=>'fixture-bootstrap-start','bootstrapId'=>'fixture-bootstrap',
    'sourceManifestHash'=>$manifest['manifestHash'],'expectedCount'=>1]),$session);
$partCommand=storeCommand('product-bootstrap-stage',['intentId'=>'fixture-bootstrap-part','bootstrapId'=>'fixture-bootstrap','partIndex'=>0,'items'=>[['operation'=>$productOperation,'authorId'=>$owner]]]);
$partResult=genesisE2eeExecute($owner,$partCommand,$session);
$partRead=genesisE2eeRead($owner,storeCommand('product-bootstrap-state',['afterPart'=>null]),$session);
storeCheck($partRead['bootstrap']['partCount']===1&&$partRead['part']['partIndex']===0&&$partRead['part']['proofHash']===$partResult['proofHash']);
storeCheck(genesisE2eeVerifyCommand(json_decode($partRead['part']['packet'],true,512,JSON_THROW_ON_ERROR),$device['signingKey'])['action']==='product-bootstrap-stage');
$completeProduct=storeCommand('product-bootstrap-complete',['intentId'=>'fixture-bootstrap-complete','bootstrapId'=>'fixture-bootstrap',
    'parts'=>[['partIndex'=>0,'proofHash'=>$partResult['proofHash']]],'expectedCount'=>1]);
$productResult=genesisE2eeExecute($owner,$completeProduct,$session);
storeCheck($productResult===['bootstrapId'=>'fixture-bootstrap','state'=>'active','count'=>1]);
storeCheck(genesisE2eeExecute($owner,$completeProduct,$session)===$productResult);
storeCheck(genesisE2eeProductRow($db,genesisE2eeScope($owner,$scopeId),'project:'.$project)['object_id']===$productObject);
echo 'PASS e2ee-shared-store '.$checks.' cumulative assertions (actual SQLite legacy jobs/lease/restart/ACL/signed roles/receipts)'.PHP_EOL;
