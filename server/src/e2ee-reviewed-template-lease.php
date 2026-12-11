<?php
declare(strict_types=1);
require_once __DIR__.'/e2ee-product.php';
require_once __DIR__.'/e2ee-template-membership.php';

/** Recheck the approved directories and provenance before admitting staging traffic. */
function genesisE2eeReviewedTemplateLeaseSource(PDO $db, array $scope, string $deviceId, string $reviewHash): array
{
    if ($scope['kind'] !== 'project' || !genesisE2eeHasCrossProjectTemplate($db, $scope['resource_id']) ||
        genesisE2eeHasUnboundTemplateAudit($db, $scope['resource_id'])) {
        throw new GenesisResourceLimitException(409, 'E2EE_TEMPLATE_SOURCE_REVIEW_REQUIRED');
    }
    $device = genesisE2eeRow($db, 'SELECT * FROM e2ee_devices WHERE scope_id=? AND device_id=? AND revoked=0',
        [$scope['scope_id'], $deviceId]);
    genesisE2eeRequireDirectoryAuthority($scope, $device, false);
    $review = genesisE2eeTemplateMigrationReview($db, $scope['owner_id'], $scope, $device);
    if (!$review['sources'] || !hash_equals($review['reviewHash'], $reviewHash)) throw new DomainException('E2EE_SOURCE_CHANGED');
    return ['sourceHash' => genesisE2eeReviewedTemplateSourceHash($db, $scope, $reviewHash), 'sources' => $review['sources']];
}

/** Template and lineage writes are fenced for the lease. Recheck its directory and
 * source access anchors without walking every template for each uploaded chunk. */
function genesisE2eeRequireTemplateLeaseAnchors(PDO $db, array $scope, array $lease): void
{
    if ($scope['kind'] !== 'project' || $scope['checkpoint_hash'] !== $lease['review_checkpoint_hash'] ||
        (int)$scope['directory_revision'] !== (int)$lease['review_directory_revision']) {
        throw new DomainException('E2EE_SOURCE_CHANGED');
    }
    $device = genesisE2eeRow($db, 'SELECT * FROM e2ee_devices WHERE scope_id=? AND device_id=? AND revoked=0',
        [$scope['scope_id'], $lease['device_id']]);
    genesisE2eeRequireDirectoryAuthority($scope, $device, false);
    $mismatch = genesisE2eeRow($db, <<<'SQL'
        SELECT 1 FROM json_each(?) anchor WHERE NOT EXISTS (
            SELECT 1 FROM e2ee_scopes s
            JOIN shared_projects p ON p.id=s.resource_id
            JOIN shared_project_members pm ON pm.project_id=p.id AND pm.user_id=?
            JOIN shared_space_members sm ON sm.space_id=p.space_id AND sm.user_id=pm.user_id
            JOIN e2ee_devices d ON d.scope_id=s.scope_id AND d.user_id=pm.user_id
            WHERE s.scope_id=json_extract(anchor.value,'$.scopeId') AND s.kind='project' AND s.state='active'
              AND s.resource_id=json_extract(anchor.value,'$.projectId')
              AND s.checkpoint_hash=json_extract(anchor.value,'$.checkpointHash')
              AND s.directory_revision=json_extract(anchor.value,'$.directoryRevision')
              AND d.device_id=? AND d.revoked=0 AND d.signing_key=? AND d.receiving_key=?
              AND NOT EXISTS (SELECT 1 FROM shared_trash t WHERE t.kind='project' AND t.object_id=p.id)
        ) LIMIT 1
        SQL, [$lease['review_sources'], $device['user_id'], $lease['device_id'], $device['signing_key'], $device['receiving_key']]);
    if ($mismatch) throw new DomainException('E2EE_SOURCE_CHANGED');
}

function genesisE2eeTemplateMigrationObjectId(array $scope, array $lease, string $templateId, ?string $eventId, string $rosterHash): string
{
    $slot = genesisE2eeCanonical(['format'=>'genesis-template-migration-publication-v1',
        'scopeId'=>$scope['scope_id'], 'migrationId'=>$lease['migration_id'],
        'generation'=>(int)$scope['generation'], 'sourceHash'=>$lease['source_hash'],
        'templateId'=>$templateId, 'eventId'=>$eventId, 'rosterHash'=>$rosterHash]);
    return 'protected-template:migration:'.rtrim(strtr(base64_encode(hash('sha256',$slot,true)),'+/','-_'),'=');
}

/** Match the signed shadow manifest against the authoritative template and audit
 * inventory. The client verifies the ciphertext and its content before signing. */
function genesisE2eeVerifyTemplateMigrationPublications(PDO $db, array $scope, array $lease, mixed $sourceHash, iterable $heads): void
{
    genesisE2eeDecode($sourceHash,32);
    $review = genesisE2eeReviewedTemplateLeaseSource($db,$scope,$lease['device_id'],$lease['review_hash']);
    if (!hash_equals($lease['source_hash'],$sourceHash) || !hash_equals($review['sourceHash'],$sourceHash))
        throw new DomainException('E2EE_SOURCE_CHANGED');

    $published = [];
    foreach ($heads as $head) {
        if ($head['domain']!=='shared-project' || !str_starts_with($head['objectId'],'protected-template:')) continue;
        if ((int)$head['revision']!==1) throw new DomainException('E2EE_TEMPLATE_MIGRATION_PUBLICATIONS_MISMATCH');
        $published[$head['objectId']] = true;
    }

    $query=$db->prepare(<<<'SQL'
        WITH templates AS (
            SELECT t.id FROM shared_templates t WHERE t.project_id=?
            AND EXISTS (SELECT 1 FROM shared_template_sources s WHERE s.template_id=t.id AND s.project_id<>t.project_id)
        )
        SELECT id AS template_id, NULL AS event_id FROM templates
        UNION ALL
        SELECT t.id, a.id FROM templates t JOIN shared_audit_events a ON a.object_id=t.id
        WHERE a.project_id=? AND a.action GLOB 'template.*'
        ORDER BY template_id, event_id LIMIT 8001
        SQL);
    $query->execute([$scope['resource_id'],$scope['resource_id']]);
    $recipients=genesisE2eeTemplateRecipientQuery($db);
    $templateId=null; $rosterHash=''; $count=0;
    try {
        while ($row=$query->fetch()) {
            if (++$count>8000) throw new GenesisResourceLimitException(413,'E2EE_SCOPE_OBJECT_LIMIT');
            if ($row['template_id']!==$templateId) {
                $templateId=$row['template_id'];
                $recipients->execute([$scope['resource_id'],$scope['scope_id'],$templateId]);
                $devices=$recipients->fetchAll();
                $recipients->closeCursor();
                if (!$devices || count($devices)>2048 || !in_array($lease['device_id'],array_column($devices,'deviceId'),true))
                    throw new DomainException('E2EE_TEMPLATE_KEY_UNAVAILABLE');
                $rosterHash=genesisE2eeTemplateRosterFingerprint($templateId,$scope['scope_id'],$devices);
            }
            $id=genesisE2eeTemplateMigrationObjectId($scope,$lease,$templateId,$row['event_id'],$rosterHash);
            if (!isset($published[$id])) throw new DomainException('E2EE_TEMPLATE_MIGRATION_PUBLICATIONS_MISMATCH');
            unset($published[$id]);
        }
    } finally { $query->closeCursor(); }
    if ($templateId===null || $published) throw new DomainException('E2EE_TEMPLATE_MIGRATION_PUBLICATIONS_MISMATCH');
}
