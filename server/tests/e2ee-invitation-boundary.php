<?php
declare(strict_types=1);
if (getenv('GENESIS_IMPROVEMENTS_TEST') !== 'isolated') throw new RuntimeException('Isolated synthetic environment required.');
require dirname(__DIR__) . '/src/bootstrap.php';
require dirname(__DIR__) . '/src/repository.php';
require dirname(__DIR__) . '/src/e2ee-store.php';
require_once dirname(__DIR__) . '/src/e2ee-invitation-responses.php';
require_once dirname(__DIR__) . '/src/e2ee-shared-invitations.php';
require __DIR__ . '/shared-fixture-plan.php';

function invitationExpect(bool $condition, string $message): void
{
    if (!$condition) throw new RuntimeException($message);
}
function invitationBlocked(callable $action): void
{
    try { $action(); }
    catch (DomainException $error) {
        invitationExpect($error->getMessage() === 'E2EE_UPGRADE_REQUIRED', $error->getMessage());
        return;
    }
    throw new RuntimeException('Protected invitation accepted a legacy mutation');
}
function invitationScope(string $kind, string $resource, string $owner, string $state): array
{
    $db = genesisDb();
    $id = $kind . ':' . $resource;
    $db->prepare("INSERT INTO e2ee_scopes
        (scope_id, owner_id, kind, resource_id, state, directory_revision, crypto_epoch, security_epoch,
        key_id, generation, recovery_signing_key, recovery_receiving_key, recovery_kit, recovery_capsule,
        checkpoint_hash, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 1, 1, 1, 'key', 1, '{}', '{}', '{}', '{}', 'checkpoint', ?, ?)")
        ->execute([$id, $owner, $kind, $resource, $state, genesisNow(), genesisNow()]);
    return genesisE2eeRow($db, 'SELECT * FROM e2ee_scopes WHERE scope_id=?', [$id]);
}
function invitationState(string $table, string $id): array
{
    return genesisE2eeRow(genesisDb(), "SELECT consumed_at, revoked_at FROM $table WHERE id=?", [$id]);
}
function invitationTitles(array $rows, string $id, string $space, string $project): void
{
    $row = array_column($rows, null, 'id')[$id] ?? null;
    invitationExpect($row !== null && $row['spaceTitle'] === $space && $row['projectTitle'] === $project,
        'Wrong visibility for invitation ' . $id);
}

$db = genesisDb();
$owner = 'invitation-owner';
$peer = 'invitation-peer';
$other = 'invitation-other';
$peerEmail = 'synthetic-invitation-peer@gmail.com';
$otherEmail = 'synthetic-invitation-other@gmail.com';
foreach ([$owner => 'synthetic-invitation-owner@gmail.com', $peer => $peerEmail, $other => $otherEmail] as $id => $email) {
    $db->prepare('INSERT INTO users (id, google_sub, email, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        ->execute([$id, $id, $email, 'Synthetic', genesisNow(), genesisNow()]);
}
genesisTestEnableSharedProjects($owner);

$testCase = function (string $title) use ($owner, $peerEmail): array {
    $space = genesisSharedCreateSpace($owner, ['title' => $title])['id'];
    $project = genesisSharedCreateProject($owner, $space, ['title' => "$title project", 'layout' => 'board'])['id'];
    $input = ['email' => $peerEmail, 'role' => 'member'];
    return [$space, $project, genesisSharedSpaceInvite($owner, $space, $input)['id'],
        genesisSharedInvite($owner, $project, $input)['id']];
};
[$space, $project, $spaceInvite, $projectInvite] = $testCase('Protected parent');
[$mixedSpace, $mixedProject, $mixedInvite, $mixedProjectInvite] = $testCase('Mixed workspace');
[$ordinarySpace, $ordinaryProject, $ordinaryInvite, $ordinaryProjectInvite] = $testCase('Ordinary workspace');
$spaceScope = invitationScope('space', $space, $owner, 'active');
$projectScope = invitationScope('project', $mixedProject, $owner, 'uploading');
$db->prepare('INSERT INTO e2ee_migrations (scope_id, migration_id, device_id, source_hash, target_generation, fence, lease_until)
    VALUES (?, ?, ?, ?, 2, 1, ?)')->execute([$projectScope['scope_id'], 'lease', 'device-a', 'source', time() + 900]);

invitationTitles(genesisSharedSpaceInvitations($peer), $spaceInvite, 'GENESIS', '');
invitationTitles(genesisSharedInvitations($peer), $projectInvite, 'GENESIS', '');
invitationTitles(genesisSharedSpaceInvitations($peer), $mixedInvite, 'GENESIS', '');
invitationTitles(genesisSharedInvitations($peer), $mixedProjectInvite, 'Mixed workspace', '');
invitationTitles(genesisSharedSpaceInvitations($peer), $ordinaryInvite, 'Ordinary workspace', '');
invitationTitles(genesisSharedInvitations($peer), $ordinaryProjectInvite, 'Ordinary workspace', 'Ordinary workspace project');
invitationExpect(genesisSharedSpaceInvitations($other) === [] && genesisSharedInvitations($other) === [], 'Invitation recipient changed');

foreach ([[$space, $project, $spaceInvite, $projectInvite], [$mixedSpace, $mixedProject, $mixedInvite, $mixedProjectInvite]]
    as [$targetSpace, $targetProject, $targetSpaceInvite, $targetProjectInvite]) {
    $input = ['email' => $peerEmail, 'role' => 'member'];
    invitationBlocked(fn() => genesisSharedSpaceInvite($owner, $targetSpace, $input));
    invitationBlocked(fn() => genesisSharedInvite($owner, $targetProject, $input));
    invitationBlocked(fn() => genesisSharedRespondSpaceInvitation($peer, $targetSpaceInvite, true));
    invitationBlocked(fn() => genesisSharedRespondSpaceInvitation($peer, $targetSpaceInvite, false));
    invitationBlocked(fn() => genesisSharedRevokeSpaceInvitation($owner, $targetSpace, $targetSpaceInvite));
    invitationBlocked(fn() => genesisSharedAcceptInvite($peer, ['id' => $targetProjectInvite]));
    invitationBlocked(fn() => genesisSharedRejectInvite($peer, $targetProjectInvite));
    $untouched = ['consumed_at' => null, 'revoked_at' => null];
    invitationExpect(invitationState('shared_space_invitations', $targetSpaceInvite) === $untouched, 'Space invitation changed');
    invitationExpect(invitationState('shared_invitations', $targetProjectInvite) === $untouched, 'Project invitation changed');
}
invitationExpect(!genesisE2eeRow($db, 'SELECT 1 FROM shared_space_members WHERE user_id=?', [$peer])
    && !genesisE2eeRow($db, 'SELECT 1 FROM shared_project_members WHERE user_id=?', [$peer])
    && (int)genesisFindUser($peer)['shared_projects_enabled'] === 0, 'A refused request changed recipient access');

$recipientScope = invitationScope('personal', $peer, $peer, 'active');
$page = genesisE2eeInvitationPage($db, $peer, $recipientScope, ['after' => '', 'limit' => 50], 'device-a')['invitations'];
invitationTitles($page, $spaceInvite, 'GENESIS', '');
invitationTitles($page, $projectInvite, 'GENESIS', '');
invitationTitles($page, $mixedInvite, 'GENESIS', '');
invitationTitles($page, $ordinaryProjectInvite, 'Ordinary workspace', 'Ordinary workspace project');
foreach ([$spaceInvite, $projectInvite, $mixedInvite, $mixedProjectInvite] as $id) {
    invitationExpect(array_column($page, null, 'id')[$id]['deviceApprovalRequired'], 'Missing approval routing');
}

genesisBeginWriteTransaction($db);
try {
    $signedInvite = genesisUuid();
    $issued = genesisE2eeSharedInvitationsService($db, $owner, $spaceScope, [
        'action' => 'shared-invitations-issue', 'payload' => ['intentId' => 'owner-issue', 'invitations' => [
            ['id' => $signedInvite, 'email' => $peerEmail, 'role' => 'member', 'permissions' => null],
        ]],
    ]);
    invitationExpect($issued['invitations'][0]['id'] === $signedInvite, 'Signed issue failed');
    $result = genesisE2eeInvitationRespond($db, $peer, $recipientScope, [
        'payload' => ['intentId' => 'recipient-respond', 'id' => $signedInvite, 'accept' => true],
    ]);
    invitationExpect($result['pendingApproval'] && $result['response']['state'] === 'pending', 'Signed response waived owner review');
    invitationExpect(!genesisE2eeRow($db, 'SELECT 1 FROM shared_space_members WHERE user_id=?', [$peer]), 'Routing consent installed membership');
    genesisE2eeSharedInvitationsService($db, $owner, $spaceScope, [
        'action' => 'shared-invitation-revoke', 'payload' => ['intentId' => 'owner-revoke', 'id' => $signedInvite],
    ]);
    invitationExpect(invitationState('shared_space_invitations', $signedInvite)['revoked_at'] !== null, 'Signed revoke failed');
    $db->commit();
} catch (Throwable $error) {
    $db->rollBack();
    throw $error;
}

$db->prepare('UPDATE e2ee_migrations SET lease_until=? WHERE scope_id=?')->execute([time() - 1, $projectScope['scope_id']]);
invitationTitles(genesisSharedInvitations($peer), $mixedProjectInvite, 'Mixed workspace', 'Mixed workspace project');
$accepted = genesisSharedAcceptInvite($peer, ['id' => $mixedProjectInvite]);
invitationExpect($accepted['projectId'] === $mixedProject, 'Expired lease blocked ordinary invitation');
$db->prepare("UPDATE e2ee_scopes SET state='active' WHERE scope_id=?")->execute([$projectScope['scope_id']]);
invitationBlocked(fn() => genesisSharedInvite($owner, $mixedProject, ['email' => $otherEmail, 'role' => 'viewer']));
invitationBlocked(fn() => genesisSharedRespondSpaceInvitation($peer, $mixedInvite, true));
invitationExpect(invitationState('shared_space_invitations', $mixedInvite)['consumed_at'] === null,
    'A protected child project did not preserve its pending space invitation');
$db->prepare("UPDATE e2ee_scopes SET state='retirement' WHERE scope_id=?")->execute([$spaceScope['scope_id']]);
invitationBlocked(fn() => genesisSharedInvite($owner, $project, ['email' => $otherEmail, 'role' => 'viewer']));

genesisSharedRejectInvite($peer, $ordinaryProjectInvite);
invitationExpect(invitationState('shared_invitations', $ordinaryProjectInvite)['revoked_at'] !== null, 'Ordinary decline failed');
invitationExpect(genesisSharedRespondSpaceInvitation($peer, $ordinaryInvite, true)['spaceId'] === $ordinarySpace, 'Ordinary space accept failed');
echo "E2EE invitation boundaries verified.\n";
