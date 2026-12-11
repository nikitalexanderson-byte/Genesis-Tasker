<?php
declare(strict_types=1);

final class GenesisE2eeConfirmationRequired extends RuntimeException
{
    public function __construct(public readonly string $intent)
    {
        parent::__construct('E2EE_REAUTH_REQUIRED');
    }
}

function genesisE2eeEnrollmentAllowed(string $userId, array $config): bool
{
    if ($userId === '' || ($config['e2ee_v1_enabled'] ?? false) !== true) return false;
    if (($config['e2ee_v1_allow_all_authenticated'] ?? false) === true) return true;
    $pilotUsers = $config['e2ee_v1_pilot_users'] ?? [];
    return is_array($pilotUsers) && in_array($userId, $pilotUsers, true);
}

function genesisE2eeEnrollmentSession(string $owner): array
{
    $login = $_SESSION['auth_login_id'] ?? '';
    if (!is_string($login) || strlen($login) < 16 || ($_SESSION['user_id'] ?? null) !== $owner)
        throw new GenesisResourceLimitException(401, 'E2EE_REAUTH_REQUIRED');
    return ['owner' => $owner, 'login' => $login, 'epoch' => (int)genesisFindUser($owner)['security_epoch']];
}

/** Called under the writer lock after signature/ACL checks and the immutable receipt lookup. */
function genesisE2eeAuthorizeEnrollment(string $actor, array $command): void
{
    if (!genesisE2eeEnrollmentAllowed($actor, genesisConfig())) throw new GenesisResourceLimitException(503, 'E2EE_PILOT_DISABLED');
    if ($command['ownerId'] !== $actor) throw new GenesisResourceLimitException(403, 'E2EE_OWNER_REQUIRED');
    // A semantic creation retry may renew its outer directory checkpoint. Its reviewed
    // topology, nested bootstrap, target and client intent must all remain identical.
    $fingerprint = $command['action'] === 'resource-create-prepare'
        ? hash('sha256', genesisE2eeCanonical([$command['ownerId'], $command['scopeId'], $command['deviceId'], $command['action'], $command['payload']]))
        : genesisE2eeCommandHash($command);
    $session = genesisE2eeEnrollmentSession($actor);
    $binding = $session + ['fingerprint' => $fingerprint];
    $pending = $_SESSION['e2ee_confirmation'] ?? null;
    // The confirmation dialog starts one transfer. Its accepted bootstrap may authorize the
    // very first start on that newly created scope, in this session and on this device only.
    // Keep retries bound to the same signed start, including when a later validation fails.
    if ($command['action'] === 'migration-start' && is_array($pending)
        && ($pending['confirmedUntil'] ?? 0) > time() && array_diff_assoc($session, $pending['binding']) === []) {
        $origin = $pending['bootstrap'] ?? null;
        if ($origin && $command['scopeId'] === $origin['scopeId'] && $command['deviceId'] === $origin['deviceId']
            && ($pending['firstStart'] ?? $fingerprint) === $fingerprint) {
            $db = genesisDb();
            $receipt = genesisE2eeRow($db, 'SELECT payload_hash FROM e2ee_receipts WHERE scope_id=? AND operation_id=?', [$origin['scopeId'], $origin['operationId']]);
            if ($receipt && hash_equals($origin['hash'], $receipt['payload_hash'])
                && !genesisE2eeRow($db, 'SELECT 1 FROM e2ee_migrations WHERE scope_id=?', [$origin['scopeId']])
                && !genesisE2eeRow($db, 'SELECT 1 FROM e2ee_migration_cancellations WHERE scope_id=?', [$origin['scopeId']])) {
                $_SESSION['e2ee_confirmation']['firstStart'] = $fingerprint;
                return;
            }
        }
    }
    if (is_array($pending) && $pending['binding'] === $binding && $pending['expiresAt'] > time()) {
        if (($pending['confirmedUntil'] ?? 0) > time()) return;
        throw new GenesisE2eeConfirmationRequired($pending['intent']);
    }
    $intent = bin2hex(random_bytes(24));
    $bootstrap = match ($command['action']) {
        'bootstrap' => $command,
        'resource-create-prepare' => $command['payload']['bootstrap']['command'],
        default => null,
    };
    $_SESSION['e2ee_confirmation'] = ['binding' => $binding, 'intent' => $intent, 'expiresAt' => time() + 600,
        'bootstrap' => $bootstrap === null ? null : ['scopeId' => $bootstrap['scopeId'], 'deviceId' => $bootstrap['deviceId'],
            'operationId' => $bootstrap['operationId'], 'hash' => genesisE2eeCommandHash($bootstrap)]];
    throw new GenesisE2eeConfirmationRequired($intent);
}

function genesisE2eePendingConfirmation(string $owner, mixed $intent): array
{
    $pending = $_SESSION['e2ee_confirmation'] ?? null;
    if (!genesisE2eeEnrollmentAllowed($owner, genesisConfig())) throw new GenesisResourceLimitException(503, 'E2EE_PILOT_DISABLED');
    if (!is_string($intent) || !is_array($pending) || !hash_equals($pending['intent'], $intent) || $pending['expiresAt'] <= time()
        || array_diff_assoc(genesisE2eeEnrollmentSession($owner), $pending['binding']) !== [])
        throw new GenesisResourceLimitException(409, 'E2EE_CONFIRMATION_STALE');
    return $pending;
}

/** Verify the existing Google nonce, signature, audience, linked identity and auth_time.
 * A migration confirmation grants no authority over any other account-security action. */
function genesisE2eeConfirmEnrollment(string $owner, mixed $intent, string $token, array $challenge): void
{
    $pending = genesisE2eePendingConfirmation($owner, $intent);
    $proof = genesisGoogleVerifyStepUp($owner, $token, $challenge);
    $pending['confirmedUntil'] = min($pending['expiresAt'], $proof['expiresAt'], $proof['authTime'] + 300);
    if ($pending['confirmedUntil'] <= time()) throw new GenesisResourceLimitException(403, 'GOOGLE_FRESH_AUTH_NOT_PROVEN');
    $_SESSION['e2ee_confirmation'] = $pending;
}
