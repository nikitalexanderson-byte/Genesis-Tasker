<?php
declare(strict_types=1);
require_once __DIR__.'/e2ee-membership-atomic-stage.php';
require_once __DIR__.'/e2ee-template-audit-publications.php';

/** One immutable page at a time; missing, duplicate, extra or substituted
 * originals fail before the containing writer can commit. */
function genesisMembershipAtomicReadPages(PDO $db,string $actor,string $intent,string $phase,array $refs):Generator
{
    $q=$db->prepare('SELECT page_index,kind,item_count,page_hash,payload_json FROM e2ee_membership_atomic_pages WHERE actor_id=? AND intent_id=? AND phase=? ORDER BY page_index');
    $q->execute([$actor,$intent,$phase]);$index=0;
    try{
        while($row=$q->fetch()){
            if(!isset($refs[$index])||(int)$row['page_index']!==$index)throw new DomainException('E2EE_MEMBERSHIP_PAGE_INCOMPLETE');
            $page=genesisMembershipAtomicPage(json_decode($row['payload_json'],true,64,JSON_THROW_ON_ERROR));$ref=genesisMembershipAtomicPageRef($index,$page);
            if($row['page_hash']!==$ref['pageHash']||$row['kind']!==$ref['kind']||(int)$row['item_count']!==$ref['count']
                ||!hash_equals(genesisMembershipAtomicDigest($ref),genesisMembershipAtomicDigest($refs[$index])))throw new DomainException('E2EE_CONTEXT_MISMATCH');
            yield $index=>$page;$index++;
        }
        if($index!==count($refs))throw new DomainException('E2EE_MEMBERSHIP_PAGE_INCOMPLETE');
    }finally{$q->closeCursor();}
}
function genesisMembershipAtomicPlanOperation(PDO $db,string $actor,array $plan):array
{
    $operation=null;$grants=[];
    foreach(genesisMembershipAtomicReadPages($db,$actor,$plan['intentId'],'plan',$plan['pages'])as $page){
        if($page['kind']==='operation'){
            if($operation!==null||count($page['items'])!==1)throw new DomainException('E2EE_MEMBERSHIP_OPERATION_INVALID');$operation=genesisMembershipOperation($page['items'][0],true);
        }elseif($page['kind']==='operation-grants')foreach($page['items'] as $grant){if(count($grants)>=5000)throw new DomainException('E2EE_MEMBERSHIP_OPERATION_INVALID');$grants[]=$grant;}
    }
    if($operation===null||$operation['kind']!=='project-grants'&&$grants)throw new DomainException('E2EE_MEMBERSHIP_OPERATION_INVALID');
    if($operation['kind']==='project-grants')$operation['grants']=$grants;return genesisMembershipOperation($operation);
}
/** Recompute normal semantics and every affected scope from current technical
 * rows/normal root heads. Client hashes never substitute for that calculation.
 * Product bodies remain opaque: their exact immutable versions are bound to
 * the owners' full effects review and checked by normal repositories. */
function genesisMembershipAtomicPreflight(PDO $db,string $actor,array $plan):array
{
    if(!$db->inTransaction())throw new LogicException('E2EE_TRANSACTION_CONTEXT_INVALID');
    $operation=genesisMembershipAtomicPlanOperation($db,$actor,$plan);
    $snapshot=genesisMembershipOperationSnapshot($db,$actor,$plan['spaceId'],$operation);
    if(!hash_equals(genesisMembershipOperationFingerprint($snapshot,$operation),$plan['reviewFingerprint']))throw new DomainException('E2EE_MEMBERSHIP_STALE');
    $expected=genesisMembershipOperationPlan($snapshot,$operation);if($expected['scopeIds']!==$plan['scopeIds'])throw new DomainException('E2EE_MEMBERSHIP_ROTATION_INCOMPLETE');
    $anchors=[];$scopes=[];foreach($expected['requiredScopes'] as $scope){$root=$scope['root'];$kind=str_starts_with($root['entityId'],'space:')?'space':'project';$resource=substr($root['entityId'],strpos($root['entityId'],':')+1);
        $anchors[]=['scopeId'=>$scope['scopeId'],'ownerId'=>$scope['ownerId'],'kind'=>$kind,'resourceId'=>$resource,'generation'=>$root['generation'],'directoryRevision'=>$root['directoryRevision'],
            'checkpointHash'=>$root['checkpointHash'],'entityId'=>$root['entityId'],'revision'=>$root['revision'],'payloadHash'=>$root['payloadHash'],'productIndexHash'=>$root['productIndexHash']];
        $current=genesisE2eeRow($db,'SELECT * FROM e2ee_scopes WHERE scope_id=?',[$scope['scopeId']]);if(!$current)throw new DomainException('E2EE_MEMBERSHIP_STALE');$scopes[$scope['scopeId']]=$current;
    }
    $sections=['acl'=>$expected['changes'],'anchors'=>$anchors,'clear-assignments'=>$expected['clearAssignments'],'revoke-invitations'=>$expected['revokeInvitations'],'role-events'=>$expected['roleEvents']];
    $offsets=array_fill_keys(array_keys($sections),0);$products=[];
    foreach(genesisMembershipAtomicReadPages($db,$actor,$plan['intentId'],'plan',$plan['pages'])as $page){
        $kind=$page['kind'];if(array_key_exists($kind,$sections))foreach($page['items'] as $item){
            $index=$offsets[$kind]++;if(!isset($sections[$kind][$index]))throw new DomainException('E2EE_MEMBERSHIP_EFFECTS_INCOMPLETE');$wanted=$sections[$kind][$index];
            $left=$kind==='acl'?genesisE2eeMembershipChangesProjection([$item]):$item;$right=$kind==='acl'?genesisE2eeMembershipChangesProjection([$wanted]):$wanted;
            if(!hash_equals(genesisMembershipAtomicDigest($left),genesisMembershipAtomicDigest($right)))throw new DomainException('E2EE_MEMBERSHIP_EFFECTS_INCOMPLETE');
        }elseif($kind==='product-operations')foreach($page['items'] as $row){
            $key=$row['scopeId']."\0".$row['intentId'];if(isset($products[$key])||!isset($scopes[$row['scopeId']]))throw new DomainException('E2EE_MEMBERSHIP_EFFECTS_INCOMPLETE');$products[$key]=$row;
        }
    }
    foreach($sections as $kind=>$items)if($offsets[$kind]!==count($items))throw new DomainException('E2EE_MEMBERSHIP_EFFECTS_INCOMPLETE');
    $prepared=[];foreach(array_chunk($expected['changes'],200)as $page)$prepared=[...$prepared,...genesisE2eeAclChanges($db,$actor,$page)['rows']];
    return ['operation'=>$operation,'effects'=>$expected,'scopes'=>$scopes,'aclRows'=>$prepared,'products'=>$products];
}
/** Simulate only the exact verified ACL rows, obtain bounded technical owner
 * review pages, and always roll back. This never grants access or rotates keys. */
function genesisMembershipAtomicPreview(string $actor,array $input):array
{
    $hasTemplateMode=array_key_exists('templateReview',$input);
    $templateReview=$input['templateReview']??null;
    $after=genesisMembershipAtomicInteger($input['after']??null);
    $continuingTemplates=$templateReview===true&&$after>0;
    $libraryPreview=$templateReview==='library-scope';
    $delegatedLibrary=$libraryPreview&&array_key_exists('libraryOwner',$input);
    genesisE2eeExactFields($input,['intentId','planHash','after','authorization',...($hasTemplateMode?['templateReview']:[]),
        ...($continuingTemplates||$libraryPreview?['rosterChangesHash']:[]),...($libraryPreview?['templateId']:[]),
        ...($delegatedLibrary?['libraryOwner','templateHash']:[])]);
    $intent=genesisE2eeIdentifier($input['intentId']);$hash=$input['planHash'];genesisE2eeDecode($hash,32);
    if($after>($templateReview===true?10000:5001)||$hasTemplateMode&&!in_array($templateReview,[true,'scope-plans','library-scope'],true)||
        $libraryPreview&&$after!==0)
        throw new InvalidArgumentException('E2EE_MEMBERSHIP_ATOMIC_INVALID');
    $rosterChangesHash=$continuingTemplates||$libraryPreview?$input['rosterChangesHash']:null;
    if($continuingTemplates||$libraryPreview)genesisE2eeDecode($rosterChangesHash,32);
    $payload=['intentId'=>$intent,'planHash'=>$hash,'after'=>$after]+($hasTemplateMode?['templateReview'=>$templateReview]:[]);
    if($continuingTemplates||$libraryPreview)$payload['rosterChangesHash']=$rosterChangesHash;
    if($libraryPreview)$payload['templateId']=genesisE2eeIdentifier($input['templateId']);
    $initiator=$actor;$libraryOwner=null;
    if($delegatedLibrary){
        // The initiator signed a read for one template and its existing library owner.
        $libraryOwner=genesisE2eeExactFields($input['libraryOwner'],['ownerId','scopeId']);
        genesisE2eeIdentifier($libraryOwner['scopeId']);
        if(genesisE2eeIdentifier($libraryOwner['ownerId'])!==$actor)throw new DomainException('E2EE_OWNER_REQUIRED');
        $authorization=genesisE2eeExactFields($input['authorization'],['command','signature']);
        $initiator=genesisE2eeCommand($authorization['command'])['ownerId'];
        $payload['libraryOwner']=$libraryOwner;
        $payload['templateHash']=$input['templateHash'];
        genesisE2eeDecode($payload['templateHash'],32);
    }
    $db=genesisDb();genesisBeginWriteTransaction($db);
    try{
        if($libraryOwner!==null){
            $library=genesisE2eeScope($actor,$libraryOwner['scopeId']);
            if($library['kind']!=='project'||$library['owner_id']!==$actor||!in_array($library['state'],['active','retirement'],true))
                throw new DomainException('E2EE_OWNER_REQUIRED');
        }
        $authorized=genesisMembershipAtomicAuthorization($db,$initiator,$input['authorization'],'membership-atomic-preview',$payload);
        genesisMembershipAtomicNotCancelled($db,$initiator,$intent);$stored=genesisMembershipAtomicStoredPlan($db,$initiator,$intent,$hash,$authorized['scope']['scope_id']);
        if($stored['state']!=='staged')throw new DomainException('E2EE_MEMBERSHIP_OUTCOME_REVIEW_REQUIRED');$plan=genesisMembershipAtomicPlan(json_decode($stored['manifest_json'],true,64,JSON_THROW_ON_ERROR));
        if($templateReview!==true&&$after>count($plan['scopeIds']))throw new InvalidArgumentException('E2EE_MEMBERSHIP_ATOMIC_INVALID');
        $prepared=genesisMembershipAtomicPreflight($db,$initiator,$plan);
        $header=['intentId'=>$intent,'planHash'=>$hash,'changeHash'=>genesisMembershipAtomicChangeHash($plan)];
        if($templateReview===true)return $header+genesisMembershipAtomicPreviewTemplates($db,$actor,$prepared['aclRows'],$after,$rosterChangesHash);
        if($libraryPreview)return $header+genesisMembershipAtomicPreviewLibrary($db,$initiator,$prepared['aclRows'],$payload['templateId'],
            $rosterChangesHash,$libraryOwner,$payload['templateHash']??null);
        $scopePage=static fn()=>genesisMembershipAtomicPreviewScopePage($db,$plan['scopeIds'],$prepared['scopes'],$after);
        if($templateReview==='scope-plans')return $header+genesisE2eeApplyAclRows($db,$prepared['aclRows'],$scopePage);
        genesisE2eeApplyAclRows($db,$prepared['aclRows']);
        return $header+$scopePage();
    }finally{if($db->inTransaction())$db->rollBack();}
}

/** An extra library rotation sees the same proposed ACL and latest upload
 * manifest as a rotation in the original membership plan. */
function genesisMembershipAtomicPreviewLibrary(PDO $db,string $actor,array $aclRows,string $templateId,string $expectedRosterChangesHash,
    ?array $libraryOwner=null,?string $templateHash=null):array
{
    [$changes,$rosterChangesHash]=genesisMembershipAtomicTemplateRosterSnapshot($db,$aclRows);
    if(!hash_equals($expectedRosterChangesHash,$rosterChangesHash)||!isset($changes[$templateId]))
        throw new DomainException('E2EE_MEMBERSHIP_STALE');
    $scopesByProject=[];
    $template=null;
    if($libraryOwner===null)[$scope]=genesisMembershipAtomicTemplateDirectories($db,$actor,$templateId,$scopesByProject);
    else {
        $auditIds=$db->prepare("SELECT id FROM shared_audit_events WHERE project_id=? AND object_id=? AND action GLOB 'template.*' ORDER BY id LIMIT 10001");
        [$template,$scope]=genesisMembershipAtomicTemplatePlanRow($db,$actor,$templateId,$changes[$templateId],$scopesByProject,$auditIds);
        if($scope['scope_id']!==$libraryOwner['scopeId']||$scope['owner_id']!==$libraryOwner['ownerId'])
            throw new DomainException('E2EE_SCOPE_BINDING_MISMATCH');
        genesisE2eeAuthorizedTemplateSources($db,$libraryOwner['ownerId'],$scope['resource_id'],[$templateId]);
        if($templateHash===null||!hash_equals($templateHash,genesisMembershipAtomicDigest($template)))
            throw new DomainException('E2EE_MEMBERSHIP_STALE');
    }
    $id=$scope['scope_id'];
    $preview=genesisE2eeApplyAclRows($db,$aclRows,static function()use($db,$id,$scope,$template,$templateId){
        $page=genesisMembershipAtomicPreviewScopePage($db,[$id],[$id=>$scope],0);
        $result=['scopePlan'=>$page['scopePlans'][0]];
        if($template===null)return $result;
        $query=genesisE2eeTemplateRecipientQuery($db);
        $query->execute([$scope['resource_id'],$id,$templateId]);
        $devices=$query->fetchAll();$query->closeCursor();
        if(count($devices)>2048)throw new GenesisResourceLimitException(413,'E2EE_MEMBERSHIP_SNAPSHOT_TOO_LARGE');
        if(!hash_equals($template['nextRosterHash'],genesisE2eeTemplateRosterFingerprint($templateId,$id,$devices)))
            throw new DomainException('E2EE_MEMBERSHIP_STALE');
        return $result+['template'=>$template,'recipientDeviceIds'=>array_column($devices,'deviceId')];
    });
    return ['templateId'=>$templateId,'rosterChangesHash'=>$rosterChangesHash]+$preview;
}

function genesisMembershipAtomicPreviewScopePage(PDO $db,array $scopeIds,array $scopes,int $after):array
{
    $plans=[];$next=null;
    // The tagged list has a fixed header followed by each row's canonical bytes.
    $bytes=strlen(genesisE2eeCanonical([]));
    $devicesByScope=$db->prepare('SELECT device_id,user_id FROM e2ee_devices WHERE scope_id=? AND revoked=0 ORDER BY device_id');
    for($at=$after;$at<count($scopeIds)&&count($plans)<200;$at++){
        $id=$scopeIds[$at];$scope=$scopes[$id];genesisE2eeAccess($scope['owner_id'],$scope['kind'],$scope['resource_id'],'manage');
        $devicesByScope->execute([$id]);$devices=$devicesByScope->fetchAll();$devicesByScope->closeCursor();$roles=[];
        foreach($devices as $device){$role=null;try{$role=genesisE2eeDeviceRole($device['user_id'],$scope);}catch(GenesisSharedAccessException|GenesisResourceLimitException $error){if(!in_array($error->status,[403,404],true))throw $error;}
            $roles[]=['deviceId'=>$device['device_id'],'userId'=>$device['user_id'],'role'=>$role];
        }
        $row=['scopeId'=>$id,'ownerId'=>$scope['owner_id'],'kind'=>$scope['kind'],'resourceId'=>$scope['resource_id'],'generation'=>(int)$scope['generation'],
            'directoryRevision'=>(int)$scope['directory_revision'],'checkpointHash'=>$scope['checkpoint_hash'],'cryptoEpoch'=>(int)$scope['crypto_epoch'],'securityEpoch'=>(int)$scope['security_epoch'],
            'roles'=>$roles,'manifest'=>genesisE2eeManifest($db,$scope)];
        $bytes+=strlen(genesisE2eeCanonical($row));
        if($bytes>512*1024){if(!$plans)throw new GenesisResourceLimitException(413,'E2EE_MEMBERSHIP_PAGE_TOO_LARGE');break;}
        $plans[]=$row;
    }
    if($after+count($plans)<count($scopeIds))$next=$after+count($plans);
    return ['scopePlans'=>$plans,'next'=>$next];
}

/** Template dependencies can require consent from owners outside the normal
 * rotation set. Expose technical coordinates only for sources the caller can
 * already read, after the simulated ACL has been rolled back. */
function genesisMembershipAtomicPreviewTemplates(PDO $db,string $actor,array $aclRows,int $after,?string $expectedRosterChangesHash=null):array
{
    [$changes,$rosterChangesHash]=genesisMembershipAtomicTemplateRosterSnapshot($db,$aclRows);
    if($expectedRosterChangesHash!==null&&!hash_equals($expectedRosterChangesHash,$rosterChangesHash))throw new DomainException('E2EE_MEMBERSHIP_STALE');
    if($after>count($changes))throw new InvalidArgumentException('E2EE_MEMBERSHIP_ATOMIC_INVALID');
    $plans=[];$bytes=strlen(genesisE2eeCanonical([]));$scopesByProject=[];
    $auditIds=$db->prepare("SELECT id FROM shared_audit_events WHERE project_id=? AND object_id=? AND action GLOB 'template.*' ORDER BY id LIMIT 10001");
    foreach(array_slice($changes,$after,50,true) as $templateId=>$rosters){
        [$plan]=genesisMembershipAtomicTemplatePlanRow($db,$actor,(string)$templateId,$rosters,$scopesByProject,$auditIds);
        $bytes+=strlen(genesisE2eeCanonical($plan));
        if($bytes>512*1024){
            if(!$plans)throw new GenesisResourceLimitException(413,'E2EE_MEMBERSHIP_PAGE_TOO_LARGE');
            break;
        }
        $plans[]=$plan;
    }
    $next=$after+count($plans);
    return ['rosterChangesHash'=>$rosterChangesHash,'templatePlans'=>$plans,'next'=>$next<count($changes)?$next:null];
}

function genesisMembershipAtomicTemplatePlanRow(PDO $db,string $actor,string $id,array $rosters,array &$scopesByProject,PDOStatement $auditIds):array
{
    [$library,$directories]=genesisMembershipAtomicTemplateDirectories($db,$actor,$id,$scopesByProject);
    $head=genesisE2eeProductRow($db,$library,'template:'.$id);
    if(!$head||$head['kind']!=='template')throw new DomainException('E2EE_PRODUCT_ENTITY_MISSING');
    $auditIds->execute([$library['resource_id'],$id]);$events=$auditIds->fetchAll(PDO::FETCH_COLUMN);$auditIds->closeCursor();
    if(count($events)>10000)throw new GenesisResourceLimitException(413,'E2EE_MEMBERSHIP_PAGE_TOO_LARGE');
    $plan=['templateId'=>$id,'libraryScopeId'=>$library['scope_id'],'revision'=>(int)$head['revision'],
        'payloadHash'=>$head['payload_hash'],'priorRosterHash'=>$rosters['before'],'nextRosterHash'=>$rosters['after'],
        'directories'=>$directories,'auditEventIds'=>array_map('genesisE2eeIdentifier',$events)];
    return [$plan,$library,(bool)$head['deleted'],$head];
}

function genesisMembershipAtomicTemplateRosterSnapshot(PDO $db,array $aclRows):array
{
    $changes=genesisE2eeApplyAclRows($db,$aclRows,static fn(array $changes)=>$changes);
    $rosterChanges=[];
    foreach($changes as $id=>$rosters)$rosterChanges[]=['templateId'=>(string)$id,'priorRosterHash'=>$rosters['before'],'nextRosterHash'=>$rosters['after']];
    $rosterChangesHash=genesisMembershipAtomicDigest(['format'=>'genesis-membership-template-roster-changes-v1','changes'=>$rosterChanges]);
    return [$changes,$rosterChangesHash];
}

function genesisMembershipAtomicTemplateDirectories(PDO $db,string $actor,string $id,array &$scopesByProject):array
{
    $template=genesisE2eeRow($db,'SELECT project_id FROM shared_templates WHERE id=?',[$id]);
    if(!$template)throw new DomainException('E2EE_MEMBERSHIP_STALE');
    $libraryId=$template['project_id'];
    $lineage=genesisE2eeAuthorizedTemplateSources($db,$actor,$libraryId,[$id])[0];
    $projects=array_values(array_unique([$libraryId,...$lineage['sourceProjectIds']]));
    sort($projects,SORT_STRING);
    $directories=[];
    foreach($projects as $projectId){
        $scope=$scopesByProject[$projectId]??=genesisE2eeRow($db,
            "SELECT * FROM e2ee_scopes WHERE kind='project' AND resource_id=? AND state IN ('active','retirement')",[$projectId]);
        if(!$scope)throw new DomainException('E2EE_SHARED_TRANSITION_REQUIRED');
        $directories[]=['projectId'=>$projectId,'scopeId'=>$scope['scope_id'],'ownerId'=>$scope['owner_id'],
            'generation'=>(int)$scope['generation'],'directoryRevision'=>(int)$scope['directory_revision'],'checkpointHash'=>$scope['checkpoint_hash']];
    }
    return [$scopesByProject[$libraryId],$directories];
}

function genesisMembershipAtomicPacket(PDO $db,array $scope,array $packet,string $action,string $changeHash):array
{
    genesisE2eeExactFields($packet,['command','signature']);$command=genesisE2eeCommand($packet['command']);
    if($command['scopeId']!==$scope['scope_id']||$command['ownerId']!==$scope['owner_id']||$command['action']!==$action||($command['payload']['membershipHash']??null)!==$changeHash)throw new DomainException('E2EE_CONTEXT_MISMATCH');
    $device=genesisE2eeRow($db,'SELECT * FROM e2ee_devices WHERE scope_id=? AND device_id=?',[$scope['scope_id'],$command['deviceId']]);
    if(!$device||$device['revoked']||!in_array($device['role'],['owner','writer'],true)||$action==='rotate-membership'&&($device['role']!=='owner'||$device['user_id']!==$scope['owner_id']))throw new DomainException('E2EE_REVOKED_DEVICE');
    genesisE2eeVerifyCommand($packet,$device['signing_key']);
    if($command['expectedRevision']!==(int)$scope['directory_revision']||$command['checkpointHash']!==$scope['checkpoint_hash']||$command['securityEpoch']!==(int)$scope['security_epoch'])throw new DomainException('E2EE_MEMBERSHIP_STALE');
    return ['command'=>$command,'actorId'=>$device['user_id']];
}

/** Verify a relayed owner's detached consent inside the same writer lock that
 * will protect the corresponding template review. The command alone does not write. */
function genesisMembershipTemplateOwnerConsent(PDO $db,array $anchor,array $binding,mixed $packet):void
{
    if(!$db->inTransaction())throw new LogicException('E2EE_TRANSACTION_CONTEXT_INVALID');
    genesisE2eeExactFields($anchor,['scopeId','projectId','ownerId','generation','directoryRevision','checkpointHash']);
    $binding=genesisMembershipTemplateConsentBinding($binding);
    $scopeId=genesisE2eeIdentifier($anchor['scopeId']);
    $scope=genesisE2eeRow($db,"SELECT * FROM e2ee_scopes WHERE scope_id=? AND kind='project' AND state='active'",[$scopeId]);
    if(!$scope||$scope['owner_id']!==$anchor['ownerId']||$scope['resource_id']!==$anchor['projectId']
        ||(int)$scope['generation']!==$anchor['generation']||(int)$scope['directory_revision']!==$anchor['directoryRevision']
        ||$scope['checkpoint_hash']!==$anchor['checkpointHash'])throw new DomainException('E2EE_MEMBERSHIP_STALE');
    genesisE2eeExactFields($packet,['command','signature']);
    $command=genesisE2eeCommand($packet['command']);
    if($command['action']!=='membership-template-owner-consent'||$command['scopeId']!==$scopeId||
        $command['ownerId']!==$scope['owner_id']||!hash_equals(genesisMembershipAtomicDigest($binding),genesisMembershipAtomicDigest($command['payload'])))
        throw new DomainException('E2EE_CONTEXT_MISMATCH');
    if($command['expectedRevision']!==(int)$scope['directory_revision']||$command['checkpointHash']!==$scope['checkpoint_hash']||
        $command['securityEpoch']!==(int)$scope['security_epoch'])throw new DomainException('E2EE_MEMBERSHIP_STALE');
    $device=genesisE2eeRow($db,'SELECT * FROM e2ee_devices WHERE scope_id=? AND device_id=?',[$scopeId,$command['deviceId']]);
    if(!$device||$device['revoked']||$device['role']!=='owner'||$device['user_id']!==$scope['owner_id'])
        throw new DomainException('E2EE_OWNER_REQUIRED');
    genesisE2eeVerifyCommand($packet,$device['signing_key']);
}

/** Template rows must come from the server's own locked membership preflight.
 * The same source project in multiple templates needs exactly one consent. */
function genesisMembershipTemplateOwnerConsents(PDO $db,array $templatePlans,array $binding,array $packets):void
{
    if(!$db->inTransaction())throw new LogicException('E2EE_TRANSACTION_CONTEXT_INVALID');
    $anchors=[];
    foreach($templatePlans as $template)foreach($template['directories'] as $directory){
        $scopeId=$directory['scopeId'];
        if(isset($anchors[$scopeId])&&genesisMembershipAtomicDigest($anchors[$scopeId])!==genesisMembershipAtomicDigest($directory))
            throw new DomainException('E2EE_MEMBERSHIP_STALE');
        $anchors[$scopeId]=$directory;
    }
    if(!array_is_list($packets)||count($packets)!==count($anchors))throw new DomainException('E2EE_TEMPLATE_OWNER_CONSENT_INCOMPLETE');
    foreach($packets as $packet){
        genesisE2eeExactFields($packet,['command','signature']);
        $command=genesisE2eeCommand($packet['command']);
        $scopeId=$command['scopeId'];
        if(!isset($anchors[$scopeId]))throw new DomainException('E2EE_TEMPLATE_OWNER_CONSENT_INCOMPLETE');
        genesisMembershipTemplateOwnerConsent($db,$anchors[$scopeId],$binding,$packet);
        unset($anchors[$scopeId]);
    }
}

function genesisMembershipAtomicCheckStagedTemplateConsents(PDO $db,string $actor,array $plan,array $aclRows,array $packets):array
{
    if(!$packets||!array_is_list($packets))throw new DomainException('E2EE_TEMPLATE_OWNER_CONSENT_INCOMPLETE');
    [$changes,$rosterChangesHash]=genesisMembershipAtomicTemplateRosterSnapshot($db,$aclRows);
    if(!$changes)throw new DomainException('E2EE_CONTEXT_MISMATCH');
    $binding=genesisE2eeCommand($packets[0]['command'])['payload'];
    if(($binding['intentId']??null)!==$plan['intentId']||($binding['planHash']??null)!==genesisMembershipAtomicDigest($plan)||
        ($binding['rosterChangesHash']??null)!==$rosterChangesHash)throw new DomainException('E2EE_MEMBERSHIP_STALE');
    $scopesByProject=[];$anchors=[];
    foreach(array_keys($changes) as $templateId){
        [, $directories]=genesisMembershipAtomicTemplateDirectories($db,$actor,(string)$templateId,$scopesByProject);
        foreach($directories as $directory)$anchors[$directory['scopeId']]=$directory;
    }
    genesisMembershipTemplateOwnerConsents($db,[['directories'=>array_values($anchors)]],$binding,$packets);
    return [$changes,$binding,$scopesByProject];
}

/** Recompute the signed review from the locked catalog and the exact staged ciphertext references. */
function genesisMembershipAtomicTemplateReviewFingerprint(array $binding,array $plans,array $replacements,bool $grouped=false):string
{
    $items=[];$uploads=[];
    foreach($replacements as $input){
        $item=genesisMembershipTemplateReplacement($input);
        $proof=$item['proof'];$upload=$item['upload'];
        $key=$proof['templateId']."\0".$proof['eventId'];
        $uploadKey=$upload['scopeId']."\0".$upload['objectId'];
        if(isset($items[$key])||isset($uploads[$uploadKey]))throw new DomainException('E2EE_MEMBERSHIP_REVIEW_MISMATCH');
        $items[$key]=$item;$uploads[$uploadKey]=true;
    }
    $rows=[];
    foreach($plans as [$plan,,$deleted]){
        $consume=static function(?string $eventId)use($plan,&$items):array{
            $key=$plan['templateId']."\0".$eventId;
            $item=$items[$key]??null;
            if(!$item||$item['upload']['scopeId']!==$plan['libraryScopeId']||$item['proof']['rosterHash']!==$plan['nextRosterHash'])
                throw new DomainException('E2EE_MEMBERSHIP_REVIEW_MISMATCH');
            unset($items[$key]);
            return [genesisMembershipAtomicDigest(['fileProof'=>$item['proof']['fingerprint'],'upload'=>$item['upload']]),$item];
        };
        $templateProof=null;$successorProductHash=null;
        if(!$deleted){
            [$templateProof,$item]=$consume(null);
            $operation=$item['operation'];
            if($operation['expectedRevision']!==$plan['revision']||$operation['payloadHash']===$plan['payloadHash']||
                $item['proof']['previous']['revision']!==$plan['revision'])throw new DomainException('E2EE_MEMBERSHIP_REVIEW_MISMATCH');
            $successorProductHash=genesisMembershipAtomicDigest($operation);
        }
        $auditProofs=[];
        foreach($plan['auditEventIds'] as $eventId)$auditProofs[]=$consume($eventId)[0];
        $rows[]=['templateId'=>$plan['templateId'],'libraryScopeId'=>$plan['libraryScopeId'],'revision'=>$plan['revision'],
            'payloadHash'=>$plan['payloadHash'],'successorProductHash'=>$successorProductHash,'priorRosterHash'=>$plan['priorRosterHash'],
            'nextRosterHash'=>$plan['nextRosterHash'],'templateProof'=>$templateProof,'directoriesHash'=>genesisMembershipAtomicDigest($plan['directories']),
            'auditProofsHash'=>genesisMembershipAtomicDigest($auditProofs)];
    }
    if($items)throw new DomainException('E2EE_MEMBERSHIP_REVIEW_MISMATCH');
    if($grouped){
        $libraries=[];
        foreach($rows as $row)$libraries[$row['libraryScopeId']][]=$row;
        if(count($libraries)<2)throw new DomainException('E2EE_MEMBERSHIP_REVIEW_MISMATCH');
        $groups=[];
        foreach($libraries as $libraryScopeId=>$libraryRows)$groups[]=genesisMembershipAtomicDigest([
            'format'=>'genesis-membership-template-owner-group-v1','libraryScopeId'=>$libraryScopeId,'rows'=>$libraryRows]);
        sort($groups,SORT_STRING);
        return genesisMembershipAtomicDigest(['format'=>'genesis-membership-template-owner-review-v2','intentId'=>$binding['intentId'],
            'planHash'=>$binding['planHash'],'rosterChangesHash'=>$binding['rosterChangesHash'],'groups'=>$groups]);
    }
    return genesisMembershipAtomicDigest(['format'=>'genesis-membership-template-owner-review-v1','intentId'=>$binding['intentId'],
        'planHash'=>$binding['planHash'],'rosterChangesHash'=>$binding['rosterChangesHash'],'plans'=>$rows]);
}

function genesisMembershipAtomicVerifyTemplateReplacements(PDO $db,string $actor,array $plan,array $aclRows,array $consents,array $replacements):array
{
    [$changes,$binding,$scopesByProject]=genesisMembershipAtomicCheckStagedTemplateConsents($db,$actor,$plan,$aclRows,$consents);
    $plans=[];$libraries=[];$heads=[];
    $auditIds=$db->prepare("SELECT id FROM shared_audit_events WHERE project_id=? AND object_id=? AND action GLOB 'template.*' ORDER BY id LIMIT 10001");
    foreach($changes as $id=>$rosters){
        $row=genesisMembershipAtomicTemplatePlanRow($db,$actor,(string)$id,$rosters,$scopesByProject,$auditIds);
        $libraries[$row[1]['scope_id']]=$row[1];
        $heads[$id]=$row[3];
        $plans[]=$row;
    }
    $fingerprint=genesisMembershipAtomicTemplateReviewFingerprint($binding,$plans,$replacements);
    if(!hash_equals($binding['reviewFingerprint'],$fingerprint)){
        $fingerprint=genesisMembershipAtomicTemplateReviewFingerprint($binding,$plans,$replacements,true);
        if(!hash_equals($binding['reviewFingerprint'],$fingerprint))throw new DomainException('E2EE_MEMBERSHIP_REVIEW_MISMATCH');
    }
    $read=$db->prepare("SELECT revision,payload_hash,json_extract(envelope,'$.context.cryptoEpoch') AS epoch,
        json_extract(envelope,'$.context.securityEpoch') AS security_epoch,json_extract(envelope,'$.context.keyId') AS key_id
        FROM e2ee_objects WHERE scope_id=? AND generation=? AND domain='shared-project' AND object_id=?");
    $publishers=[];$completePublications=true;
    foreach($replacements as $item){
        $scopeId=$item['upload']['scopeId'];$scope=$libraries[$scopeId];
        if($item['operation']!==null){
            $operation=$item['operation'];
            $head=$heads[$item['proof']['templateId']];
            if($operation['parentId']!==$head['parent_id']||$operation['domain']!==$head['domain']||
                !hash_equals(genesisMembershipAtomicDigest($operation['metadata']),
                    genesisMembershipAtomicDigest(json_decode($head['metadata_json'],true,16,JSON_THROW_ON_ERROR))))
                throw new DomainException('E2EE_MEMBERSHIP_REVIEW_MISMATCH');
        }else genesisE2eeCheckTemplateAuditPredecessor($db,$scope,$item['proof']);
        if(isset($item['publication'])){
            $packet=$item['publication'];$command=$packet['command'];$payload=$command['payload'];
            if($command['ownerId']!==$scope['owner_id']||$payload['intentId']!==$binding['intentId']||
                $payload['planHash']!==$binding['planHash']||$payload['reviewFingerprint']!==$fingerprint)
                throw new DomainException('E2EE_MEMBERSHIP_REVIEW_MISMATCH');
            if($command['expectedRevision']!==(int)$scope['directory_revision']||
                $command['checkpointHash']!==$scope['checkpoint_hash']||$command['securityEpoch']!==(int)$scope['security_epoch'])
                throw new DomainException('E2EE_MEMBERSHIP_STALE');
            $deviceId=$command['deviceId'];
            $device=$publishers[$scopeId][$deviceId]??=genesisE2eeRow($db,
                'SELECT user_id,role,revoked,signing_key FROM e2ee_devices WHERE scope_id=? AND device_id=?',[$scopeId,$deviceId]);
            if(!$device||$device['revoked']||$device['role']!=='owner'||$device['user_id']!==$scope['owner_id'])
                throw new DomainException('E2EE_OWNER_REQUIRED');
            genesisE2eeVerifyCommand($packet,$device['signing_key']);
        }else $completePublications=false;
        foreach([$item['upload'],...($item['operation']===null?[]:[$item['operation']])] as $reference){
            $read->execute([$scope['scope_id'],$scope['generation'],$reference['objectId']]);
            $object=$read->fetch();$read->closeCursor();
            if(!$object||(int)$object['revision']!==1||!hash_equals($object['payload_hash'],$reference['payloadHash'])||
                (int)$object['epoch']!==(int)$scope['crypto_epoch']||(int)$object['security_epoch']!==(int)$scope['security_epoch']||
                $object['key_id']!==$scope['key_id'])throw new DomainException('E2EE_OBJECT_REFERENCE_MISMATCH');
        }
    }
    if(!$completePublications)throw new DomainException('E2EE_TEMPLATE_REKEY_REQUIRED');
    return ['fingerprint'=>$fingerprint,'libraries'=>$libraries,'changes'=>$changes];
}
/** Every library needs a signed checkpoint for ordinary readback, including
 * a library reached through a changed source in another project. */
function genesisMembershipAtomicVerifyTemplateRotations(PDO $db,array $scopes,array $libraries,array $rotations,string $changeHash,callable $loadPacket):void
{
    $required=$scopes+$libraries;
    if(count($rotations)!==count($required)||array_diff_key($required,$rotations))
        throw new DomainException('E2EE_MEMBERSHIP_ROTATION_INCOMPLETE');
    foreach(array_diff_key($libraries,$scopes) as $scopeId=>$scope){
        $packet=$loadPacket(...$rotations[$scopeId]);
        genesisMembershipAtomicPacket($db,$scope,$packet,'rotate-membership',$changeHash);
    }
}
/** Only the checked atomic writer supplies these preflighted replacements. */
function genesisMembershipAtomicPublishTemplateReplacements(PDO $db,array $libraries,array $replacements):void
{
    if(!$db->inTransaction())throw new LogicException('E2EE_TRANSACTION_CONTEXT_INVALID');
    foreach($replacements as $item){
        $scope=$libraries[$item['upload']['scopeId']];
        if($item['operation']===null){
            genesisE2eeAppendTemplateAuditPublication($db,$scope,$item);
            continue;
        }
        $operation=$item['operation'];
        $head=genesisE2eeProductRow($db,$scope,$operation['entityId']);
        if(!$head||$head['deleted']||(int)$head['revision']!==$operation['expectedRevision'])
            throw new DomainException('E2EE_MEMBERSHIP_STALE');
        genesisE2eeProductPermission($scope['owner_id'],$scope,'template','update',$head);
        genesisE2eeProductSave($db,$scope,$operation,$head['author_id'],$scope['owner_id'],$item['publication']);
    }
}
function genesisMembershipAtomicReceiptPage(string $kind,array $items):array
{
    if(!in_array($kind,['scopes','products'],true)||!$items||count($items)>200)throw new LogicException('E2EE_MEMBERSHIP_RECEIPT_INVALID');
    $page=['format'=>'genesis-membership-receipt-page-v2','kind'=>$kind,'items'=>$items];
    if(strlen(genesisE2eeCanonical($page))>512*1024)throw new LengthException('E2EE_MEMBERSHIP_PAGE_TOO_LARGE');return $page;
}
/** Append bounded immutable receipt pages inside the containing writer. */
function genesisMembershipAtomicStoreReceiptPages(PDO $db,string $actor,string $intent,string $kind,array $items,array &$refs):void
{
    $offset=0;$size=min(200,count($items));while($offset<count($items)){
        try{$page=genesisMembershipAtomicReceiptPage($kind,array_slice($items,$offset,$size));}
        catch(LengthException $error){if($size<=1)throw $error;$size=max(1,intdiv($size,2));continue;}
        $index=count($refs);if($index>=10000)throw new GenesisResourceLimitException(413,'E2EE_MEMBERSHIP_RECEIPT_TOO_LARGE');
        $ref=['index'=>$index,'kind'=>$kind,'count'=>count($page['items']),'pageHash'=>genesisMembershipAtomicDigest($page)];
        $db->prepare('INSERT INTO e2ee_membership_atomic_receipt_pages(actor_id,intent_id,page_index,kind,item_count,page_hash,payload_json) VALUES(?,?,?,?,?,?,?)')
            ->execute([$actor,$intent,$index,$kind,$ref['count'],$ref['pageHash'],genesisE2eeJson($page)]);$refs[]=$ref;$offset+=$size;$size=min(200,count($items)-$offset);
    }
}
/** One atomic writer covers products, exact ACL rows, invitation/projection
 * revocations, every owner's rotation and the immutable paged receipt. A lost
 * response can only return this same result for the same saved authorization. */
function genesisMembershipAtomicCommit(string $actor,array $input,string $sessionBinding):array
{
    genesisE2eeExactFields($input,['intentId','planHash','batchHash','authorization']);$intent=genesisE2eeIdentifier($input['intentId']);$hash=$input['planHash'];$batch=$input['batchHash'];genesisE2eeDecode($hash,32);genesisE2eeDecode($batch,32);
    $payload=['intentId'=>$intent,'planHash'=>$hash,'batchHash'=>$batch];$db=genesisDb();genesisBeginWriteTransaction($db);
    try{
        // Historical anchors are permitted only for returning the exact prior
        // receipt. The signer must still be a current non-revoked personal owner.
        $authorized=genesisMembershipAtomicAuthorization($db,$actor,$input['authorization'],'membership-atomic-commit',$payload,false);
        $stored=genesisMembershipAtomicStoredPlan($db,$actor,$intent,$hash,$authorized['scope']['scope_id']);$requestHash=genesisMembershipAtomicDigest(['payload'=>$payload,'authorization'=>$input['authorization']]);
        if($stored['state']==='committed'){
            if(!is_string($stored['commit_hash'])||!hash_equals($stored['commit_hash'],$requestHash)||$stored['batch_hash']!==$batch)throw new DomainException('E2EE_IDEMPOTENCY_CONFLICT');
            $result=json_decode($stored['result_json'],true,64,JSON_THROW_ON_ERROR);$db->commit();return $result;
        }
        genesisMembershipAtomicNotCancelled($db,$actor,$intent);if($stored['state']!=='staged')throw new DomainException('E2EE_MEMBERSHIP_PLAN_LOCKED');
        genesisMembershipAtomicAuthorization($db,$actor,$input['authorization'],'membership-atomic-commit',$payload);
        $sealed=genesisE2eeRow($db,'SELECT * FROM e2ee_membership_atomic_packet_manifests WHERE actor_id=? AND intent_id=?',[$actor,$intent]);
        if(!$sealed||$sealed['plan_hash']!==$hash||$sealed['batch_hash']!==$batch)throw new DomainException('E2EE_MEMBERSHIP_PACKET_MANIFEST_REQUIRED');
        $plan=genesisMembershipAtomicPlan(json_decode($stored['manifest_json'],true,64,JSON_THROW_ON_ERROR));$refs=genesisMembershipAtomicRefs(json_decode($sealed['manifest_json'],true,64,JSON_THROW_ON_ERROR),true);
        if(genesisMembershipAtomicBatchHash($plan,$refs)!==$batch)throw new DomainException('E2EE_CONTEXT_MISMATCH');
        $packetChangeHash=null;
        $prepared=genesisMembershipAtomicPreflight($db,$actor,$plan);$rotations=[];$products=[];$templateConsents=[];$templateReplacements=[];
        foreach(genesisMembershipAtomicReadPages($db,$actor,$intent,'packets',$refs)as $pageIndex=>$page)foreach($page['items'] as $itemIndex=>$packet){
            if($page['kind']==='template-replacements'){
                if(count($templateReplacements)>=10000)throw new GenesisResourceLimitException(413,'E2EE_MEMBERSHIP_SNAPSHOT_TOO_LARGE');
                $templateReplacements[]=$packet;
                continue;
            }
            if($page['kind']==='template-consents'){
                $id=genesisE2eeCommand($packet['command'])['scopeId'];
                if(isset($templateConsents[$id]))throw new DomainException('E2EE_TEMPLATE_OWNER_CONSENT_INCOMPLETE');
                $templateConsents[$id]=$packet;
                continue;
            }
            $command=genesisE2eeCommand($packet['command']);$id=$command['scopeId'];
            $declaredHash=$command['payload']['membershipHash']??null;
            genesisE2eeDecode($declaredHash,32);$packetChangeHash??=$declaredHash;
            if($page['kind']==='rotation-packets'){
                if(isset($rotations[$id]))throw new DomainException('E2EE_MEMBERSHIP_ROTATION_INCOMPLETE');
                if($declaredHash!==$packetChangeHash)throw new DomainException('E2EE_CONTEXT_MISMATCH');
                if(isset($prepared['scopes'][$id]))genesisMembershipAtomicPacket($db,$prepared['scopes'][$id],$packet,'rotate-membership',$packetChangeHash);
                $rotations[$id]=[$pageIndex,$itemIndex];
            }else{
                if(!isset($prepared['scopes'][$id]))throw new DomainException('E2EE_MEMBERSHIP_ROTATION_INCOMPLETE');
                $checked=genesisMembershipAtomicPacket($db,$prepared['scopes'][$id],$packet,'product-commit-bound',$packetChangeHash);
                $p=genesisE2eeExactFields($command['payload'],['intentId','membershipHash','operations']);$key=$id."\0".$p['intentId'];
                if(isset($products[$key])||!isset($prepared['products'][$key])||!hash_equals(genesisMembershipAtomicDigest($p['operations']),genesisMembershipAtomicDigest($prepared['products'][$key]['operations'])))throw new DomainException('E2EE_MEMBERSHIP_EFFECTS_INCOMPLETE');
                $products[$key]=['page'=>$pageIndex,'index'=>$itemIndex,'actorId'=>$checked['actorId']];
            }
        }
        if(array_diff_key($prepared['scopes'],$rotations)||count($products)!==count($prepared['products']))
            throw new DomainException('E2EE_MEMBERSHIP_ROTATION_INCOMPLETE');
        $loadPacket=static function(int $pageIndex,int $itemIndex)use($db,$actor,$intent,$refs):array{
            $row=genesisE2eeRow($db,"SELECT payload_json FROM e2ee_membership_atomic_pages WHERE actor_id=? AND intent_id=? AND phase='packets' AND page_index=?",[$actor,$intent,$pageIndex]);
            if(!$row)throw new DomainException('E2EE_MEMBERSHIP_PAGE_INCOMPLETE');$page=genesisMembershipAtomicPage(json_decode($row['payload_json'],true,64,JSON_THROW_ON_ERROR));
            if(!hash_equals(genesisMembershipAtomicDigest(genesisMembershipAtomicPageRef($pageIndex,$page)),genesisMembershipAtomicDigest($refs[$pageIndex]))||!isset($page['items'][$itemIndex]))throw new DomainException('E2EE_CONTEXT_MISMATCH');return $page['items'][$itemIndex];
        };
        $scopes=$prepared['scopes'];$review=null;
        $changeHash=genesisMembershipAtomicChangeHash($plan);
        if($templateConsents||$templateReplacements){
            if(!$templateConsents)throw new DomainException('E2EE_TEMPLATE_OWNER_CONSENT_INCOMPLETE');
            if(!$templateReplacements){
                genesisMembershipAtomicCheckStagedTemplateConsents($db,$actor,$plan,$prepared['aclRows'],array_values($templateConsents));
                throw new DomainException('E2EE_TEMPLATE_REKEY_REQUIRED');
            }
            $review=genesisMembershipAtomicVerifyTemplateReplacements($db,$actor,$plan,$prepared['aclRows'],array_values($templateConsents),$templateReplacements);
            $changeHash=genesisMembershipAtomicChangeHash($plan,$review['fingerprint']);
            if($packetChangeHash!==$changeHash)throw new DomainException('E2EE_MEMBERSHIP_REVIEW_MISMATCH');
            genesisMembershipAtomicVerifyTemplateRotations($db,$scopes,$review['libraries'],$rotations,$changeHash,$loadPacket);
            $scopes+=$review['libraries'];
        }else{
            if(count($rotations)!==count($scopes))throw new DomainException('E2EE_MEMBERSHIP_ROTATION_INCOMPLETE');
            if($packetChangeHash!==$changeHash)throw new DomainException('E2EE_CONTEXT_MISMATCH');
        }
        $receiptRefs=[];$productResults=[];
        foreach($products as $row){$packet=$loadPacket($row['page'],$row['index']);$result=genesisE2eeExecuteLocked($row['actorId'],$packet,$sessionBinding,$changeHash);
            $productResults[]=['scopeId'=>$packet['command']['scopeId'],'intentId'=>$packet['command']['payload']['intentId'],'actorId'=>$row['actorId'],'result'=>$result];
            if(count($productResults)===200){genesisMembershipAtomicStoreReceiptPages($db,$actor,$intent,'products',$productResults,$receiptRefs);$productResults=[];}
        }
        genesisMembershipAtomicStoreReceiptPages($db,$actor,$intent,'products',$productResults,$receiptRefs);
        if($review!==null)genesisMembershipAtomicPublishTemplateReplacements($db,$review['libraries'],$templateReplacements);
        genesisE2eeApplyAclRows($db,$prepared['aclRows'],reviewedTemplateChanges:$review['changes']??null);
        foreach($prepared['effects']['revokeInvitations'] as $row)genesisSharedRevokeInvitationsByMember($row['userId'],$row['kind']==='project'?$row['resourceId']:null,$row['kind']==='space'?$row['resourceId']:null);
        foreach($prepared['effects']['clearAssignments'] as $row){
            // Technical routing IDs only; never rewrite a retired plaintext task
            // or invoke a provider. New private bodies were committed above.
            $db->prepare('DELETE FROM shared_google_projection_links WHERE user_id=? AND task_id IN (SELECT id FROM shared_tasks WHERE project_id=?)')->execute([$row['userId'],$row['projectId']]);
        }
        $scopeResults=[];foreach($scopes as $id=>$scope){$coordinate=$rotations[$id];$packet=$loadPacket($coordinate[0],$coordinate[1]);$result=genesisE2eeExecuteLocked($scope['owner_id'],$packet,$sessionBinding,$changeHash);
            $scopeResults[]=['scopeId'=>$id,'ownerId'=>$scope['owner_id'],'result'=>$result];if(count($scopeResults)===200){genesisMembershipAtomicStoreReceiptPages($db,$actor,$intent,'scopes',$scopeResults,$receiptRefs);$scopeResults=[];}
        }
        if($review!==null){
            $rosters=genesisE2eeTemplateMembershipRosters($db,$prepared['aclRows']);
            foreach($review['changes'] as $id=>$change)if(($rosters[$id]??null)!==$change['after'])
                throw new DomainException('E2EE_MEMBERSHIP_STALE');
        }
        genesisMembershipAtomicStoreReceiptPages($db,$actor,$intent,'scopes',$scopeResults,$receiptRefs);
        if($prepared['operation']['kind']==='invitation-admit'){require_once __DIR__.'/e2ee-invitation-responses.php';genesisE2eeInvitationAdmissionCommit($db,$prepared['operation']);}
        $result=['format'=>'genesis-membership-atomic-receipt-v2','actorId'=>$actor,'intentId'=>$intent,'planHash'=>$hash,'batchHash'=>$batch,'changeHash'=>$changeHash,'pages'=>$receiptRefs,'signInRequired'=>true];
        $db->prepare("UPDATE e2ee_membership_atomic_plans SET state='committed',batch_hash=?,commit_hash=?,result_json=?,updated_at=? WHERE actor_id=? AND intent_id=? AND state='staged'")
            ->execute([$batch,$requestHash,genesisE2eeJson($result),genesisNow(),$actor,$intent]);$db->commit();return $result;
    }catch(Throwable $error){if($db->inTransaction())$db->rollBack();throw $error;}
}
/** Read a known immutable outcome with a live non-revoked personal device.
 * A historical read signature never applies or renews the original operation. */
function genesisMembershipAtomicReceipt(string $actor,array $input,bool $page=false):array
{
    genesisE2eeExactFields($input,['intentId','planHash','batchHash',...($page?['index']:[]),'authorization']);$intent=genesisE2eeIdentifier($input['intentId']);$hash=$input['planHash'];$batch=$input['batchHash'];genesisE2eeDecode($hash,32);genesisE2eeDecode($batch,32);
    $payload=['intentId'=>$intent,'planHash'=>$hash,'batchHash'=>$batch];if($page){$index=genesisMembershipAtomicInteger($input['index']);if($index>=10000)throw new InvalidArgumentException('E2EE_MEMBERSHIP_RECEIPT_INVALID');$payload['index']=$index;}
    $db=genesisDb();$db->beginTransaction();
    try{
        $authorized=genesisMembershipAtomicAuthorization($db,$actor,$input['authorization'],$page?'membership-atomic-receipt-page':'membership-atomic-receipt',$payload,false);
        $stored=genesisMembershipAtomicStoredPlan($db,$actor,$intent,$hash,$authorized['scope']['scope_id']);
        if($stored['state']!=='committed')throw new DomainException('E2EE_MEMBERSHIP_OUTCOME_REVIEW_REQUIRED');if($stored['batch_hash']!==$batch)throw new DomainException('E2EE_IDEMPOTENCY_CONFLICT');
        $header=json_decode($stored['result_json'],true,64,JSON_THROW_ON_ERROR);
        if(!$page){$db->commit();return $header;}
        $row=genesisE2eeRow($db,'SELECT * FROM e2ee_membership_atomic_receipt_pages WHERE actor_id=? AND intent_id=? AND page_index=?',[$actor,$intent,$index]);
        if(!$row||!isset($header['pages'][$index]))throw new DomainException('E2EE_MEMBERSHIP_RECEIPT_INCOMPLETE');
        $body=json_decode($row['payload_json'],true,64,JSON_THROW_ON_ERROR);genesisE2eeExactFields($body,['format','kind','items']);
        if($body['format']!=='genesis-membership-receipt-page-v2'||$body['kind']!==$row['kind']||!is_array($body['items'])||!array_is_list($body['items']))throw new DomainException('E2EE_MEMBERSHIP_RECEIPT_INVALID');
        genesisMembershipAtomicReceiptPage($body['kind'],$body['items']);$ref=['index'=>$index,'kind'=>$body['kind'],'count'=>count($body['items']),'pageHash'=>genesisMembershipAtomicDigest($body)];
        if($row['page_hash']!==$ref['pageHash']||(int)$row['item_count']!==$ref['count']||!hash_equals(genesisMembershipAtomicDigest($ref),genesisMembershipAtomicDigest($header['pages'][$index])))throw new DomainException('E2EE_CONTEXT_MISMATCH');
        $db->commit();return ['intentId'=>$intent,'planHash'=>$hash,'batchHash'=>$batch,'index'=>$index,'page'=>$body];
    }catch(Throwable $error){if($db->inTransaction())$db->rollBack();throw $error;}
}
