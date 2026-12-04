<?php
declare(strict_types=1);
require_once __DIR__.'/e2ee-product-graph.php';

const GENESIS_E2EE_PRODUCT_KINDS=['project','space','task','comment','project-comment','status','category','label','mindmap','file','workflow','review-policy','planning','sprint','series','series-instance','automation','automation-run','template','custom-field','custom-field-value','view','history','trash','import'];
/** Live authorization/profile metadata only. Private titles, task bodies,
 * custom-field definitions, file names and policy documents are never projected
 * through this read. It is a display context, not a device/group trust grant. */
function genesisE2eeProductContext(PDO $db,string $actor,array $scope):array
{
    genesisSharedRequireEnabled($actor);if(!in_array($scope['kind'],['project','space'],true)||$scope['state']!=='active')throw new DomainException('E2EE_NOT_ACTIVE');
    $project=$scope['kind']==='project'?genesisSharedProjectAccess($scope['resource_id'],$actor,'read',true):null;
    $spaceId=$project?$project['space_id']:$scope['resource_id'];$space=genesisSharedSpaceAccess($spaceId,$actor);
    $permissions=$project?$project['permissions']:genesisSharedPermissions($space['member_role'],$space['permissions_json'],(int)$space['can_organize_tasks']===1,null,(bool)$space['project_access_restricted']);
    if($project){$q=$db->prepare('SELECT m.user_id AS userId,m.role,sm.role AS spaceRole,sm.permissions_json,sm.can_organize_tasks,sm.project_access_restricted,u.display_name AS displayName FROM shared_project_members m JOIN shared_space_members sm ON sm.user_id=m.user_id AND sm.space_id=? JOIN users u ON u.id=m.user_id WHERE m.project_id=? ORDER BY m.user_id LIMIT 201');$q->execute([$spaceId,$scope['resource_id']]);}
    else{$q=$db->prepare('SELECT m.user_id AS userId,m.role,m.role AS spaceRole,m.permissions_json,m.can_organize_tasks,m.project_access_restricted,m.member_category_id AS categoryId,u.display_name AS displayName FROM shared_space_members m JOIN users u ON u.id=m.user_id WHERE m.space_id=? ORDER BY m.user_id LIMIT 201');$q->execute([$spaceId]);}
    $members=$q->fetchAll();$q->closeCursor();if(count($members)>200)throw new GenesisResourceLimitException(413,'E2EE_PRODUCT_CONTEXT_TOO_LARGE');
    foreach($members as &$member){$member['permissions']=genesisSharedPermissions($member['spaceRole'],$member['permissions_json'],(int)$member['can_organize_tasks']===1,$project?$member['role']:null,(bool)$member['project_access_restricted']);$member['canOrganizeTasks']=(int)$member['can_organize_tasks'];unset($member['permissions_json'],$member['can_organize_tasks'],$member['project_access_restricted']);}unset($member);
    $invitations=[];
    if($permissions['inviteMembers']){
        $table=$project?'shared_invitations':'shared_space_invitations';$column=$project?'project_id':'space_id';
        $q=$db->prepare('SELECT id,email,role,expires_at AS expiresAt FROM '.$table.' WHERE '.$column.'=? AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at>? ORDER BY id LIMIT 101');$q->execute([$scope['resource_id'],genesisNow()]);$invitations=$q->fetchAll();$q->closeCursor();
        if(count($invitations)>100)throw new GenesisResourceLimitException(413,'E2EE_PRODUCT_CONTEXT_TOO_LARGE');
    }
    return ['ownerId'=>$scope['owner_id'],'spaceId'=>$spaceId,'role'=>$project?$project['member_role']:$space['member_role'],'spaceRole'=>$space['member_role'],'permissions'=>$permissions,'members'=>$members,'invitations'=>$invitations];
}

/** The private catalogue uses these technical denials to retain source-project ACLs. */
function genesisE2eeProductTemplateAccess(PDO $db,string $actor,array $scope):array
{
    genesisSharedRequireEnabled($actor);
    if($scope['kind']!=='project'||$scope['state']!=='active')throw new DomainException('E2EE_SCOPE_FORBIDDEN');
    $project=genesisSharedProjectAccess($scope['resource_id'],$actor,'read',true);
    $query=$db->prepare("SELECT DISTINCT t.id
        FROM shared_templates t JOIN shared_template_sources r ON r.template_id=t.id
        WHERE t.project_id=? AND t.space_id=? AND NOT EXISTS(
            SELECT 1 FROM shared_projects p
            JOIN shared_project_members pm ON pm.project_id=p.id AND pm.user_id=?
            JOIN shared_space_members sm ON sm.space_id=p.space_id AND sm.user_id=pm.user_id
            WHERE p.id=r.project_id AND NOT EXISTS(
                SELECT 1 FROM shared_trash tr WHERE tr.kind='project' AND tr.object_id=p.id)
        ) ORDER BY t.id LIMIT 10001");
    $query->execute([$scope['resource_id'],$project['space_id'],$actor]);
    $blocked=$query->fetchAll(PDO::FETCH_COLUMN);
    if(count($blocked)>10000)throw new GenesisResourceLimitException(413,'E2EE_PRODUCT_CONTEXT_TOO_LARGE');
    return ['spaceId'=>$project['space_id'],'blockedTemplateIds'=>$blocked];
}

/** A signed template read binds the exact authorized sources without returning the template body. */
function genesisE2eeProductTemplateSources(PDO $db,string $actor,array $scope,string $templateId):array
{
    if ($scope['kind'] !== 'project') throw new DomainException('E2EE_SCOPE_FORBIDDEN');
    require_once __DIR__.'/shared-templates.php';
    require_once __DIR__.'/e2ee-commands.php';
    $libraryId=$scope['resource_id'];
    $query=$db->prepare('SELECT id FROM shared_templates WHERE id=? AND project_id=?');
    $query->execute([$templateId,$libraryId]);
    $exists=$query->fetchColumn()!==false;
    $query->closeCursor();
    if (!$exists) throw new DomainException('E2EE_PRODUCT_ENTITY_MISSING');

    $authorized=genesisSharedTemplateAccess($actor,$templateId,false,true);
    $sourceProjects=genesisE2eeProductIds($authorized['source_project_ids'],50);
    return ['projectId'=>$libraryId,'spaceId'=>$authorized['space_id'],'templateId'=>$templateId,
        'sourceProjectIds'=>$sourceProjects];
}

/** Read the catalogue provenance in one ACL snapshot, without loading legacy template content. */
function genesisE2eeProductTemplateSourcesBatch(PDO $db, string $actor, array $scope, mixed $templateIds): array
{
    if ($scope['kind'] !== 'project' || $scope['state'] !== 'active') throw new DomainException('E2EE_SCOPE_FORBIDDEN');
    return genesisE2eeAuthorizedTemplateSources($db, $actor, $scope['resource_id'], $templateIds);
}

function genesisE2eeAuthorizedTemplateSources(PDO $db, string $actor, string $projectId, mixed $templateIds): array
{
    require_once __DIR__.'/e2ee-commands.php';
    $ids = genesisE2eeProductIds($templateIds, 500);
    if (!$ids) throw new InvalidArgumentException('E2EE_PRODUCT_METADATA_INVALID');
    genesisSharedRequireEnabled($actor);
    $project = genesisSharedProjectAccess($projectId, $actor, 'read', true);
    $spaceId = $project['space_id'];
    $placeholders = implode(',', array_fill(0, count($ids), '?'));
    $query = $db->prepare("SELECT t.id, s.project_id, sm.user_id AS source_member
        FROM shared_templates t
        LEFT JOIN shared_template_sources s ON s.template_id = t.id
        LEFT JOIN shared_projects p ON p.id = s.project_id AND NOT EXISTS (
            SELECT 1 FROM shared_trash tr WHERE tr.kind = 'project' AND tr.object_id = p.id)
        LEFT JOIN shared_project_members pm ON pm.project_id = p.id AND pm.user_id = ?
        LEFT JOIN shared_space_members sm ON sm.space_id = p.space_id AND sm.user_id = pm.user_id
        WHERE t.project_id = ? AND t.space_id = ? AND t.id IN ($placeholders)
        ORDER BY t.id, s.project_id");
    $query->execute([$actor, $projectId, $spaceId, ...$ids]);
    $sources = [];
    try {
        while ($row = $query->fetch()) {
            $id = $row['id'];
            $sources[$id] ??= [];
            if ($row['project_id'] === null) continue;
            if ($row['source_member'] !== $actor) throw new GenesisSharedAccessException('TEMPLATE_SOURCE_SCOPE_UNAVAILABLE', 403);
            if (count($sources[$id]) >= 50) throw new InvalidArgumentException('E2EE_PRODUCT_METADATA_INVALID');
            $sources[$id][] = genesisE2eeIdentifier($row['project_id']);
        }
    } finally {
        $query->closeCursor();
    }
    $result = [];
    foreach ($ids as $id) {
        if (!array_key_exists($id, $sources)) throw new DomainException('E2EE_PRODUCT_ENTITY_MISSING');
        $result[] = ['projectId' => $projectId, 'spaceId' => $spaceId, 'templateId' => $id,
            'sourceProjectIds' => $sources[$id]];
    }
    return $result;
}

/** Owner review of source requirements. This read grants no migration lease and returns no template content. */
function genesisE2eeTemplateMigrationPreview(PDO $db, string $actor, array $scope, string $after): array
{
    if ($scope['kind'] !== 'project' || !in_array($scope['state'], ['preparing', 'uploading', 'verified'], true))
        throw new DomainException('E2EE_SCOPE_FORBIDDEN');
    genesisSharedRequireEnabled($actor);
    $projectId = $scope['resource_id'];
    $project = genesisSharedProjectAccess($projectId, $actor, 'owner', true);
    $query = $db->prepare('SELECT t.id FROM shared_templates t
        WHERE t.project_id = ? AND t.space_id = ? AND t.id > ? AND EXISTS (
            SELECT 1 FROM shared_template_sources s WHERE s.template_id = t.id AND s.project_id <> t.project_id)
        ORDER BY t.id LIMIT 51');
    $query->execute([$projectId, $project['space_id'], $after]);
    $ids = $query->fetchAll(PDO::FETCH_COLUMN);
    $query->closeCursor();
    $hasMore = count($ids) > 50;
    if ($hasMore) array_pop($ids);
    return ['projectId' => $projectId, 'spaceId' => $project['space_id'],
        'templates' => $ids ? genesisE2eeAuthorizedTemplateSources($db, $actor, $projectId, $ids) : [],
        'nextAfter' => $hasMore ? $ids[array_key_last($ids)] : null];
}

/** Pin each external project needed by this page to the current signed directory. */
function genesisE2eeTemplateMigrationCheckpoints(PDO $db, array $preview, array $device): array
{
    $sources = [];
    foreach ($preview['templates'] as $template) {
        foreach ($template['sourceProjectIds'] as $id) {
            if ($id !== $preview['projectId']) $sources[$id] = $id;
        }
    }
    ksort($sources, SORT_STRING);
    $checkpoints = [];
    foreach (array_chunk($sources, 200) as $ids) {
        $placeholders = implode(',', array_fill(0, count($ids), '?'));
        $query = $db->prepare("SELECT s.resource_id AS projectId, s.scope_id AS scopeId,
            s.directory_revision AS directoryRevision, s.checkpoint_hash AS checkpointHash
            FROM e2ee_scopes s JOIN e2ee_devices d ON d.scope_id = s.scope_id
            WHERE s.kind = 'project' AND s.state = 'active' AND d.device_id = ? AND d.user_id = ?
                AND d.revoked = 0 AND d.signing_key = ? AND d.receiving_key = ?
                AND s.resource_id IN ($placeholders) ORDER BY s.resource_id");
        $query->execute([$device['device_id'], $device['user_id'], $device['signing_key'], $device['receiving_key'], ...$ids]);
        $rows = $query->fetchAll();
        $query->closeCursor();
        if (count($rows) !== count($ids)) {
            throw new GenesisResourceLimitException(409, 'E2EE_TEMPLATE_KEY_UNAVAILABLE');
        }
        foreach ($rows as $row) {
            $row['directoryRevision'] = (int)$row['directoryRevision'];
            $checkpoints[] = $row;
        }
    }
    return $checkpoints;
}

/** Bind the reviewed pages to one library directory and one device in a single database snapshot. */
function genesisE2eeTemplateMigrationReview(PDO $db, string $actor, array $scope, array $device): array
{
    if (!$db->inTransaction()) throw new LogicException('E2EE_TRANSACTION_CONTEXT_INVALID');
    $digest = hash_init('sha256');
    $append = static function (array $value) use ($digest): void {
        $bytes = genesisE2eeCanonical($value);
        hash_update($digest, pack('N', strlen($bytes)) . $bytes);
    };
    $append(['format' => 'genesis-template-migration-review-v1', 'scopeId' => $scope['scope_id'],
        'checkpointHash' => $scope['checkpoint_hash'], 'directoryRevision' => (int)$scope['directory_revision'],
        'deviceId' => $device['device_id']]);
    $after = '';
    $count = 0;
    $sources = [];
    do {
        $page = genesisE2eeTemplateMigrationPreview($db, $actor, $scope, $after);
        $count += count($page['templates']);
        if ($count > 10000) throw new GenesisResourceLimitException(413, 'E2EE_PRODUCT_CONTEXT_TOO_LARGE');
        $page['sourceCheckpoints'] = genesisE2eeTemplateMigrationCheckpoints($db, $page, $device);
        foreach ($page['sourceCheckpoints'] as $entry) $sources[$entry['scopeId']] = $entry;
        $append($page);
        $after = $page['nextAfter'];
    } while ($after !== null);
    ksort($sources, SORT_STRING);
    return ['reviewHash' => rtrim(strtr(base64_encode(hash_final($digest, true)), '+/', '-_'), '='),
        'sources' => array_values($sources)];
}

/** An opaque source revision for an already verified review in the same writer transaction. */
function genesisE2eeReviewedTemplateSourceHash(PDO $db, array $scope, string $reviewHash): string
{
    if (!$db->inTransaction() || $scope['kind'] !== 'project') throw new LogicException('E2EE_TRANSACTION_CONTEXT_INVALID');
    $bound = genesisE2eeCanonical(['format' => 'genesis-template-migration-source-v1',
        'scopeId' => $scope['scope_id'], 'reviewHash' => $reviewHash,
        'legacySourceHash' => genesisE2eeLegacyInventoryHash($db, $scope)]);
    $digest = hash_hmac('sha256', $bound, (string)genesisConfig()['crypto_key'], true);
    return rtrim(strtr(base64_encode($digest), '+/', '-_'), '=');
}

function genesisE2eeProductDomain(string $kind): string
{
    return match($kind){'comment','project-comment'=>'shared-comment','mindmap'=>'mindmap','file'=>'attachment',default=>'shared-project'};
}
function genesisE2eeProductIds(mixed $value,int $maximum=200): array
{
    if(!is_array($value)||!array_is_list($value)||count($value)>$maximum||count(array_unique($value,SORT_REGULAR))!==count($value))throw new InvalidArgumentException('E2EE_PRODUCT_METADATA_INVALID');
    foreach($value as $id)genesisE2eeIdentifier($id);return$value;
}
function genesisE2eeProductMetadata(string $kind,mixed $input): array
{
    $project=$kind==='project'&&is_array($input)&&($input['protocol']??null)===2;
    $automation=$kind==='automation'&&is_array($input)&&($input['protocol']??null)===2;$run=$kind==='automation-run';$instance=false;
    $fields=$project?['protocol','spaceId','parentProjectId','projectCategoryId','boardStatusId','projectType','layout','isInbox','archived']:
        ($automation?['protocol','ownerId']:($run?['protocol','ruleId','ruleRevision','executorId','triggerKey']:(match($kind){'task'=>['protocol','statusId','completed','approverIds','dependsOnIds','presentFields'],'workflow'=>['protocol','enabled','statuses','transitions'],default=>['protocol']})));
    $value=genesisE2eeExactFields($input,$fields);if($value['protocol']!==($project||$automation||$run||$instance?2:1))throw new InvalidArgumentException('E2EE_PRODUCT_METADATA_INVALID');
    if($automation)genesisE2eeIdentifier($value['ownerId']);
    if($run){foreach(['ruleId','executorId','triggerKey'] as $key)genesisE2eeIdentifier($value[$key]);genesisE2eeInteger($value['ruleRevision'],1);}
    if($project){
        genesisE2eeIdentifier($value['spaceId']);foreach(['parentProjectId','projectCategoryId','boardStatusId'] as $key)if($value[$key]!==null)genesisE2eeIdentifier($value[$key]);
        if(!in_array($value['projectType'],['project','task-list'],true)||!in_array($value['layout'],['list','board'],true)||!is_bool($value['isInbox'])||!is_bool($value['archived'])
          ||$value['boardStatusId']!==null&&$value['parentProjectId']===null||$value['projectType']==='task-list'&&($value['parentProjectId']===null||$value['projectCategoryId']!==null)
          ||$value['isInbox']&&($value['parentProjectId']!==null||$value['projectType']!=='project'||$value['projectCategoryId']!==null))throw new InvalidArgumentException('E2EE_PRODUCT_METADATA_INVALID');
    }
    if($kind==='task'){
        if($value['statusId']!==null)genesisE2eeIdentifier($value['statusId']);if(!is_bool($value['completed']))throw new InvalidArgumentException('E2EE_PRODUCT_METADATA_INVALID');
        genesisE2eeProductIds($value['approverIds']);genesisE2eeProductIds($value['dependsOnIds'],1000);genesisE2eeProductIds($value['presentFields'],512);
    }
    if($kind==='workflow'){
        if(!is_bool($value['enabled'])||!is_array($value['statuses'])||!array_is_list($value['statuses'])||count($value['statuses'])>200
            ||!is_array($value['transitions'])||!array_is_list($value['transitions'])||count($value['transitions'])>10000)throw new InvalidArgumentException('E2EE_PRODUCT_METADATA_INVALID');
        $ids=[];foreach($value['statuses'] as $row){genesisE2eeExactFields($row,['statusId','wipLimit','requiredFields']);$id=genesisE2eeIdentifier($row['statusId']);
            if(isset($ids[$id])||$row['wipLimit']!==null&&(genesisE2eeInteger($row['wipLimit'],1)>100000))throw new InvalidArgumentException('E2EE_PRODUCT_METADATA_INVALID');$ids[$id]=true;genesisE2eeProductIds($row['requiredFields']);}
        foreach($value['transitions'] as $row){genesisE2eeExactFields($row,['fromStatusId','toStatusId','roles']);
            if($row['fromStatusId']!==null&&!isset($ids[$row['fromStatusId']])||!isset($ids[$row['toStatusId']]))throw new InvalidArgumentException('E2EE_PRODUCT_METADATA_INVALID');
            $roles=genesisE2eeProductIds($row['roles'],5);if(!$roles||array_diff($roles,['owner','manager','member','commenter','viewer']))throw new InvalidArgumentException('E2EE_PRODUCT_METADATA_INVALID');}
    }return$value;
}
function genesisE2eeProductRow(PDO $db,array $scope,string $id): array|false
{
    return genesisE2eeRow($db,'SELECT * FROM e2ee_product_entities WHERE scope_id=? AND generation=? AND entity_id=?',[$scope['scope_id'],$scope['generation'],$id]);
}
function genesisE2eeProductPublic(array $row): array
{
    return ['entityId'=>$row['entity_id'],'kind'=>$row['kind'],'revision'=>(int)$row['revision'],'domain'=>$row['domain'],'objectId'=>$row['object_id'],'payloadHash'=>$row['payload_hash'],
        'parentId'=>$row['parent_id'],'authorId'=>$row['author_id'],'deleted'=>(bool)$row['deleted'],'metadata'=>json_decode($row['metadata_json'],true,32,JSON_THROW_ON_ERROR),'updatedAt'=>$row['updated_at']];
}
function genesisE2eeProductIndex(PDO $db,array $scope,array $payload): array
{
    genesisE2eeExactFields($payload,['after','limit']);$after=$payload['after'];if($after!=='')genesisE2eeIdentifier($after);$limit=genesisE2eeInteger($payload['limit'],1);if($limit>50)throw new InvalidArgumentException('E2EE_INVALID_LIMIT');
    $q=$db->prepare('SELECT * FROM e2ee_product_entities WHERE scope_id=? AND generation=? AND entity_id>? ORDER BY entity_id LIMIT ?');
    $q->bindValue(1,$scope['scope_id']);$q->bindValue(2,(int)$scope['generation'],PDO::PARAM_INT);$q->bindValue(3,$after);$q->bindValue(4,$limit,PDO::PARAM_INT);$q->execute();$rows=[];$usage=0;
    $consume=static function(int $amount)use(&$usage):void{$usage+=$amount;if($usage>4*1024*1024)throw new GenesisResourceLimitException(413,'E2EE_PRODUCT_PAGE_TOO_LARGE');};
    try{while($row=$q->fetch()){$consume(strlen(genesisE2eeJson($row)));$rows[]=$row;}}finally{$q->closeCursor();}
    return genesisE2eeProductProofRows($db,$scope,$rows);
}
function genesisE2eeProductProofRows(PDO $db,array $scope,array $rows): array
{
    require_once __DIR__.'/e2ee-product-bootstrap.php';$bootstrap=genesisE2eeProductBootstrapReady($db,$scope);$usage=0;
    $consume=static function(int $amount)use(&$usage):void{$usage+=$amount;if($usage>4*1024*1024)throw new GenesisResourceLimitException(413,'E2EE_PRODUCT_PAGE_TOO_LARGE');};
    foreach($rows as $row)$consume(strlen(genesisE2eeJson($row)));
    $entities=array_map('genesisE2eeProductPublic',$rows);$proposals=[];$attestations=[];$proofs=[];$heads=[];
    $proof=static function(string $raw)use(&$proofs,$consume):string{if(strlen($raw)>4*1024*1024)throw new GenesisResourceLimitException(413,'E2EE_PRODUCT_PAGE_TOO_LARGE');
        $packet=json_decode($raw,true,512,JSON_THROW_ON_ERROR);$hash=genesisE2eeCommandHash($packet['command']);if(!isset($proofs[$hash])){$consume(strlen($raw)+100);$proofs[$hash]=['proofHash'=>$hash,'packet'=>$raw];}return$hash;};
    $bootstrapProof=$proof($bootstrap['commit_packet']);
    foreach($rows as $row){
        $history=genesisE2eeRow($db,'SELECT signed_command FROM e2ee_product_history WHERE scope_id=? AND generation=? AND entity_id=? AND revision=?',[$scope['scope_id'],$scope['generation'],$row['entity_id'],$row['revision']]);
        if(!$history)throw new DomainException('E2EE_PRODUCT_HISTORY_MISSING');$heads[]=['entityId'=>$row['entity_id'],'revision'=>(int)$row['revision'],'proofHash'=>$proof($history['signed_command'])];
        $p=$db->prepare('SELECT proposal_id AS proposalId,entity_id AS entityId,base_revision AS baseRevision,object_id AS objectId,payload_hash AS payloadHash,metadata_json AS metadataJson,signed_command AS signedCommand,actor_id AS actorId,created_at AS createdAt FROM e2ee_product_proposals WHERE scope_id=? AND generation=? AND entity_id=? AND (base_revision=? OR (base_revision=? AND object_id=? AND payload_hash=?)) ORDER BY proposal_id LIMIT 201');
        $p->execute([$scope['scope_id'],$scope['generation'],$row['entity_id'],$row['revision'],(int)$row['revision']-1,$row['object_id'],$row['payload_hash']]);$count=0;
        try{while($item=$p->fetch()){if(++$count>200)throw new GenesisResourceLimitException(413,'E2EE_PRODUCT_PROPOSAL_LIMIT');$item['proofHash']=$proof($item['signedCommand']);unset($item['signedCommand']);$consume(strlen(genesisE2eeJson($item)));$item['baseRevision']=(int)$item['baseRevision'];$proposals[]=$item;
            $a=$db->prepare('SELECT proposal_id AS proposalId,user_id AS userId,device_id AS deviceId,payload_hash AS payloadHash,signed_command AS signedCommand,created_at AS createdAt FROM e2ee_product_attestations WHERE scope_id=? AND generation=? AND proposal_id=? ORDER BY user_id');
            $a->execute([$scope['scope_id'],$scope['generation'],$item['proposalId']]);try{while($approval=$a->fetch()){$approval['proofHash']=$proof($approval['signedCommand']);unset($approval['signedCommand']);$consume(strlen(genesisE2eeJson($approval)));$attestations[]=$approval;}}finally{$a->closeCursor();}
        }}finally{$p->closeCursor();}
    }
    return ['entities'=>$entities,'heads'=>$heads,'proofs'=>array_values($proofs),'proposals'=>$proposals,'attestations'=>$attestations,'bootstrapProofHash'=>$bootstrapProof,'checkpointHash'=>$scope['checkpoint_hash'],'directoryRevision'=>(int)$scope['directory_revision']];
}
/** Immutable user-visible history. Every row carries the same independently
 * verifiable bootstrap/command/approval proofs as a current index head. Reading
 * history never changes the live index or replays an old mutation. */
function genesisE2eeProductHistory(PDO $db,array $scope,array $payload):array
{
    genesisE2eeExactFields($payload,['entityId','before','limit']);$id=genesisE2eeIdentifier($payload['entityId']);$before=genesisE2eeInteger($payload['before'],1);$limit=genesisE2eeInteger($payload['limit'],1);
    if($limit>10)throw new InvalidArgumentException('E2EE_INVALID_LIMIT');$entity=genesisE2eeProductRow($db,$scope,$id);if(!$entity)throw new DomainException('E2EE_PRODUCT_ENTITY_MISSING');
    $q=$db->prepare('SELECT * FROM e2ee_product_history WHERE scope_id=? AND generation=? AND entity_id=? AND revision<? ORDER BY revision DESC LIMIT ?');
    $q->bindValue(1,$scope['scope_id']);$q->bindValue(2,(int)$scope['generation'],PDO::PARAM_INT);$q->bindValue(3,$id);$q->bindValue(4,$before,PDO::PARAM_INT);$q->bindValue(5,$limit,PDO::PARAM_INT);$q->execute();$rows=$q->fetchAll();$q->closeCursor();$pages=[];$usage=0;
    foreach($rows as $history){
        $command=json_decode($history['signed_command'],true,512,JSON_THROW_ON_ERROR)['command'];$source=$command;$operation=null;
        if($command['action']==='product-approve'){
            $proposal=genesisE2eeRow($db,'SELECT signed_command FROM e2ee_product_proposals WHERE scope_id=? AND generation=? AND proposal_id=?',[$scope['scope_id'],$scope['generation'],$command['payload']['proposalId']]);
            if(!$proposal)throw new DomainException('E2EE_PRODUCT_HISTORY_MISSING');$source=json_decode($proposal['signed_command'],true,512,JSON_THROW_ON_ERROR)['command'];
        }
        $operations=match($source['action']){
            'product-bootstrap-stage'=>array_column($source['payload']['items'],'operation'),
            'membership-template-publication'=>[$source['payload']['operation']],
            default=>$source['payload']['operations']??[],
        };
        foreach($operations as $candidate)if(is_array($candidate)&&$candidate['entityId']===$id&&$candidate['expectedRevision']+1===(int)$history['revision']&&$candidate['objectId']===$history['object_id']&&$candidate['payloadHash']===$history['payload_hash']){
            if($operation!==null)throw new DomainException('E2EE_PRODUCT_HISTORY_MISSING');$operation=$candidate;
        }
        if($operation===null)throw new DomainException('E2EE_PRODUCT_HISTORY_MISSING');
        $row=$entity;$row['revision']=(int)$history['revision'];$row['domain']=$operation['domain'];$row['object_id']=$operation['objectId'];$row['payload_hash']=$operation['payloadHash'];$row['parent_id']=$operation['parentId'];$row['deleted']=$operation['action']==='delete'?1:0;$row['metadata_json']=genesisE2eeJson($operation['metadata']);$row['updated_at']=$history['created_at'];
        $page=genesisE2eeProductProofRows($db,$scope,[$row]);$usage+=strlen(genesisE2eeJson($page));if($usage>4*1024*1024)throw new GenesisResourceLimitException(413,'E2EE_PRODUCT_PAGE_TOO_LARGE');$pages[]=$page;
    }
    return ['pages'=>$pages,'checkpointHash'=>$scope['checkpoint_hash'],'directoryRevision'=>(int)$scope['directory_revision']];
}
/** No content field can enter this boundary. The staged signed version is
 * immutable; only an authorized transaction can make its reference active. */
function genesisE2eeProductReference(PDO $db,array $scope,array $operation): void
{
    if($operation['domain']!==genesisE2eeProductDomain($operation['kind'])||!is_string($operation['objectId'])||preg_match('/\Aproduct-version:[a-f0-9-]{36}\z/D',$operation['objectId'])!==1)throw new InvalidArgumentException('E2EE_PRODUCT_REFERENCE_INVALID');
    genesisE2eeDecode($operation['payloadHash'],32);$stored=genesisE2eeRow($db,'SELECT revision,payload_hash FROM e2ee_objects WHERE scope_id=? AND generation=? AND domain=? AND object_id=?',[$scope['scope_id'],$scope['generation'],$operation['domain'],$operation['objectId']]);
    if(!$stored||(int)$stored['revision']!==1||!hash_equals($stored['payload_hash'],$operation['payloadHash']))throw new DomainException('E2EE_OBJECT_REFERENCE_MISMATCH');
}
function genesisE2eeProductPermission(string $actor,array $scope,string $kind,string $action,array|false $old): array
{
    if(!in_array($scope['kind'],['project','space'],true)||$scope['state']!=='active')throw new DomainException('E2EE_NOT_ACTIVE');
    $permission=in_array($kind,['project','space','status','category','label','workflow','review-policy','planning','sprint','automation','template','custom-field','import'],true)?'manage':
        (in_array($kind,['comment','project-comment'],true)?'comment':'write');
    if($scope['kind']==='space'){genesisE2eeAccess($actor,'space',$scope['resource_id'],$permission);return ['member_role'=>'owner','permissions'=>['manageProjects'=>true,'editTasks'=>true,'organizeTasks'=>true,'comment'=>true]];}
    $project=genesisSharedProjectAccess($scope['resource_id'],$actor,$permission,true);
    if(in_array($kind,['series','series-instance'],true))genesisSharedProjectAccess($scope['resource_id'],$actor,'organize',true);
    if(in_array($kind,['comment','project-comment'],true)&&$old&&$old['author_id']!==$actor&&!$project['permissions']['manageProjects'])throw new GenesisResourceLimitException(403,'E2EE_PRODUCT_AUTHOR_REQUIRED');
    return$project;
}
function genesisE2eeProductTaskRules(PDO $db,string $actor,array $scope,array $operation,array|false $old,array $project,bool $bound=false): void
{
    $metadata=$operation['metadata'];$before=$old?json_decode($old['metadata_json'],true,32,JSON_THROW_ON_ERROR):null;
    $approvers=$metadata['approverIds'];$oldApprovers=$before['approverIds']??[];$left=$approvers;$right=$oldApprovers;sort($left,SORT_STRING);sort($right,SORT_STRING);
    if($left!==$right&&$old&&($old['author_id']!==$actor&&!$project['permissions']['manageProjects']||($before['completed']??false)))throw new GenesisResourceLimitException(403,'E2EE_PRODUCT_APPROVERS_FORBIDDEN');
    foreach($approvers as $user)genesisSharedProjectAccess($scope['resource_id'],$user,'read',true);
    foreach($metadata['dependsOnIds'] as $id){$other=genesisE2eeProductRow($db,$scope,$id);if($id===$operation['entityId']||!$other||$other['deleted']||$other['kind']!=='task')throw new DomainException('E2EE_PRODUCT_DEPENDENCY_INVALID');}
    // A fully owner-reviewed membership transaction may clear a private
    // assignee on an already completed task. It cannot change completion,
    // status, approvers, dependencies or any other declared present field.
    $maintenance=$bound&&$operation['action']==='update'&&$old&&($before['completed']??false)&&$metadata['completed']&&$left===$right
        &&$metadata['statusId']===$before['statusId']&&$metadata['dependsOnIds']===$before['dependsOnIds']
        &&array_values(array_diff($before['presentFields'],['assigneeId']))===$metadata['presentFields'];
    if($metadata['completed']&&$approvers&&$operation['action']!=='propose-complete'&&!$maintenance)throw new DomainException('E2EE_PRODUCT_APPROVAL_REQUIRED');
    $q=$db->prepare("SELECT metadata_json FROM e2ee_product_entities WHERE scope_id=? AND generation=? AND kind='workflow' AND deleted=0 ORDER BY entity_id");$q->execute([$scope['scope_id'],$scope['generation']]);$workflows=$q->fetchAll();$q->closeCursor();
    foreach($workflows as $row){$workflow=json_decode($row['metadata_json'],true,32,JSON_THROW_ON_ERROR);if(!$workflow['enabled'])continue;
        $target=$metadata['statusId'];$prior=$before['statusId']??null;
        $status=null;foreach($workflow['statuses'] as $entry)if($entry['statusId']===$target)$status=$entry;
        if(!$status)throw new DomainException('E2EE_PRODUCT_WORKFLOW_STATUS');
        if($target!==$prior){$allowed=false;foreach($workflow['transitions'] as $entry)if($entry['fromStatusId']===$prior&&$entry['toStatusId']===$target&&in_array($project['member_role'],$entry['roles'],true))$allowed=true;
            if(!$allowed)throw new GenesisResourceLimitException(403,'E2EE_PRODUCT_WORKFLOW_TRANSITION');
            if($status['wipLimit']!==null){$count=genesisE2eeRow($db,"SELECT COUNT(*) AS n FROM e2ee_product_entities WHERE scope_id=? AND generation=? AND kind='task' AND deleted=0 AND entity_id<>? AND json_extract(metadata_json,'$.statusId')=?",[$scope['scope_id'],$scope['generation'],$operation['entityId'],$target]);
                if((int)$count['n']>=$status['wipLimit'])throw new DomainException('E2EE_PRODUCT_WIP_LIMIT');}}
        if(array_diff($status['requiredFields'],$metadata['presentFields']))throw new DomainException('E2EE_PRODUCT_REQUIRED_FIELDS');
    }
}
function genesisE2eeProductSave(PDO $db,array $scope,array $operation,string $author,string $actor,array $packet): array
{
    $revision=$operation['expectedRevision']+1;$now=genesisNow();$deleted=$operation['action']==='delete';$json=genesisE2eeJson($operation['metadata']);
    $db->prepare('INSERT INTO e2ee_product_entities VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(scope_id,generation,entity_id) DO UPDATE SET revision=excluded.revision,domain=excluded.domain,object_id=excluded.object_id,payload_hash=excluded.payload_hash,parent_id=excluded.parent_id,deleted=excluded.deleted,metadata_json=excluded.metadata_json,updated_at=excluded.updated_at')
        ->execute([$scope['scope_id'],$scope['generation'],$operation['entityId'],$operation['kind'],$revision,$operation['domain'],$operation['objectId'],$operation['payloadHash'],$operation['parentId'],$author,(int)$deleted,$json,$now]);
    $db->prepare('INSERT INTO e2ee_product_history VALUES(?,?,?,?,?,?,?,?,?,?)')->execute([$scope['scope_id'],$scope['generation'],$operation['entityId'],$revision,$operation['objectId'],$operation['payloadHash'],$json,$actor,genesisE2eeJson($packet),$now]);
    return ['entityId'=>$operation['entityId'],'revision'=>$revision,'payloadHash'=>$operation['payloadHash']];
}
function genesisE2eeProductCommit(PDO $db,string $actor,array $scope,array $payload,array $packet): array
{
    genesisSharedRequireEnabled($actor);
    $bound=($packet['command']['action']??null)==='product-commit-bound';genesisE2eeExactFields($payload,['intentId','operations',...($bound?['membershipHash']:[])]);genesisE2eeIdentifier($payload['intentId']);if($bound)genesisE2eeDecode($payload['membershipHash'],32);
    if(!is_array($payload['operations'])||!array_is_list($payload['operations'])||count($payload['operations'])<1||count($payload['operations'])>100)throw new InvalidArgumentException('E2EE_PRODUCT_BATCH_INVALID');
    $seen=[];$results=[];
    foreach($payload['operations'] as $operation){
        genesisE2eeExactFields($operation,['action','entityId','kind','expectedRevision','domain','objectId','payloadHash','parentId','metadata','proposalId']);$id=genesisE2eeIdentifier($operation['entityId']);
        if(isset($seen[$id])||!in_array($operation['kind'],GENESIS_E2EE_PRODUCT_KINDS,true)||!in_array($operation['action'],['create','update','delete','restore','propose-complete'],true))throw new InvalidArgumentException('E2EE_PRODUCT_BATCH_INVALID');$seen[$id]=true;
        if($scope['kind']==='space'&&in_array($operation['kind'],['task','status','workflow','review-policy','planning','sprint','series','series-instance','automation','automation-run','custom-field-value'],true)
            ||$scope['kind']==='project'&&$operation['kind']==='space')throw new DomainException('E2EE_SCOPE_BINDING_MISMATCH');
        genesisE2eeInteger($operation['expectedRevision']);$metadata=genesisE2eeProductMetadata($operation['kind'],$operation['metadata']);$old=genesisE2eeProductRow($db,$scope,$id);
        if(($old?(int)$old['revision']:0)!==$operation['expectedRevision']||($old&&$old['kind']!==$operation['kind'])||($old===false)!==($operation['action']==='create'))throw new DomainException('E2EE_PRODUCT_REVISION_CONFLICT');
        if($old&&$old['deleted']&&$operation['action']!=='restore'||$old&&!$old['deleted']&&$operation['action']==='restore')throw new DomainException('E2EE_PRODUCT_DELETED');
        $project=genesisE2eeProductPermission($actor,$scope,$operation['kind'],$operation['action'],$old);
        if($operation['kind']==='template'&&$scope['kind']==='project'&&str_starts_with($id,'template:')&&
            genesisE2eeRow($db,'SELECT 1 FROM shared_templates t JOIN shared_template_sources s ON s.template_id=t.id
                WHERE t.id=? AND t.project_id=? AND s.project_id<>t.project_id LIMIT 1',[substr($id,9),$scope['resource_id']]))
            throw new DomainException('E2EE_TEMPLATE_WRITE_REVIEW_REQUIRED');
        genesisE2eeProductReference($db,$scope,$operation);
        if($operation['parentId']!==null){$parent=genesisE2eeProductRow($db,$scope,genesisE2eeIdentifier($operation['parentId']));
            $retainedHistory=$bound&&$operation['kind']==='history'&&$operation['action']==='create'&&$scope['kind']==='project'&&$operation['parentId']==='project:'.$scope['resource_id'];
            if(!$parent||$parent['deleted']&&!$retainedHistory||$operation['parentId']===$id)throw new DomainException('E2EE_PRODUCT_PARENT_INVALID');}
        if($operation['kind']==='history'&&(!$bound||$operation['action']!=='create'||$scope['kind']!=='project'||$operation['parentId']!=='project:'.$scope['resource_id']))throw new DomainException('E2EE_PRODUCT_HISTORY_FORBIDDEN');
        require_once __DIR__.'/e2ee-client-execution.php';genesisE2eeClientExecutionOperation($db,$actor,$scope,$operation,$old,$project,$payload['operations']);
        if($operation['kind']==='task')genesisE2eeProductTaskRules($db,$actor,$scope,$operation,$old,$project,$bound);
        if($operation['kind']==='project'){
            require_once __DIR__.'/e2ee-project-topology.php';genesisE2eeProjectRootMutation($db,$actor,$scope,$operation,$old);
        }
        if(!$old){$count=genesisE2eeRow($db,'SELECT COUNT(*) AS n FROM e2ee_product_entities WHERE scope_id=? AND generation=?',[$scope['scope_id'],$scope['generation']]);if((int)$count['n']>=100000)throw new GenesisResourceLimitException(413,'E2EE_SCOPE_OBJECT_LIMIT');}
        if($operation['action']==='propose-complete'){
            if(!$old||$old['kind']!=='task'||!$metadata['completed']||!$metadata['approverIds']||$operation['parentId']!==$old['parent_id'])throw new DomainException('E2EE_PRODUCT_APPROVAL_INVALID');genesisE2eeIdentifier($operation['proposalId']);
            $prior=genesisE2eeRow($db,'SELECT * FROM e2ee_product_proposals WHERE scope_id=? AND generation=? AND proposal_id=?',[$scope['scope_id'],$scope['generation'],$operation['proposalId']]);
            if($prior)throw new DomainException('E2EE_PRODUCT_PROPOSAL_IMMUTABLE');
            $db->prepare('INSERT INTO e2ee_product_proposals VALUES(?,?,?,?,?,?,?,?,?,?,?)')->execute([$scope['scope_id'],$scope['generation'],$operation['proposalId'],$id,$old['revision'],$operation['objectId'],$operation['payloadHash'],genesisE2eeJson($metadata),$actor,genesisE2eeJson($packet),genesisNow()]);
            $results[]=['entityId'=>$id,'proposalId'=>$operation['proposalId'],'revision'=>(int)$old['revision'],'payloadHash'=>$operation['payloadHash']];
        }else{if($operation['proposalId']!==null)throw new InvalidArgumentException('E2EE_PRODUCT_BATCH_INVALID');$results[]=genesisE2eeProductSave($db,$scope,$operation,$old?$old['author_id']:$actor,$actor,$packet);}
    }
    // Validate the transaction's complete final graph without collecting it
    // in PHP. A failure rolls back the ordinary signed product transaction.
    genesisE2eeProductValidateGraph($db,$scope);return ['intentId'=>$payload['intentId'],'results'=>$results];
}
function genesisE2eeProductApprove(PDO $db,string $actor,array $scope,array $payload,array $packet): array
{
    genesisSharedRequireEnabled($actor);if($scope['kind']!=='project'||$scope['state']!=='active')throw new DomainException('E2EE_NOT_ACTIVE');
    genesisE2eeExactFields($payload,['intentId','proposalId','entityId','baseRevision','payloadHash']);genesisE2eeIdentifier($payload['intentId']);genesisE2eeIdentifier($payload['proposalId']);genesisE2eeIdentifier($payload['entityId']);genesisE2eeInteger($payload['baseRevision'],1);genesisE2eeDecode($payload['payloadHash'],32);
    genesisE2eeAccess($actor,$scope['kind'],$scope['resource_id'],'read');$proposal=genesisE2eeRow($db,'SELECT * FROM e2ee_product_proposals WHERE scope_id=? AND generation=? AND proposal_id=?',[$scope['scope_id'],$scope['generation'],$payload['proposalId']]);$old=genesisE2eeProductRow($db,$scope,$payload['entityId']);
    if(!$proposal||!$old||$old['deleted']||$proposal['entity_id']!==$payload['entityId']||(int)$proposal['base_revision']!==$payload['baseRevision']||(int)$old['revision']!==$payload['baseRevision']||!hash_equals($proposal['payload_hash'],$payload['payloadHash']))throw new DomainException('E2EE_PRODUCT_PROPOSAL_STALE');
    $origin=json_decode($proposal['signed_command'],true,512,JSON_THROW_ON_ERROR)['command'];if($origin['securityEpoch']!==(int)$scope['security_epoch'])throw new DomainException('E2EE_PRODUCT_PROPOSAL_STALE');
    $metadata=json_decode($proposal['metadata_json'],true,32,JSON_THROW_ON_ERROR);if(!in_array($actor,$metadata['approverIds'],true))throw new GenesisResourceLimitException(403,'E2EE_PRODUCT_APPROVER_REQUIRED');
    $db->prepare('INSERT OR IGNORE INTO e2ee_product_attestations VALUES(?,?,?,?,?,?,?,?)')->execute([$scope['scope_id'],$scope['generation'],$payload['proposalId'],$actor,$packet['command']['deviceId'],$payload['payloadHash'],genesisE2eeJson($packet),genesisNow()]);
    $q=$db->prepare('SELECT user_id FROM e2ee_product_attestations WHERE scope_id=? AND generation=? AND proposal_id=? AND payload_hash=?');$q->execute([$scope['scope_id'],$scope['generation'],$payload['proposalId'],$payload['payloadHash']]);$approved=$q->fetchAll(PDO::FETCH_COLUMN);$q->closeCursor();
    $remaining=array_values(array_diff($metadata['approverIds'],$approved));
    if(!$remaining){foreach($metadata['approverIds'] as $user)genesisE2eeAccess($user,$scope['kind'],$scope['resource_id'],'read');
        $operation=['action'=>'update','entityId'=>$old['entity_id'],'kind'=>'task','expectedRevision'=>(int)$old['revision'],'domain'=>'shared-project','objectId'=>$proposal['object_id'],'payloadHash'=>$proposal['payload_hash'],'parentId'=>$old['parent_id'],'metadata'=>$metadata];
        $project=genesisE2eeProductPermission($proposal['actor_id'],$scope,'task','update',$old);$checked=$operation;$checked['action']='propose-complete';genesisE2eeProductTaskRules($db,$proposal['actor_id'],$scope,$checked,$old,$project);
        genesisE2eeProductReference($db,$scope,$operation);genesisE2eeProductSave($db,$scope,$operation,$old['author_id'],$actor,$packet);}
    return ['intentId'=>$payload['intentId'],'proposalId'=>$payload['proposalId'],'entityId'=>$payload['entityId'],'completed'=>!$remaining,'remaining'=>$remaining];
}
function genesisE2eeProductService(PDO $db,string $actor,array $scope,array $command,array $packet): array
{
    require_once __DIR__.'/e2ee-product-bootstrap.php';genesisE2eeProductBootstrapReady($db,$scope);
    $payload=$command['payload'];$id=genesisE2eeIdentifier($payload['intentId']??null);$hash=rtrim(strtr(base64_encode(hash('sha256',genesisE2eeCanonical($payload),true)),'+/','-_'),'=');
    $old=genesisE2eeRow($db,'SELECT payload_hash,result_json FROM e2ee_service_intents WHERE scope_id=? AND actor_id=? AND action=? AND intent_id=?',[$scope['scope_id'],$actor,$command['action'],$id]);
    if($old){if(!hash_equals($old['payload_hash'],$hash))throw new DomainException('E2EE_IDEMPOTENCY_CONFLICT');return json_decode($old['result_json'],true,512,JSON_THROW_ON_ERROR);}
    $result=match($command['action']){'product-commit','product-commit-bound'=>genesisE2eeProductCommit($db,$actor,$scope,$payload,$packet),'product-approve'=>genesisE2eeProductApprove($db,$actor,$scope,$payload,$packet),default=>throw new InvalidArgumentException('E2EE_UNKNOWN_ACTION')};
    $db->prepare('INSERT INTO e2ee_service_intents VALUES(?,?,?,?,?,?)')->execute([$scope['scope_id'],$actor,$command['action'],$id,$hash,genesisE2eeJson($result)]);return$result;
}
