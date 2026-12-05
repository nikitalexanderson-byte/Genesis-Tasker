<?php
declare(strict_types=1);

/** Snapshot the devices that can receive protected templates affected by an ACL mutation. */
function genesisE2eeTemplateMembershipRosters(PDO $db, array $rows): array
{
    $projects = [];
    $spaces = [];
    foreach ($rows as $row) {
        // Every existing project role can read. A permission edit with
        // unchanged membership therefore leaves the template recipients alone.
        if ($row['before'] !== null && $row['after'] !== null) continue;
        $member = $row['before'] ?? $row['after'];
        if ($row['table'] === 'shared_project_members') $projects[$member['project_id']] = $member['project_id'];
        if ($row['table'] === 'shared_space_members') $spaces[$member['space_id']] = $member['space_id'];
    }
    return genesisE2eeTemplateRostersForResources($db, array_values($projects), array_values($spaces));
}

function genesisE2eeTemplateRostersForResources(PDO $db, array $projects, array $spaces): array
{
    if (!$projects && !$spaces) return [];
    // Keep the affected IDs on the outside of each lookup. SQLite otherwise
    // can scan the whole template catalogue to satisfy the sort.
    $affected = $db->prepare(<<<'SQL'
        WITH projects(id) AS (
            SELECT value FROM json_each(?)
            UNION
            SELECT p.id FROM json_each(?) space CROSS JOIN shared_projects p WHERE p.space_id=space.value
        ), affected_templates(id) AS (
            SELECT t.id FROM projects p CROSS JOIN shared_templates t WHERE t.project_id=p.id
            UNION
            SELECT x.template_id FROM projects p CROSS JOIN shared_template_sources x WHERE x.project_id=p.id
        )
        SELECT t.id, p.id AS library_id, s.scope_id
        FROM affected_templates affected
        CROSS JOIN shared_templates t
        CROSS JOIN shared_projects p
        CROSS JOIN e2ee_scopes s
        WHERE t.id=affected.id AND p.id=t.project_id
          AND s.kind='project' AND s.resource_id=p.id AND s.state IN ('active','retirement')
          AND EXISTS (SELECT 1 FROM shared_template_sources x WHERE x.template_id=t.id AND x.project_id<>p.id)
        ORDER BY t.id LIMIT 10001
        SQL);
    $affected->execute([genesisE2eeJson($projects), genesisE2eeJson($spaces)]);
    $templates = $affected->fetchAll();
    $affected->closeCursor();
    if (count($templates) > 10000) throw new GenesisResourceLimitException(413, 'E2EE_MEMBERSHIP_SNAPSHOT_TOO_LARGE');

    $recipientQuery = genesisE2eeTemplateRecipientQuery($db);
    $rosters = [];
    foreach ($templates as $template) {
        $recipientQuery->execute([$template['library_id'], $template['scope_id'], $template['id']]);
        $recipients = $recipientQuery->fetchAll();
        $recipientQuery->closeCursor();
        if (count($recipients) > 2048) throw new GenesisResourceLimitException(413, 'E2EE_MEMBERSHIP_SNAPSHOT_TOO_LARGE');
        $rosters[$template['id']] = genesisE2eeTemplateRosterFingerprint($template['id'], $template['scope_id'], $recipients);
    }
    return $rosters;
}

function genesisE2eeTemplateRecipientQuery(PDO $db):PDOStatement
{
    return $db->prepare(<<<'SQL'
        SELECT d.device_id AS deviceId, d.user_id AS userId,
            d.signing_key AS signingKey, d.receiving_key AS receivingKey
        FROM e2ee_devices d
        JOIN shared_projects library ON library.id=?
        JOIN shared_project_members lm ON lm.project_id=library.id AND lm.user_id=d.user_id
        JOIN shared_space_members ls ON ls.space_id=library.space_id AND ls.user_id=d.user_id
        WHERE d.scope_id=? AND d.revoked=0
          AND NOT EXISTS (SELECT 1 FROM shared_trash t WHERE t.kind='project' AND t.object_id=library.id)
          AND NOT EXISTS (
            SELECT 1 FROM shared_template_sources x WHERE x.template_id=? AND x.project_id<>library.id
              AND NOT EXISTS (
                SELECT 1 FROM shared_projects origin
                JOIN shared_project_members pm ON pm.project_id=origin.id AND pm.user_id=d.user_id
                JOIN shared_space_members sm ON sm.space_id=origin.space_id AND sm.user_id=d.user_id
                JOIN e2ee_scopes s ON s.kind='project' AND s.resource_id=origin.id AND s.state IN ('active','retirement')
                JOIN e2ee_devices peer ON peer.scope_id=s.scope_id AND peer.device_id=d.device_id AND peer.user_id=d.user_id
                WHERE origin.id=x.project_id AND peer.revoked=0 AND peer.signing_key=d.signing_key
                  AND peer.receiving_key=d.receiving_key
                  AND NOT EXISTS (SELECT 1 FROM shared_trash t WHERE t.kind='project' AND t.object_id=origin.id)
              )
          )
        ORDER BY d.device_id LIMIT 2049
        SQL);
}

function genesisE2eeTemplateRosterFingerprint(string $templateId, string $scopeId, array $devices): string
{
    $bytes = genesisE2eeCanonical([
        'format'=>'genesis-protected-template-roster-v1',
        'templateId'=>$templateId,
        'scopeId'=>$scopeId,
        'devices'=>$devices,
    ]);
    return rtrim(strtr(base64_encode(hash('sha256', $bytes, true)), '+/', '-_'), '=');
}
