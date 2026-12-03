<?php
declare(strict_types=1);
require_once __DIR__.'/e2ee-product.php';

/** Recheck the approved directories and provenance before admitting staging traffic. */
function genesisE2eeRequireTemplateLeaseReview(PDO $db, array $scope, string $deviceId, string $reviewHash): void
{
    if ($scope['kind'] !== 'project' || !genesisE2eeHasCrossProjectTemplate($db, $scope['resource_id']) ||
        genesisE2eeHasUnboundTemplateAudit($db, $scope['resource_id'])) {
        throw new GenesisResourceLimitException(409, 'E2EE_TEMPLATE_SOURCE_REVIEW_REQUIRED');
    }
    $device = genesisE2eeRow($db, 'SELECT * FROM e2ee_devices WHERE scope_id=? AND device_id=? AND revoked=0',
        [$scope['scope_id'], $deviceId]);
    genesisE2eeRequireDirectoryAuthority($scope, $device, false);
    $current = genesisE2eeTemplateMigrationReviewHash($db, $scope['owner_id'], $scope, $device);
    if (!hash_equals($current, $reviewHash)) throw new DomainException('E2EE_SOURCE_CHANGED');
}

function genesisE2eeReviewedTemplateLeaseSource(PDO $db, array $scope, string $deviceId, string $reviewHash): string
{
    genesisE2eeRequireTemplateLeaseReview($db, $scope, $deviceId, $reviewHash);
    return genesisE2eeReviewedTemplateSourceHash($db, $scope, $reviewHash);
}
