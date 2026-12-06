<?php
declare(strict_types=1);
require_once __DIR__.'/e2ee-membership-atomic-contract.php';

/** Match the predecessor inside the writer that would publish the new head. */
function genesisE2eeCheckTemplateAuditPredecessor(PDO $db,array $scope,array $proof):void
{
    $current=genesisE2eeRow($db,'SELECT revision,replacement_json FROM e2ee_template_audit_publications
        WHERE scope_id=? AND generation=? AND template_id=? AND event_id=? ORDER BY revision DESC LIMIT 1',
        [$scope['scope_id'],$scope['generation'],$proof['templateId'],$proof['eventId']]);
    $before=$proof['previous'];
    if(!$current){
        if($before['revision']!==1)throw new DomainException('E2EE_MEMBERSHIP_REVIEW_MISMATCH');
        return;
    }
    $record=genesisMembershipTemplateReplacement(json_decode($current['replacement_json'],true,32,JSON_THROW_ON_ERROR));
    if((int)$current['revision']!==$before['revision']||
        !hash_equals(genesisMembershipAtomicDigest($record['proof']['successor']),genesisMembershipAtomicDigest($before)))
        throw new DomainException('E2EE_MEMBERSHIP_STALE');
}

function genesisE2eeAppendTemplateAuditPublication(PDO $db,array $scope,array $replacement):void
{
    if(!$db->inTransaction())throw new LogicException('E2EE_TRANSACTION_CONTEXT_INVALID');
    $item=genesisMembershipTemplateReplacement($replacement);
    $proof=$item['proof'];
    if($proof['eventId']===null||!isset($item['publication'])||$item['upload']['scopeId']!==$scope['scope_id'])
        throw new DomainException('E2EE_MEMBERSHIP_REVIEW_MISMATCH');
    genesisE2eeCheckTemplateAuditPredecessor($db,$scope,$proof);
    $db->prepare('INSERT INTO e2ee_template_audit_publications
        (scope_id,generation,template_id,event_id,revision,replacement_json) VALUES(?,?,?,?,?,?)')
        ->execute([$scope['scope_id'],$scope['generation'],$proof['templateId'],$proof['eventId'],$proof['successor']['revision'],
            genesisE2eeJson($item)]);
}

/** The signed legacy snapshot remains the baseline. Each returned successor
 * still needs pinned-directory verification on the client. */
function genesisE2eeReadTemplateAuditPublications(PDO $db,string $actor,array $scope,array $input):array
{
    if($scope['kind']!=='project'||$scope['state']!=='active')throw new DomainException('E2EE_NOT_ACTIVE');
    genesisE2eeExactFields($input,['templateId','eventId','after']);
    $template=genesisE2eeIdentifier($input['templateId']);$event=genesisE2eeIdentifier($input['eventId']);
    $after=genesisMembershipAtomicInteger($input['after'],1);
    genesisE2eeAuthorizedTemplateSources($db,$actor,$scope['resource_id'],[$template]);
    if(!genesisE2eeRow($db,"SELECT 1 FROM shared_audit_events WHERE id=? AND project_id=? AND object_id=? AND action GLOB 'template.*'",
        [$event,$scope['resource_id'],$template]))throw new DomainException('E2EE_PRODUCT_ENTITY_MISSING');
    $query=$db->prepare('SELECT revision,replacement_json FROM e2ee_template_audit_publications
        WHERE scope_id=? AND generation=? AND template_id=? AND event_id=? AND revision>? ORDER BY revision LIMIT 11');
    $query->execute([$scope['scope_id'],$scope['generation'],$template,$event,$after]);
    try{$rows=$query->fetchAll();}finally{$query->closeCursor();}
    $next=count($rows)>10?(int)$rows[9]['revision']:null;
    $replacements=[];
    foreach(array_slice($rows,0,10) as $row){
        $replacement=genesisMembershipTemplateReplacement(json_decode($row['replacement_json'],true,32,JSON_THROW_ON_ERROR));
        if(!isset($replacement['publication'])||$replacement['upload']['scopeId']!==$scope['scope_id']||
            $replacement['proof']['templateId']!==$template||$replacement['proof']['eventId']!==$event||
            $replacement['proof']['successor']['revision']!==++$after||(int)$row['revision']!==$after)
            throw new DomainException('E2EE_MEMBERSHIP_REVIEW_MISMATCH');
        $replacements[]=$replacement;
    }
    return ['templateId'=>$template,'eventId'=>$event,'replacements'=>$replacements,'next'=>$next,
        'checkpointHash'=>$scope['checkpoint_hash'],'directoryRevision'=>(int)$scope['directory_revision']];
}
