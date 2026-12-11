<?php
declare(strict_types=1);

const GENESIS_E2EE_V1_HEADS = 10000;
const GENESIS_E2EE_HEAD_PAGE = 256;

/** An explicit per-scope rollout for clients with paged initial-plan support. */
function genesisE2eePagedInitialPlan(string $scopeId): bool
{
    $enabled = genesisConfig()['e2ee_paged_initial_plan_scopes'] ?? [];
    return is_array($enabled) && in_array($scopeId, $enabled, true);
}

function genesisE2eeHeadQuery(PDO $db, array $scope, ?int $offset = null): PDOStatement
{
    $sql = 'SELECT domain,object_id AS objectId,revision,payload_hash AS payloadHash
        FROM e2ee_objects WHERE scope_id=? AND generation=? ORDER BY domain,object_id';
    if ($offset !== null) $sql .= ' LIMIT 50 OFFSET ?';
    $query = $db->prepare($sql);
    $query->bindValue(1, $scope['scope_id']);
    $query->bindValue(2, (int)$scope['generation'], PDO::PARAM_INT);
    if ($offset !== null) $query->bindValue(3, $offset, PDO::PARAM_INT);
    $query->execute();
    return $query;
}

function genesisE2eeManifest(PDO $db, array $scope): array
{
    $owns = !$db->inTransaction();
    if ($owns) genesisBeginWriteTransaction($db);
    try {
        $key = [$scope['scope_id'], $scope['generation']];
        $usage = genesisE2eeRow($db, 'SELECT object_count,manifest_hash FROM e2ee_catalogue_usage WHERE scope_id=? AND generation=?', $key);
        $count = (int)($usage['object_count'] ?? 0);
        $digest = $usage['manifest_hash'] ?? null;
        if ($digest === null) {
            // Exact v1 canonical list prefix followed by each canonical head.
            // Signed commands keep their separate limits on depth, fields and bytes.
            $hash = hash_init('sha256');
            hash_update($hash, "\x05" . pack('N', $count));
            $query = genesisE2eeHeadQuery($db, $scope);
            $seen = 0;
            try {
                while ($head = $query->fetch()) {
                    hash_update($hash, genesisE2eeCanonical($head));
                    ++$seen;
                }
            } finally { $query->closeCursor(); }
            if ($seen !== $count) throw new DomainException('E2EE_MANIFEST_MISMATCH');
            $digest = rtrim(strtr(base64_encode(hash_final($hash, true)), '+/', '-_'), '=');
            if ($usage) $db->prepare('UPDATE e2ee_catalogue_usage SET manifest_hash=? WHERE scope_id=? AND generation=?')
                ->execute([$digest, ...$key]);
        }
        if ($owns) $db->commit();
        return ['objectCount' => $count, 'manifestHash' => $digest];
    } catch (Throwable $error) {
        if ($owns && $db->inTransaction()) $db->rollBack();
        throw $error;
    }
}

function genesisE2eeRetireManifest(PDO $db, array $scope, array $manifest, int $epoch): void
{
    if (!$db->inTransaction()) throw new LogicException('E2EE_TRANSACTION_CONTEXT_INVALID');
    $scopeId = $scope['scope_id'];
    $insert = $db->prepare('INSERT INTO e2ee_retired_manifests VALUES(?,?,?,?,?)');
    $key = [$scopeId, $epoch, $scope['generation'], $manifest['manifestHash']];
    if ($manifest['objectCount'] <= GENESIS_E2EE_V1_HEADS) {
        $insert->execute([...$key, genesisE2eeJson(genesisE2eeObjectHeads($db, $scope))]);
        return;
    }
    $insert->execute([...$key, 'null']);
    $query = genesisE2eeHeadQuery($db, $scope);
    $page = [];
    $index = 0;
    $writePage = $db->prepare('INSERT INTO e2ee_retired_manifest_pages VALUES(?,?,?,?)');
    try {
        while ($head = $query->fetch()) {
            $page[] = $head;
            if (count($page) === GENESIS_E2EE_HEAD_PAGE) {
                $writePage->execute([$scopeId, $epoch, $index++, genesisE2eeJson($page)]);
                $page = [];
            }
        }
        if ($page) $writePage->execute([$scopeId, $epoch, $index, genesisE2eeJson($page)]);
    } finally { $query->closeCursor(); }
}

function genesisE2eeCheckObjectCapacity(PDO $db, array $scope, array|false $stored, int $size): void
{
    $key = [$scope['scope_id'], $scope['generation']];
    $row = genesisE2eeRow($db, 'SELECT object_count FROM e2ee_catalogue_usage WHERE scope_id=? AND generation=?', $key);
    $current = (int)($row['object_count'] ?? 0);
    $next = $current + ($stored ? 0 : 1);
    if ($next <= GENESIS_E2EE_V1_HEADS) return;
    if ($next > 0x7fffffff) throw new GenesisResourceLimitException(413, 'E2EE_SCOPE_OBJECT_LIMIT');
    $initial = $scope['state'] === 'uploading' && genesisE2eePagedInitialPlan($scope['scope_id']);
    if (!$initial && !in_array($scope['state'], ['active','retirement'], true)) throw new GenesisResourceLimitException(413, 'E2EE_SCOPE_OBJECT_LIMIT');
    // Older readers understand v1 bytes but cannot verify a >10,000-head
    // retirement checkpoint. Preserve their original boundary until rollout.
    if (!$initial && $current === GENESIS_E2EE_V1_HEADS) {
        $allowed = genesisConfig()['e2ee_v1_paged_catalogue_scopes'] ?? [];
        if ($allowed !== true && !(is_array($allowed) && in_array($scope['scope_id'], $allowed, true)))
            throw new GenesisResourceLimitException(413, 'E2EE_SCOPE_OBJECT_LIMIT');
    }
    // Charge growth past the v1 catalogue against the existing owner's storage
    // budget. Keep the v1 range and replacement/shrinking writes compatible.
    $growth = $size - (int)($stored['envelope_bytes'] ?? 0);
    if ($growth <= 0) return;
    $bytes = genesisE2eeRow($db, 'SELECT COALESCE(SUM(u.envelope_bytes),0) AS used,
        (SELECT amount FROM resource_quota_limits WHERE name=?) AS capacity
        FROM e2ee_catalogue_usage u JOIN e2ee_scopes s ON s.scope_id=u.scope_id WHERE s.owner_id=?',
        ['media_bytes_per_user', $scope['owner_id']]);
    if ($growth + (int)$bytes['used'] > (int)$bytes['capacity'])
        throw new GenesisResourceLimitException(413, 'E2EE_STORAGE_CAPACITY');
}
