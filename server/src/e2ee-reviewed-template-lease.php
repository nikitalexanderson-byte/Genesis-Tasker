<?php
declare(strict_types=1);
require_once __DIR__.'/e2ee-product.php';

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
