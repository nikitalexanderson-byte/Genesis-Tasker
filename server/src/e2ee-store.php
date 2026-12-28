<?php
declare(strict_types=1);
require_once __DIR__ . '/e2ee-commands.php';
require_once __DIR__ . '/e2ee-catalogue.php';

/** Transport/storage has no unwrap/decrypt API and accepts no client root/private keys. */
function genesisE2eeJson(mixed $value): string { return json_encode($value, JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR); }
function genesisE2eeAllowedContentDomains(string $kind): array
{
    if ($kind === 'personal') return ['workspace','diary','dream-journal','mindmap','physis','aurora','stoicheion','attachment','local-snapshot','outbox','draft','key-check'];
    if ($kind === 'project' || $kind === 'space') return ['shared-project','shared-comment','mindmap','attachment','key-check'];
    throw new InvalidArgumentException('E2EE_INVALID_SCOPE');
}
function genesisE2eeRow(PDO $db, string $sql, array $parameters): array|false
{
    $q = $db->prepare($sql); $q->execute($parameters); $row = $q->fetch(); $q->closeCursor(); return $row;
}
function genesisE2eeAccess(string $actor, string $kind, string $resource, string $permission): void
{
    if ($kind === 'personal') {
        if (!hash_equals($actor, $resource)) throw new GenesisResourceLimitException(403, 'E2EE_SCOPE_FORBIDDEN');
    } elseif ($kind === 'project') {
        genesisSharedProjectAccess($resource, $actor, $permission === 'manage' ? 'owner' : $permission, true);
    } elseif ($kind === 'space') {
        $space = genesisSharedSpaceAccess($resource, $actor);
        if ($permission !== 'read' && $space['member_role'] !== 'owner') throw new GenesisResourceLimitException(403, 'E2EE_SCOPE_FORBIDDEN');
    } else throw new InvalidArgumentException('E2EE_INVALID_SCOPE');
}
function genesisE2eeScope(string $actor, string $scopeId, string $permission = 'read'): array
{
    $row = genesisE2eeRow(genesisDb(), 'SELECT * FROM e2ee_scopes WHERE scope_id=?', [genesisE2eeIdentifier($scopeId)]);
    if (!$row) throw new GenesisResourceLimitException(404, 'E2EE_SCOPE_NOT_FOUND');
    genesisE2eeAccess($actor, $row['kind'], $row['resource_id'], $permission);
    return $row;
}
/** The current ACL role is signed by the pinned owner during enrollment. */
function genesisE2eeDeviceRole(string $actor, array $scope): string
{
    genesisE2eeAccess($actor,$scope['kind'],$scope['resource_id'],'read');
    if($actor===$scope['owner_id'])return 'owner';
    if($scope['kind']==='project') {
        $project=genesisSharedProjectAccess($scope['resource_id'],$actor,'read',true);
        return $project['permissions']['editTasks']?'writer':($project['permissions']['comment']?'commenter':'reader');
    }
    return 'reader';
}
function genesisE2eeRequireDirectoryAuthority(array $scope, array|false $device, bool $recovery): void
{
    if(!$recovery && (!$device || $device['user_id']!==$scope['owner_id'] || $device['role']!=='owner'))
        throw new GenesisResourceLimitException(403,'E2EE_DIRECTORY_FORBIDDEN');
    genesisE2eeAccess($scope['owner_id'],$scope['kind'],$scope['resource_id'],'manage');
}
function genesisE2eeEpochKeys(PDO $db,string $scopeId): array
{
    $epochs=[];$q=$db->prepare('SELECT signed_command FROM e2ee_events WHERE scope_id=? ORDER BY revision');$q->execute([$scopeId]);
    while($row=$q->fetch()) {
        $event=json_decode($row['signed_command'],true,512,JSON_THROW_ON_ERROR)['command'];
        if($event['action']==='bootstrap')$epochs[1]=$event['payload']['keyId'];
        elseif(in_array($event['action'],['rotate','rotate-membership'],true))$epochs[$event['payload']['cryptoEpoch']]=$event['payload']['keyId'];
        elseif($event['action']==='replace-recovery')$epochs[$event['payload']['rotation']['cryptoEpoch']]=$event['payload']['rotation']['keyId'];
    }$q->closeCursor();return $epochs;
}
function genesisE2eeCapsule(mixed $source): array
{
    $capsule = genesisE2eeExactFields($source, ['suite','enc','ciphertext']);
    if ($capsule['suite'] !== 'DHKEM-P256-HKDFSHA256-A256GCM') genesisE2eeInvalid();
    $enc = genesisE2eeDecode($capsule['enc'], 65);
    if ($enc[0] !== "\4") genesisE2eeInvalid();
    genesisE2eeDecode($capsule['ciphertext'], 48);
    return $capsule;
}
function genesisE2eePublicKeys(mixed $source): array
{
    $keys = genesisE2eeExactFields($source, ['signingKey','receivingKey']);
    genesisE2eePublicPem($keys['signingKey']);
    $receiving = genesisE2eeDecode($keys['receivingKey'], 65);
    if ($receiving[0] !== "\4") genesisE2eeInvalid();
    // OpenSSL validates that the uncompressed point lies on P-256.
    genesisE2eePublicPem(rtrim(strtr(base64_encode(hex2bin('3059301306072a8648ce3d020106082a8648ce3d030107034200') . $receiving), '+/', '-_'), '='));
    return $keys;
}
function genesisE2eeRecoveryKit(mixed $source, string $owner): array
{
    $kit = genesisE2eeExactFields($source, ['protocol','ownerId','authority','protectedKeys']);
    if ($kit['protocol'] !== 1 || $kit['ownerId'] !== $owner) genesisE2eeInvalid();
    genesisE2eePublicKeys($kit['authority']);
    $bundle = genesisE2eeExactFields($kit['protectedKeys'], ['protocol','ownerId','purpose','salt','nonce','ciphertext']);
    if ($bundle['protocol'] !== 1 || $bundle['ownerId'] !== $owner || $bundle['purpose'] !== 'recovery-authority') genesisE2eeInvalid();
    genesisE2eeDecode($bundle['salt'], 32); genesisE2eeDecode($bundle['nonce'], 12); genesisE2eeDecode($bundle['ciphertext'], 16, 65552);
    return $kit;
}

/** First trust is pinned in the independently saved recovery kit, never a server boolean. */
function genesisE2eeBootstrap(string $actor, mixed $source, ?callable $authorizeEnrollment = null): array
{
    $packet = genesisE2eeExactFields($source, ['command','signature']); $command = genesisE2eeCommand($packet['command']);
    $p = genesisE2eeExactFields($command['payload'], ['kind','resourceId','keyId','generation','recoveryKit','recoveryCapsule','deviceKeys','deviceCapsule','selfProof']);
    genesisE2eeIdentifier($p['resourceId']); genesisE2eeIdentifier($p['keyId']); genesisE2eeInteger($p['generation'], 1);
    if ($command['action'] !== 'bootstrap' || $command['ownerId'] !== $actor || $command['expectedRevision'] !== 0
        || $command['checkpointHash'] !== 'genesis' || $command['securityEpoch'] !== 1 || $command['deviceId'] === 'recovery') genesisE2eeInvalid();
    genesisE2eeAccess($actor, $p['kind'], $p['resourceId'], 'manage');
    $kit = genesisE2eeRecoveryKit($p['recoveryKit'], $actor); $keys = genesisE2eePublicKeys($p['deviceKeys']);
    genesisE2eeCapsule($p['deviceCapsule']); genesisE2eeCapsule($p['recoveryCapsule']);
    genesisE2eeVerifyCommand($packet, $kit['authority']['signingKey']);
    // Device possession signs the bootstrap excluding its own proof (recovery signs everything).
    $selfCommand = $command; unset($selfCommand['payload']['selfProof']);
    if (openssl_verify(genesisE2eeCommandBytes($selfCommand), genesisE2eeSignatureDer(genesisE2eeDecode($p['selfProof'], 64)),
        genesisE2eePublicPem($keys['signingKey']), OPENSSL_ALGO_SHA256) !== 1) throw new DomainException('E2EE_UNTRUSTED_DEVICE');
    // A new private resource must create its technical rows and bootstrap in
    // one authorized transaction. This component never commits its caller.
    $db = genesisDb(); $owns=!$db->inTransaction();if($owns)genesisBeginWriteTransaction($db);
    try {
        $existing=genesisE2eeRow($db, 'SELECT * FROM e2ee_scopes WHERE scope_id=? OR (kind=? AND resource_id=?)', [$command['scopeId'],$p['kind'],$p['resourceId']]);
        if($existing) {
            $receipt=genesisE2eeRow($db,'SELECT * FROM e2ee_receipts WHERE scope_id=? AND operation_id=?',[$command['scopeId'],$command['operationId']]);
            if($existing['scope_id']===$command['scopeId'] && $existing['owner_id']===$actor && $receipt
                && hash_equals($receipt['payload_hash'],genesisE2eeCommandHash($command))) {
                $result=json_decode($receipt['result'],true,512,JSON_THROW_ON_ERROR);if($owns)$db->commit();return$result;
            }
            throw new DomainException('E2EE_SCOPE_ALREADY_INITIALIZED');
        }
        if ($authorizeEnrollment !== null) $authorizeEnrollment($actor, $command);
        if ($p['kind'] === 'personal') {
            $user = genesisE2eeRow($db, 'SELECT data_generation FROM users WHERE id=?', [$actor]);
            if ($p['generation'] <= (int)$user['data_generation']) throw new DomainException('E2EE_STALE_GENERATION');
        }
        $hash = genesisE2eeCommandHash($command); $now = genesisNow();
        $db->prepare('INSERT INTO e2ee_scopes(scope_id,owner_id,kind,resource_id,state,directory_revision,crypto_epoch,security_epoch,key_id,generation,
            recovery_signing_key,recovery_receiving_key,recovery_kit,recovery_capsule,checkpoint_hash,created_at,updated_at)
            VALUES(?,?,?,?,\'preparing\',1,1,1,?,?,?,?,?,?,?,?,?)')->execute([$command['scopeId'],$actor,$p['kind'],$p['resourceId'],$p['keyId'],$p['generation'],
                $kit['authority']['signingKey'],$kit['authority']['receivingKey'],genesisE2eeJson($kit),genesisE2eeJson($p['recoveryCapsule']),$hash,$now,$now]);
        $db->prepare("INSERT INTO e2ee_devices(scope_id,device_id,user_id,role,signing_key,receiving_key,root_capsule,enrolled_at) VALUES(?,?,?,'owner',?,?,?,?)")
            ->execute([$command['scopeId'],$command['deviceId'],$actor,$keys['signingKey'],$keys['receivingKey'],genesisE2eeJson($p['deviceCapsule']),$now]);
        $db->prepare('INSERT INTO e2ee_events VALUES(?,1,?,?,?)')->execute([$command['scopeId'],'genesis',$hash,genesisE2eeJson($packet)]);
        $result = ['directoryRevision'=>1,'checkpointHash'=>$hash,'state'=>'preparing'];
        $db->prepare('INSERT INTO e2ee_receipts VALUES(?,?,?,?)')->execute([$command['scopeId'],$command['operationId'],$hash,genesisE2eeJson($result)]);
        if($owns)$db->commit(); return $result;
    } catch (Throwable $error) { if ($owns&&$db->inTransaction()) $db->rollBack(); throw $error; }
}

/** A challenge never approves a key. A live trusted/recovery key must sign its exact contents. */
function genesisE2eeCreateChallenge(string $actor, string $scopeId, string $sessionBinding, array $input): array
{
    genesisE2eeScope($actor, $scopeId);
    genesisE2eeExactFields($input, array_key_exists('requestId',$input)?['deviceId','keys','requestId']:['deviceId','keys']); genesisE2eeIdentifier($input['deviceId']);
    if ($input['deviceId'] === 'recovery') genesisE2eeInvalid();
    $keys = genesisE2eePublicKeys($input['keys']);
    if (strlen($sessionBinding) < 16 || strlen($sessionBinding) > 256) genesisE2eeInvalid();
    $db = genesisDb(); genesisBeginWriteTransaction($db);
    try {
        $requestId=array_key_exists('requestId',$input)?genesisE2eeIdentifier($input['requestId']):null;
        $requestHash=rtrim(strtr(base64_encode(hash('sha256',genesisE2eeCanonical(['scopeId'=>$scopeId,'deviceId'=>$input['deviceId'],'keys'=>$keys,'sessionHash'=>hash('sha256',$sessionBinding)]),true)),'+/','-_'),'=');
        if($requestId!==null){$previous=genesisE2eeRow($db,"SELECT payload_hash,result_json FROM e2ee_service_intents WHERE scope_id=? AND actor_id=? AND action='device-challenge' AND intent_id=?",[$scopeId,$actor,$requestId]);
            if($previous){if(!hash_equals($previous['payload_hash'],$requestHash))throw new DomainException('E2EE_IDEMPOTENCY_CONFLICT');$result=json_decode($previous['result_json'],true,512,JSON_THROW_ON_ERROR);$db->commit();return$result;}}
        $db->prepare('DELETE FROM e2ee_challenges WHERE expires_at<?')->execute([time()]);
        $count = genesisE2eeRow($db, 'SELECT COUNT(*) AS amount FROM e2ee_challenges WHERE scope_id=? AND user_id=? AND consumed=0', [$scopeId,$actor]);
        if ((int)$count['amount'] >= 10) throw new GenesisResourceLimitException(429, 'E2EE_CHALLENGE_LIMIT');
        $scope=genesisE2eeScope($actor,$scopeId);
        $row = ['id'=>bin2hex(random_bytes(16)),'scopeId'=>$scopeId,'userId'=>$actor,'role'=>genesisE2eeDeviceRole($actor,$scope),'sessionHash'=>hash('sha256',$sessionBinding),
            'deviceId'=>$input['deviceId'],'signingKey'=>$keys['signingKey'],'receivingKey'=>$keys['receivingKey'],
            'nonce'=>bin2hex(random_bytes(32)),'expiresAt'=>time()+300];
        $db->prepare('INSERT INTO e2ee_challenges(id,scope_id,user_id,role,session_hash,device_id,signing_key,receiving_key,nonce,expires_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
            ->execute(array_values($row));
        if($requestId!==null)$db->prepare("INSERT INTO e2ee_service_intents VALUES(?,?,'device-challenge',?,?,?)")->execute([$scopeId,$actor,$requestId,$requestHash,genesisE2eeJson($row)]);
        $db->commit(); return $row;
    } catch (Throwable $error) { if ($db->inTransaction()) $db->rollBack(); throw $error; }
}
function genesisE2eeChallengePublic(array $row): array
{
    return ['id'=>$row['id'],'scopeId'=>$row['scope_id'],'userId'=>$row['user_id'],'role'=>$row['role'],'sessionHash'=>$row['session_hash'],
        'deviceId'=>$row['device_id'],'signingKey'=>$row['signing_key'],'receivingKey'=>$row['receiving_key'],
        'nonce'=>$row['nonce'],'expiresAt'=>(int)$row['expires_at']];
}
const GENESIS_E2EE_DIRECTORY_MAX_EVENTS = 2048;
const GENESIS_E2EE_EXTENDED_DIRECTORY_MAX_EVENTS = 2112;
const GENESIS_E2EE_ROTATION_MAX_RECIPIENTS = 256;
const GENESIS_E2EE_EXTENDED_ROTATION_MAX_RECIPIENTS = 257;
const GENESIS_E2EE_DIRECTORY_PAGE_EVENTS = 64;
const GENESIS_E2EE_DIRECTORY_PAGE_BYTES = 4 * 1024 * 1024;
const GENESIS_E2EE_DIRECTORY_MAX_BYTES = 64 * 1024 * 1024;

function genesisE2eeExtendedDirectoryClient(): bool
{
    return ($_SERVER['HTTP_X_GENESIS_DIRECTORY_PROTOCOL'] ?? '') === '2';
}

function genesisE2eeRequireDirectoryProtocol(array $scope): void
{
    if ((int)$scope['directory_revision'] > GENESIS_E2EE_DIRECTORY_MAX_EVENTS && !genesisE2eeExtendedDirectoryClient()) {
        throw new GenesisResourceLimitException(409, 'E2EE_UPGRADE_REQUIRED');
    }
    if ((int)($scope['recovery_replaced_at_revision'] ?? 0) > 0 && ($_SERVER['HTTP_X_GENESIS_RECOVERY_PROTOCOL'] ?? '') !== '2') {
        throw new GenesisResourceLimitException(409, 'E2EE_UPGRADE_REQUIRED');
    }
}

function genesisE2eeIsProtectiveRotation(array $command): bool
{
    return in_array($command['action'], ['rotate', 'rotate-membership'], true)
        && is_array($command['payload']['revokedDeviceIds'] ?? null)
        && $command['payload']['revokedDeviceIds'] !== [];
}

function genesisE2eeDirectoryEventLimit(array $scope, array $command): int
{
    return genesisE2eeExtendedDirectoryClient() &&
        ((int)$scope['directory_revision'] > GENESIS_E2EE_DIRECTORY_MAX_EVENTS || genesisE2eeIsProtectiveRotation($command))
        ? GENESIS_E2EE_EXTENDED_DIRECTORY_MAX_EVENTS : GENESIS_E2EE_DIRECTORY_MAX_EVENTS;
}

function genesisE2eeCheckpointEvent(PDO $db, array &$scope, array $packet): void
{
    $next = (int)$scope['directory_revision'] + 1;
    if ($next > genesisE2eeDirectoryEventLimit($scope, $packet['command'])) {
        throw new GenesisResourceLimitException(413, 'E2EE_DIRECTORY_CAPACITY');
    }
    $encoded = genesisE2eeJson($packet);
    if (($next > GENESIS_E2EE_DIRECTORY_MAX_EVENTS || $packet['command']['action'] === 'replace-recovery') &&
        genesisE2eeDirectoryWireBytes($db, $scope['scope_id']) + strlen($encoded) + 1 > GENESIS_E2EE_DIRECTORY_MAX_BYTES) {
        throw new GenesisResourceLimitException(413, 'E2EE_DIRECTORY_CAPACITY');
    }
    $hash = rtrim(strtr(base64_encode(hash('sha256', $scope['checkpoint_hash'] . "\0" . genesisE2eeCommandHash($packet['command']), true)), '+/', '-_'), '=');
    $db->prepare('INSERT INTO e2ee_events VALUES(?,?,?,?,?)')->execute([$scope['scope_id'],$next,$scope['checkpoint_hash'],$hash,$encoded]);
    $db->prepare('UPDATE e2ee_scopes SET directory_revision=?,checkpoint_hash=?,updated_at=? WHERE scope_id=?')
        ->execute([$next,$hash,genesisNow(),$scope['scope_id']]);
    $scope['directory_revision']=$next; $scope['checkpoint_hash']=$hash;
}

/** All verification, ACL, epoch, replay and compare-and-swap checks share one SQLite write lock. */
function genesisE2eeExecute(string $actor, mixed $source, string $sessionBinding, ?callable $authorizeEnrollment = null): array
{
    $packet=genesisE2eeExactFields($source,['command','signature']);$command=genesisE2eeCommand($packet['command']);
    if(str_starts_with($command['action'],'migration-'))return genesisE2eeWithPersonalIo($actor,true,static fn():array=>genesisE2eeExecuteLocked($actor,$source,$sessionBinding,null,$authorizeEnrollment));
    return genesisE2eeExecuteLocked($actor,$source,$sessionBinding,null,$authorizeEnrollment);
}
function genesisE2eeExecuteLocked(string $actor,mixed $source,string $sessionBinding,?string $membershipHash=null,?callable $authorizeEnrollment=null): array
{
    $packet = genesisE2eeExactFields($source, ['command','signature']); $c = genesisE2eeCommand($packet['command']);
    $db = genesisDb();$owns=!$db->inTransaction();if(($membershipHash!==null)===$owns)throw new LogicException('E2EE_TRANSACTION_CONTEXT_INVALID');
    if($c['action']==='rotate-membership'&&$membershipHash===null)throw new DomainException('E2EE_MEMBERSHIP_BATCH_REQUIRED');
    if($c['action']==='product-commit-bound'&&($membershipHash===null||($c['payload']['membershipHash']??null)!==$membershipHash))throw new DomainException('E2EE_MEMBERSHIP_BATCH_REQUIRED');
    if($c['action']==='membership-template-publication')throw new DomainException('E2EE_MEMBERSHIP_BATCH_REQUIRED');
    if($owns)genesisBeginWriteTransaction($db);
    try {
        $scope = genesisE2eeScope($actor, $c['scopeId']);
        if ($c['ownerId'] !== $scope['owner_id']) throw new DomainException('E2EE_CONTEXT_MISMATCH');
        $recovery = $c['deviceId'] === 'recovery';
        $device = $recovery ? false : genesisE2eeRow($db, 'SELECT * FROM e2ee_devices WHERE scope_id=? AND device_id=?', [$c['scopeId'],$c['deviceId']]);
        if (!$recovery && (!$device || $device['revoked'] || ($device['user_id'] !== $actor && $c['action'] !== 'enroll'))) throw new DomainException('E2EE_REVOKED_DEVICE');
        if ($recovery && $actor !== $scope['owner_id'] && $c['action']!=='enroll') throw new GenesisResourceLimitException(403,'E2EE_SCOPE_FORBIDDEN');
        if(!in_array($c['action'],['put','cancel-put','product-commit','product-commit-bound','product-approve','stoicheion-grant','advice-issue','shared-invitations-issue','shared-invitation-revoke'],true))genesisE2eeRequireDirectoryAuthority($scope,$device,$recovery);
        genesisE2eeVerifyCommand($packet, $recovery ? $scope['recovery_signing_key'] : $device['signing_key']);
        $fingerprint = genesisE2eeCommandHash($c);
        $receipt = genesisE2eeRow($db, 'SELECT * FROM e2ee_receipts WHERE scope_id=? AND operation_id=?', [$c['scopeId'],$c['operationId']]);
        if ($receipt) {
            if (!hash_equals($receipt['payload_hash'],$fingerprint)) throw new DomainException('E2EE_IDEMPOTENCY_CONFLICT');
            $result=json_decode($receipt['result'],true,512,JSON_THROW_ON_ERROR);if($owns)$db->commit(); return $result;
        }
        genesisE2eeRequireDirectoryProtocol($scope);
        if ($c['action']==='migration-cancel' && array_key_exists('pendingCommitId',$c['payload'])) {
            if ($recovery) throw new DomainException('E2EE_DEVICE_REQUIRED');
            genesisE2eeAccess($actor,$scope['kind'],$scope['resource_id'],'manage');
            $accepted=genesisE2eeCommitReceiptForCancellation($db,$c);
            if ($accepted!==null) {
                $db->prepare('INSERT INTO e2ee_receipts VALUES(?,?,?,?)')->execute([$c['scopeId'],$c['operationId'],$fingerprint,genesisE2eeJson($accepted)]);
                if($owns)$db->commit();
                return $accepted;
            }
        }
        if ($authorizeEnrollment !== null && !in_array($scope['state'], ['active','retirement'], true)
            && !in_array($c['action'], ['enroll','migration-cancel','migration-cancel-start'], true)
            && !genesisE2eeEnrollmentAllowed($actor, genesisConfig())) throw new GenesisResourceLimitException(503,'E2EE_PILOT_DISABLED');
        if ($c['securityEpoch'] !== (int)$scope['security_epoch']) throw new DomainException('E2EE_STALE_EPOCH');
        if ($c['expectedRevision'] !== (int)$scope['directory_revision']) throw new DomainException('E2EE_DIRECTORY_CONFLICT');
        if (!hash_equals($scope['checkpoint_hash'],$c['checkpointHash'])) throw new DomainException('E2EE_CHECKPOINT_MISMATCH');
        // A legacy directory stays compatible until its first protective extension.
        $active = in_array($scope['state'], ['active','retirement'], true);
        $eventLimit = genesisE2eeDirectoryEventLimit($scope, $c);
        $extended = $eventLimit === GENESIS_E2EE_EXTENDED_DIRECTORY_MAX_EVENTS;
        $directoryLimit = match ($c['action']) {
            'enroll' => $eventLimit - ($extended ? 8 : ($active ? 1 : 2)),
            'migration-commit' => GENESIS_E2EE_DIRECTORY_MAX_EVENTS - 1,
            'rotate', 'rotate-membership' => $eventLimit - ($extended && !genesisE2eeIsProtectiveRotation($c) ? 8 : 0),
            default => null,
        };
        if ($directoryLimit !== null && (int)$scope['directory_revision'] >= $directoryLimit) {
            throw new GenesisResourceLimitException(413, 'E2EE_DIRECTORY_CAPACITY');
        }
        $templateRosters=[];
        if($scope['kind']==='project' && in_array($c['action'],['enroll','rotate','rotate-membership'],true)){
            require_once __DIR__.'/e2ee-template-membership.php';
            $templateRosters=genesisE2eeTemplateRostersForResources($db,[$scope['resource_id']],[]);
        }
        $p = $c['payload'];
        if ($c['action'] === 'enroll') {
            // The submitter is the candidate session; approval may be signed by a different trusted device.
            // Only the independently pinned owner's device/recovery may approve it.
            genesisE2eeExactFields($p, ['challenge','capsule','historyCapsules','selfProof']); genesisE2eeCapsule($p['capsule']);
            $epochs=genesisE2eeEpochKeys($db,$c['scopeId']);
            if(!is_array($p['historyCapsules'])||!array_is_list($p['historyCapsules'])||count($p['historyCapsules'])!==count($epochs)-1)throw new DomainException('E2EE_HISTORY_INCOMPLETE');
            $history=[];
            foreach($p['historyCapsules'] as $grant) {
                genesisE2eeExactFields($grant,['cryptoEpoch','keyId','capsule']);$epoch=genesisE2eeInteger($grant['cryptoEpoch'],1);genesisE2eeCapsule($grant['capsule']);
                if($epoch>=(int)$scope['crypto_epoch']||isset($history[$epoch])||($epochs[$epoch]??null)!==$grant['keyId'])throw new DomainException('E2EE_HISTORY_INCOMPLETE');
                $history[$epoch]=true;
            }
            $challenge = genesisE2eeExactFields($p['challenge'], ['id','scopeId','userId','role','sessionHash','deviceId','signingKey','receivingKey','nonce','expiresAt']);
            $stored = genesisE2eeRow($db, 'SELECT * FROM e2ee_challenges WHERE id=? AND scope_id=?', [$challenge['id'],$c['scopeId']]);
            if (!$stored || $stored['consumed'] || (int)$stored['expires_at'] < time()
                || $stored['user_id'] !== $actor || $stored['role']!==genesisE2eeDeviceRole($actor,$scope) || !hash_equals($stored['session_hash'], hash('sha256',$sessionBinding))
                || genesisE2eeCanonical(genesisE2eeChallengePublic($stored)) !== genesisE2eeCanonical($challenge)) throw new DomainException('E2EE_CHALLENGE_INVALID');
            if(openssl_verify("GENESIS-E2EE-ENROLLMENT\0v1\0".genesisE2eeCanonical($challenge),genesisE2eeSignatureDer(genesisE2eeDecode($p['selfProof'],64)),
                genesisE2eePublicPem($stored['signing_key']),OPENSSL_ALGO_SHA256)!==1)throw new DomainException('E2EE_UNTRUSTED_DEVICE');
            if (genesisE2eeRow($db,'SELECT 1 FROM e2ee_devices WHERE scope_id=? AND device_id=?',[$c['scopeId'],$stored['device_id']])) throw new DomainException('E2EE_DEVICE_ALREADY_KNOWN');
            $activeDevices = genesisE2eeRow($db, 'SELECT COUNT(*) AS count FROM e2ee_devices WHERE scope_id=? AND revoked=0', [$c['scopeId']]);
            if ((int)$activeDevices['count'] >= GENESIS_E2EE_ROTATION_MAX_RECIPIENTS) {
                throw new GenesisResourceLimitException(413, 'E2EE_DIRECTORY_CAPACITY');
            }
            $db->prepare('INSERT INTO e2ee_devices(scope_id,device_id,user_id,role,signing_key,receiving_key,root_capsule,enrolled_at) VALUES(?,?,?,?,?,?,?,?)')
                ->execute([$c['scopeId'],$stored['device_id'],$actor,$stored['role'],$stored['signing_key'],$stored['receiving_key'],genesisE2eeJson($p['capsule']),genesisNow()]);
            $db->prepare('UPDATE e2ee_challenges SET consumed=1 WHERE id=?')->execute([$stored['id']]);
            genesisE2eeCheckpointEvent($db,$scope,$packet);
            $result=['directoryRevision'=>$scope['directory_revision'],'checkpointHash'=>$scope['checkpoint_hash']];
        } elseif (in_array($c['action'],['rotate','rotate-membership'],true)) {
            genesisE2eeAccess($actor,$scope['kind'],$scope['resource_id'],'manage');
            if (!in_array($scope['state'],['active','retirement'],true)) throw new DomainException('E2EE_NOT_ACTIVE');
            $fields=['revokedDeviceIds','cryptoEpoch','securityEpoch','keyId','capsules','recoveryCapsule','retiredManifestHash','retiredObjectCount'];
            if($c['action']==='rotate-membership')$fields=[...$fields,'membershipHash','roleChanges'];genesisE2eeExactFields($p,$fields);
            if($c['action']==='rotate-membership'&&($membershipHash===null||$p['membershipHash']!==$membershipHash))throw new DomainException('E2EE_MEMBERSHIP_BATCH_REQUIRED');
            $retired=genesisE2eeManifest($db,$scope);genesisE2eeDecode($p['retiredManifestHash'],32);genesisE2eeInteger($p['retiredObjectCount']);
            if($retired['manifestHash']!==$p['retiredManifestHash']||$retired['objectCount']!==$p['retiredObjectCount'])throw new DomainException('E2EE_MANIFEST_MISMATCH');
            $recipientLimit = genesisE2eeExtendedDirectoryClient()
                ? GENESIS_E2EE_EXTENDED_ROTATION_MAX_RECIPIENTS : GENESIS_E2EE_ROTATION_MAX_RECIPIENTS;
            if (!is_array($p['revokedDeviceIds']) || !array_is_list($p['revokedDeviceIds']) || count($p['revokedDeviceIds'])>256
                || !is_array($p['capsules']) || !array_is_list($p['capsules']) || count($p['capsules'])>$recipientLimit
                || $p['cryptoEpoch']!==(int)$scope['crypto_epoch']+1 || $p['securityEpoch']!==(int)$scope['security_epoch']+1
                || in_array(genesisE2eeIdentifier($p['keyId']),genesisE2eeEpochKeys($db,$c['scopeId']),true)) genesisE2eeInvalid();
            genesisE2eeCapsule($p['recoveryCapsule']);
            $revoked=[];
            foreach($p['revokedDeviceIds'] as $id) { genesisE2eeIdentifier($id);if(isset($revoked[$id]))genesisE2eeInvalid();$revoked[$id]=true; }
            $q=$db->prepare('SELECT * FROM e2ee_devices WHERE scope_id=? AND revoked=0 ORDER BY device_id');$q->execute([$c['scopeId']]);$current=$q->fetchAll();$q->closeCursor();
            $known=array_column($current,null,'device_id');foreach($revoked as $id=>$_)if(!isset($known[$id]))genesisE2eeInvalid();
            $roles=[];
            if($c['action']==='rotate-membership'){
                if(!is_array($p['roleChanges'])||!array_is_list($p['roleChanges'])||count($p['roleChanges'])>$recipientLimit)throw new InvalidArgumentException('E2EE_MEMBERSHIP_ROLE_INVALID');
                foreach($p['roleChanges'] as $change){genesisE2eeExactFields($change,['deviceId','role']);$id=genesisE2eeIdentifier($change['deviceId']);if(isset($roles[$id])||!isset($known[$id])||isset($revoked[$id])||!in_array($change['role'],['owner','writer','commenter','reader'],true))throw new DomainException('E2EE_MEMBERSHIP_ROLE_INVALID');$roles[$id]=$change['role'];}
                foreach($known as $id=>$entry){$role=null;try{$role=genesisE2eeDeviceRole($entry['user_id'],$scope);}catch(GenesisSharedAccessException|GenesisResourceLimitException $error){if(!in_array($error->status,[403,404],true))throw$error;}
                    if($role===null){if(!isset($revoked[$id]))throw new DomainException('E2EE_MEMBERSHIP_ROTATION_INCOMPLETE');}
                    elseif(isset($revoked[$id])||($roles[$id]??null)!==$role)throw new DomainException('E2EE_MEMBERSHIP_ROLE_INVALID');}
            }
            $capsules=[];
            foreach($p['capsules'] as $entry) {
                genesisE2eeExactFields($entry,['deviceId','capsule']);$id=genesisE2eeIdentifier($entry['deviceId']);genesisE2eeCapsule($entry['capsule']);
                if(isset($capsules[$id]) || !isset($known[$id]) || isset($revoked[$id]) || genesisE2eeJson($entry['capsule'])===$known[$id]['root_capsule'])genesisE2eeInvalid();
                $capsules[$id]=$entry['capsule'];
            }
            if(count($capsules)!==count($known)-count($revoked) || $capsules===[])throw new DomainException('E2EE_ROTATION_INCOMPLETE');
            genesisE2eeRetireManifest($db,$scope,$retired,(int)$scope['crypto_epoch']);
            foreach($current as $entry) {
                $id=$entry['device_id'];
                if(isset($revoked[$id])) {
                    $db->prepare('UPDATE e2ee_devices SET revoked=1 WHERE scope_id=? AND device_id=?')->execute([$c['scopeId'],$id]);
                    // Invalidate every account session for this device's owner; surviving devices
                    // reauthenticate but retain their independently wrapped new root.
                    $db->prepare('UPDATE users SET security_epoch=security_epoch+1 WHERE id=?')->execute([$entry['user_id']]);
                } else $db->prepare('UPDATE e2ee_devices SET root_capsule=?,role=? WHERE scope_id=? AND device_id=?')->execute([genesisE2eeJson($capsules[$id]),$roles[$id]??$entry['role'],$c['scopeId'],$id]);
            }
            $db->prepare('UPDATE e2ee_scopes SET crypto_epoch=?,security_epoch=?,key_id=?,recovery_capsule=?,seal_count=0 WHERE scope_id=?')
                ->execute([$p['cryptoEpoch'],$p['securityEpoch'],$p['keyId'],genesisE2eeJson($p['recoveryCapsule']),$c['scopeId']]);
            genesisE2eeCheckpointEvent($db,$scope,$packet);
            $result=['directoryRevision'=>$scope['directory_revision'],'checkpointHash'=>$scope['checkpoint_hash'],
                'cryptoEpoch'=>$p['cryptoEpoch'],'securityEpoch'=>$p['securityEpoch'],'signInRequired'=>$revoked!==[]];
        } elseif ($c['action'] === 'cancel-put') {
            if($recovery)throw new DomainException('E2EE_DEVICE_REQUIRED');
            genesisE2eeExactFields($p,['original']);$original=genesisE2eeExactFields($p['original'],['command','signature']);
            $old=genesisE2eeCommand($original['command']);
            if($old['action']!=='put'||$old['ownerId']!==$scope['owner_id']||$old['scopeId']!==$scope['scope_id']
              ||$old['deviceId']!==$c['deviceId']||$old['operationId']===$c['operationId'])throw new DomainException('E2EE_CONTEXT_MISMATCH');
            genesisE2eeVerifyCommand($original,$device['signing_key']);$oldHash=genesisE2eeCommandHash($old);
            $oldReceipt=genesisE2eeRow($db,'SELECT * FROM e2ee_receipts WHERE scope_id=? AND operation_id=?',[$c['scopeId'],$old['operationId']]);
            if($oldReceipt) {
                if(!hash_equals($oldHash,$oldReceipt['payload_hash']))throw new DomainException('E2EE_IDEMPOTENCY_CONFLICT');
                $oldResult=json_decode($oldReceipt['result'],true,512,JSON_THROW_ON_ERROR);
            } else {
                // An operation tombstone shares this writer lock with puts. A delayed
                // original request can never race a newly prepared replacement.
                $oldResult=['cancelled'=>true];$db->prepare('INSERT INTO e2ee_receipts VALUES(?,?,?,?)')->execute([$c['scopeId'],$old['operationId'],$oldHash,genesisE2eeJson($oldResult)]);
            }
            $result=['operationReceipt'=>['payloadHash'=>$oldHash,'result'=>$oldResult]];
        } elseif(in_array($c['action'],['product-bootstrap-start','product-bootstrap-stage','product-bootstrap-complete'],true)){
            if($recovery||$device['role']!=='owner')throw new DomainException('E2EE_OWNER_REQUIRED');require_once __DIR__.'/e2ee-product-bootstrap.php';$result=genesisE2eeProductBootstrap($db,$actor,$scope,$c,$packet);
        } elseif(in_array($c['action'],['product-commit','product-commit-bound','product-approve'],true)){
            if($recovery)throw new DomainException('E2EE_DEVICE_REQUIRED');
            if(in_array($c['action'],['product-commit','product-commit-bound'],true)){
                if(!is_array($p['operations']??null))throw new InvalidArgumentException('E2EE_PRODUCT_BATCH_INVALID');
                foreach($p['operations'] as $operation){$comment=in_array($operation['kind']??null,['comment','project-comment'],true);
                    if(!in_array($device['role'],$comment?['owner','writer','commenter']:['owner','writer'],true))throw new GenesisResourceLimitException(403,'E2EE_WRITE_FORBIDDEN');}
            }
            require_once __DIR__.'/e2ee-product.php';$result=genesisE2eeProductService($db,$actor,$scope,$c,$packet);
        } elseif ($c['action'] === 'resource-create-prepare') {
            if($recovery||$device['role']!=='owner')throw new DomainException('E2EE_DEVICE_REQUIRED');
            require_once __DIR__.'/e2ee-resource-create.php';$result=genesisE2eePreparePrivateResource($db,$actor,$scope,$c,$authorizeEnrollment);
        } elseif ($c['action'] === 'resource-create-resolve') {
            if($recovery||$device['role']!=='owner')throw new DomainException('E2EE_DEVICE_REQUIRED');
            require_once __DIR__.'/e2ee-resource-create.php';$result=genesisE2eeResolvePrivateProjectCreation($db,$actor,$scope,$c);
        } elseif (in_array($c['action'],['shared-invitations-issue','shared-invitation-revoke'],true)) {
            // Routing requires a current device plus current business invitation
            // permission. It never changes the directory or grants content keys.
            if($recovery)throw new DomainException('E2EE_DEVICE_REQUIRED');
            require_once __DIR__.'/e2ee-shared-invitations.php';$result=genesisE2eeSharedInvitationsService($db,$actor,$scope,$c);
        } elseif ($c['action'] === 'shared-invitation-respond') {
            if($recovery||$device['role']!=='owner')throw new DomainException('E2EE_DEVICE_REQUIRED');
            require_once __DIR__.'/e2ee-invitation-responses.php';$result=genesisE2eeInvitationRespond($db,$actor,$scope,$c);
        } elseif ($c['action'] === 'advice-issue') {
            if($recovery||$device['role']!=='owner')throw new DomainException('E2EE_DEVICE_REQUIRED');
            require_once __DIR__.'/e2ee-advice-product.php';$result=genesisE2eeAdviceIssue($db,$actor,$scope,$p);
        } elseif ($c['action'] === 'stoicheion-grant') {
            if($recovery||$device['role']!=='owner')throw new DomainException('E2EE_DEVICE_REQUIRED');
            require_once __DIR__.'/e2ee-stoicheion-product.php';$result=genesisE2eeStoicheionGrant($db,$actor,$scope,$p);
        } elseif ($c['action'] === 'aurora-result') {
            if($recovery)throw new DomainException('E2EE_DEVICE_REQUIRED');
            require_once __DIR__.'/e2ee-aurora.php';
            $result=genesisE2eeAuroraResult($db,$actor,$scope,$p);
        } elseif ($c['action'] === 'put') {
            if ($recovery) throw new DomainException('E2EE_DEVICE_REQUIRED');
            genesisE2eeExactFields($p,['envelope','expectedObjectRevision','migrationId','fence']);
            $expected=genesisE2eeInteger($p['expectedObjectRevision']); $envelope=genesisE2eeValidateEnvelope($p['envelope']); $ctx=$envelope['context'];
            if($ctx['domain']==='aurora'&&str_starts_with($ctx['objectId'],'aurora-result-live:')&&$expected!==0)throw new DomainException('AURORA_RESULT_IMMUTABLE');
            if(str_starts_with($ctx['objectId'],'product-version:')&&$expected!==0)throw new DomainException('E2EE_PRODUCT_VERSION_IMMUTABLE');
            if($expected!==0&&$ctx['domain']==='shared-project'&&str_starts_with($ctx['objectId'],'protected-template:'))
                throw new DomainException('E2EE_PROTECTED_TEMPLATE_IMMUTABLE');
            if($expected!==0&&$ctx['domain']==='attachment'&&preg_match('/\A[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}:[0-9]{6}\z/D',$ctx['objectId'])===1)
                throw new DomainException('E2EE_ATTACHMENT_CHUNK_IMMUTABLE');
            if($ctx['domain']==='stoicheion'&&str_starts_with($ctx['objectId'],'stoicheion-live:')&&$expected!==0)throw new DomainException('E2EE_STOICHEION_IMMUTABLE');
            if($ctx['domain']==='workspace'&&str_starts_with($ctx['objectId'],'advice-live:')&&$expected!==0)throw new DomainException('E2EE_ADVICE_IMMUTABLE');
            if($expected!==0&&(str_starts_with($ctx['objectId'],'private-table:')||str_starts_with($ctx['objectId'],'private-path:')||str_starts_with($ctx['objectId'],'private-file:')))throw new DomainException('E2EE_MIGRATED_ORIGINAL_IMMUTABLE');
            $comment=$ctx['domain']==='shared-comment';
            if($comment && $expected!==0)throw new GenesisResourceLimitException(403,'E2EE_COMMENT_IMMUTABLE');
            genesisE2eeAccess($actor,$scope['kind'],$scope['resource_id'],$comment?'comment':'write');
            if(!in_array($device['role'],$comment?['owner','writer','commenter']:['owner','writer'],true))throw new GenesisResourceLimitException(403,'E2EE_WRITE_FORBIDDEN');
            if(!in_array($ctx['domain'],genesisE2eeAllowedContentDomains($scope['kind']),true))
                throw new DomainException('E2EE_CONTEXT_MISMATCH');
            if ($ctx['ownerId']!==$scope['owner_id'] || $ctx['scopeId']!==$scope['scope_id'] || $ctx['deviceId']!==$c['deviceId']
                || $ctx['operationId']!==$c['operationId'] || $ctx['cryptoEpoch']!==(int)$scope['crypto_epoch'] || $ctx['securityEpoch']!==(int)$scope['security_epoch']
                || $ctx['keyId']!==$scope['key_id'] || $ctx['dataGeneration']!==(int)$scope['generation'] || $ctx['revision']!==$expected+1)
                throw new DomainException('E2EE_CONTEXT_MISMATCH');
            genesisE2eeVerifyEnvelope($envelope,$ctx,genesisE2eePublicPem($device['signing_key']));
            if (!in_array($scope['state'],['active','retirement'],true)) {
                $lease=genesisE2eeRequireLease($db,$scope,$c['deviceId']);
                if($p['migrationId']!==$lease['migration_id'] || genesisE2eeInteger($p['fence'],1)!==(int)$lease['fence'])throw new DomainException('E2EE_MIGRATION_FENCED');
            } elseif($p['migrationId']!==null || $p['fence']!==0)genesisE2eeInvalid();
            if ($scope['state']==='verified') throw new DomainException('E2EE_MIGRATION_SEALED');
            $stored=genesisE2eeRow($db,'SELECT revision,LENGTH(CAST(envelope AS BLOB)) AS envelope_bytes FROM e2ee_objects WHERE scope_id=? AND generation=? AND domain=? AND object_id=?',[$c['scopeId'],$scope['generation'],$ctx['domain'],$ctx['objectId']]);
            if (($stored?(int)$stored['revision']:0)!==$expected) throw new DomainException('E2EE_OBJECT_CONFLICT');
            $encoded=genesisE2eeJson($envelope);
            genesisE2eeCheckObjectCapacity($db,$scope,$stored,strlen($encoded));
            if ((int)$scope['seal_count']>=4294967296) throw new DomainException('E2EE_ROTATION_REQUIRED');
            $hash=rtrim(strtr(base64_encode(hash('sha256',genesisE2eeSignatureData($envelope),true)),'+/','-_'),'=');
            $db->prepare('INSERT INTO e2ee_objects VALUES(?,?,?,?,?,?,?) ON CONFLICT(scope_id,generation,domain,object_id) DO UPDATE SET revision=excluded.revision,envelope=excluded.envelope,payload_hash=excluded.payload_hash')
                ->execute([$c['scopeId'],$scope['generation'],$ctx['domain'],$ctx['objectId'],$ctx['revision'],$encoded,$hash]);
            $db->prepare('UPDATE e2ee_scopes SET seal_count=seal_count+1 WHERE scope_id=?')->execute([$c['scopeId']]);
            $result=['revision'=>$ctx['revision'],'payloadHash'=>$hash,'generation'=>(int)$scope['generation']];
        } elseif (in_array($c['action'],['migration-start','migration-resume','migration-verify','migration-commit','migration-cancel','migration-cancel-start'],true)) {
            if ($recovery) throw new DomainException('E2EE_DEVICE_REQUIRED');
            genesisE2eeAccess($actor,$scope['kind'],$scope['resource_id'],'manage');
            if ($c['action'] === 'migration-start' && $authorizeEnrollment !== null) $authorizeEnrollment($actor, $c);
            $result=genesisE2eeMigrationCommand($db,$scope,$c,$packet);
        } else throw new InvalidArgumentException('E2EE_UNKNOWN_ACTION');
        if($templateRosters && $templateRosters!==genesisE2eeTemplateRostersForResources($db,[$scope['resource_id']],[]))
            throw new DomainException('E2EE_TEMPLATE_REKEY_REQUIRED');
        $db->prepare('INSERT INTO e2ee_receipts VALUES(?,?,?,?)')->execute([$c['scopeId'],$c['operationId'],$fingerprint,genesisE2eeJson($result)]);
        if($owns)$db->commit(); return $result;
    } catch (Throwable $error) { if ($owns&&$db->inTransaction()) $db->rollBack(); throw $error; }
}

function genesisE2eeMigrationLease(PDO $db, string $scopeId): array|false
{
    return genesisE2eeRow($db, 'SELECT m.*, r.review_hash, r.checkpoint_hash AS review_checkpoint_hash,
        r.directory_revision AS review_directory_revision, r.sources_json AS review_sources FROM e2ee_migrations m
        LEFT JOIN e2ee_reviewed_template_leases r ON r.scope_id=m.scope_id AND r.migration_id=m.migration_id
        WHERE m.scope_id=?', [$scopeId]);
}

function genesisE2eeRequireLease(PDO $db,array $scope,string $device): array
{
    $lease=genesisE2eeMigrationLease($db,$scope['scope_id']);
    if (!$lease || (int)$lease['lease_until']<time() || $lease['device_id']!==$device
        ||(int)$lease['target_generation']!==(int)$scope['generation']) throw new DomainException('E2EE_MIGRATION_FENCED');
    if(genesisE2eeRow($db,'SELECT 1 FROM e2ee_migration_cancellations WHERE scope_id=? AND migration_id=?',[$scope['scope_id'],$lease['migration_id']]))
        throw new DomainException('E2EE_MIGRATION_CANCELLED');
    if ($lease['review_hash'] === null) genesisE2eeRequireTemplateMigrationBoundary($db, $scope);
    else {
        require_once __DIR__.'/e2ee-reviewed-template-lease.php';
        genesisE2eeRequireTemplateLeaseAnchors($db, $scope, $lease);
    }
    if($scope['kind']==='personal') {
        $legacy=genesisE2eeRow($db,'SELECT data_generation FROM users WHERE id=?',[$scope['resource_id']]);
        if(!$legacy||(int)$scope['generation']<=(int)$legacy['data_generation'])throw new DomainException('E2EE_STALE_GENERATION');
    }
    return $lease;
}
function genesisE2eeObjectHeads(PDO $db,array $scope): array
{
    $q=$db->prepare('SELECT domain,object_id AS objectId,revision,payload_hash AS payloadHash FROM e2ee_objects WHERE scope_id=? AND generation=? ORDER BY domain,object_id');
    $q->execute([$scope['scope_id'],$scope['generation']]); $objects=$q->fetchAll(); $q->closeCursor();
    if(count($objects)>10000)throw new GenesisResourceLimitException(413,'E2EE_SCOPE_OBJECT_LIMIT');return $objects;
}
function genesisE2eeMigrationStartPayload(mixed $value): array
{
    $fields=['migrationId','sourceHash'];
    if(is_array($value)&&array_key_exists('templateReviewHash',$value))$fields[]='templateReviewHash';
    $p=genesisE2eeExactFields($value,$fields);
    genesisE2eeIdentifier($p['migrationId']);genesisE2eeDecode($p['sourceHash'],32);
    if(count($fields)===3)genesisE2eeDecode($p['templateReviewHash'],32);
    return $p;
}

/** Resolve only the exact signed commit already in the append-only directory.
 * The caller holds the same SQLite write lock as commit and cancellation. */
function genesisE2eeCommitReceiptForCancellation(PDO $db,array $c): ?array
{
    $fields=['migrationId','fence','pendingCommitId','pendingCommitHash'];
    if(array_key_exists('pendingResumeId',$c['payload']))$fields[]='pendingResumeId';
    $p=genesisE2eeExactFields($c['payload'],$fields);
    genesisE2eeIdentifier($p['migrationId']);genesisE2eeInteger($p['fence'],1);
    $id=genesisE2eeIdentifier($p['pendingCommitId']);genesisE2eeDecode($p['pendingCommitHash'],32);
    if(array_key_exists('pendingResumeId',$p) && in_array(genesisE2eeIdentifier($p['pendingResumeId']),[$id,$c['operationId']],true))
        throw new DomainException('E2EE_IDEMPOTENCY_CONFLICT');
    if ($id===$c['operationId']) throw new DomainException('E2EE_IDEMPOTENCY_CONFLICT');
    $receipt=genesisE2eeRow($db,'SELECT payload_hash,result FROM e2ee_receipts WHERE scope_id=? AND operation_id=?',[$c['scopeId'],$id]);
    if (!$receipt) return null;
    if (!hash_equals($receipt['payload_hash'],$p['pendingCommitHash'])) throw new DomainException('E2EE_IDEMPOTENCY_CONFLICT');
    $event=genesisE2eeRow($db,'SELECT signed_command FROM e2ee_events WHERE scope_id=? AND revision=?',[$c['scopeId'],$c['expectedRevision']+1]);
    $old=$event?json_decode($event['signed_command'],true,512,JSON_THROW_ON_ERROR)['command']:null;
    if (!$old || $old['action']!=='migration-commit' || $old['operationId']!==$id
        || $old['ownerId']!==$c['ownerId'] || $old['scopeId']!==$c['scopeId'] || $old['deviceId']!==$c['deviceId']
        || $old['securityEpoch']!==$c['securityEpoch'] || $old['checkpointHash']!==$c['checkpointHash']
        || $old['payload']['migrationId']!==$p['migrationId'] || $old['payload']['fence']!==$p['fence']
        || !hash_equals(genesisE2eeCommandHash($old),$p['pendingCommitHash'])) throw new DomainException('E2EE_CONTEXT_MISMATCH');
    return json_decode($receipt['result'],true,512,JSON_THROW_ON_ERROR);
}

/** A lost renewal may have advanced the lease once. Its immutable receipt
 * must belong to this exact previous commit, checkpoint, device and fence. */
function genesisE2eeCancellationFence(PDO $db,array $c,array $lease): int
{
    $p=$c['payload'];$fence=genesisE2eeInteger($p['fence'],1);
    if(!isset($p['pendingResumeId']) || (int)$lease['fence']!==$fence+1)return $fence;
    $resume=$c;$resume['action']='migration-resume';$resume['operationId']=$p['pendingResumeId'];
    $resume['payload']=['migrationId'=>$p['migrationId'],'fence'=>$fence,'sourceHash'=>$lease['source_hash'],
        'pendingOperationId'=>$p['pendingCommitId'],'pendingHash'=>$p['pendingCommitHash']];
    $row=genesisE2eeRow($db,'SELECT payload_hash,result FROM e2ee_receipts WHERE scope_id=? AND operation_id=?',[$c['scopeId'],$resume['operationId']]);
    if(!$row || !hash_equals($row['payload_hash'],genesisE2eeCommandHash($resume)))return $fence;
    $result=json_decode($row['result'],true,512,JSON_THROW_ON_ERROR);
    return $result['fence']===$fence+1 && $result['pendingReceipt']===null ? $fence+1 : $fence;
}

function genesisE2eeMigrationCommand(PDO $db,array &$scope,array $c,array $packet): array
{
    $p=$c['payload'];
    if (in_array($scope['state'],['active','retirement'],true)) throw new DomainException('E2EE_ALREADY_ACTIVE');
    if($c['action']==='migration-cancel-start'){
        // Resolve a start whose outcome was lost WITHOUT starting it afresh.
        // Both the original operation tombstone and permanent attempt
        // cancellation share this same write lock with starts/resumes/commits.
        genesisE2eeExactFields($p,['original']);$original=genesisE2eeExactFields($p['original'],['command','signature']);
        $old=genesisE2eeCommand($original['command']);
        if($old['action']!=='migration-start'||$old['ownerId']!==$c['ownerId']||$old['scopeId']!==$c['scopeId']||$old['deviceId']!==$c['deviceId']
          ||$old['operationId']===$c['operationId']||$old['expectedRevision']!==$c['expectedRevision']||$old['checkpointHash']!==$c['checkpointHash']||$old['securityEpoch']!==$c['securityEpoch'])
            throw new DomainException('E2EE_CONTEXT_MISMATCH');
        $device=genesisE2eeRow($db,'SELECT signing_key FROM e2ee_devices WHERE scope_id=? AND device_id=?',[$scope['scope_id'],$c['deviceId']]);
        if(!$device)throw new DomainException('E2EE_REVOKED_DEVICE');genesisE2eeVerifyCommand($original,$device['signing_key']);
        $source=genesisE2eeMigrationStartPayload($old['payload']);
        $oldHash=genesisE2eeCommandHash($old);
        $receipt=genesisE2eeRow($db,'SELECT * FROM e2ee_receipts WHERE scope_id=? AND operation_id=?',[$scope['scope_id'],$old['operationId']]);
        if($receipt&&!hash_equals($receipt['payload_hash'],$oldHash))throw new DomainException('E2EE_IDEMPOTENCY_CONFLICT');
        $prior=genesisE2eeRow($db,'SELECT * FROM e2ee_migration_cancellations WHERE scope_id=? AND migration_id=?',[$scope['scope_id'],$source['migrationId']]);
        if($prior&&($prior['device_id']!==$c['deviceId']||!hash_equals($prior['source_hash'],$source['sourceHash'])))throw new DomainException('E2EE_CONTEXT_MISMATCH');
        $lease=genesisE2eeRow($db,'SELECT * FROM e2ee_migrations WHERE scope_id=?',[$scope['scope_id']]);
        $matches=$lease&&$lease['migration_id']===$source['migrationId'];
        if($matches&&($lease['device_id']!==$c['deviceId']||!hash_equals($lease['source_hash'],$source['sourceHash'])))throw new DomainException('E2EE_CONTEXT_MISMATCH');
        $outcome=$matches?'cancelled':($receipt?'superseded':'not-started');
        if(!$receipt)$db->prepare('INSERT INTO e2ee_receipts VALUES(?,?,?,?)')->execute([$scope['scope_id'],$old['operationId'],$oldHash,genesisE2eeJson(['cancelled'=>true])]);
        if(!$prior)$db->prepare('INSERT INTO e2ee_migration_cancellations VALUES(?,?,?,?,?)')->execute([$scope['scope_id'],$source['migrationId'],$c['deviceId'],$source['sourceHash'],genesisNow()]);
        if($matches){
            $db->prepare('UPDATE e2ee_migrations SET lease_until=0,manifest_hash=NULL,verified_checkpoint=NULL WHERE scope_id=?')->execute([$scope['scope_id']]);
            $db->prepare("UPDATE e2ee_scopes SET state='preparing' WHERE scope_id=?")->execute([$scope['scope_id']]);
        }
        return ['migrationId'=>$source['migrationId'],'sourceHash'=>$source['sourceHash'],'startOperationId'=>$old['operationId'],'startHash'=>$oldHash,'outcome'=>$outcome];
    }
    if(in_array($c['action'],['migration-start','migration-resume'],true)){
        genesisE2eeIdentifier($p['migrationId']??null);
        if(genesisE2eeRow($db,'SELECT 1 FROM e2ee_migration_cancellations WHERE scope_id=? AND migration_id=?',[$scope['scope_id'],$p['migrationId']]))
            throw new DomainException('E2EE_MIGRATION_CANCELLED');
    }
    if($c['action']==='migration-resume') {
        genesisE2eeExactFields($p,['migrationId','fence','sourceHash','pendingOperationId','pendingHash']);
        genesisE2eeIdentifier($p['migrationId']);genesisE2eeInteger($p['fence'],1);genesisE2eeDecode($p['sourceHash'],32);
        $lease=genesisE2eeMigrationLease($db,$scope['scope_id']);
        if(!$lease || $lease['migration_id']!==$p['migrationId'] || $lease['device_id']!==$c['deviceId']
          || (int)$lease['fence']!==$p['fence'])throw new DomainException('E2EE_MIGRATION_FENCED');
        if(!hash_equals($lease['source_hash'],$p['sourceHash']))throw new DomainException('E2EE_SOURCE_CHANGED');
        if($lease['review_hash']===null)$source=genesisE2eeSourceHash($db,$scope);
        else{
            require_once __DIR__.'/e2ee-reviewed-template-lease.php';
            $source=genesisE2eeReviewedTemplateLeaseSource($db,$scope,$c['deviceId'],$lease['review_hash'])['sourceHash'];
        }
        if(!hash_equals($lease['source_hash'],$source))
            throw new DomainException('E2EE_SOURCE_CHANGED');
        $receipt=null;
        if($p['pendingOperationId']!==null) {
            genesisE2eeIdentifier($p['pendingOperationId']);genesisE2eeDecode($p['pendingHash'],32);
            $row=genesisE2eeRow($db,'SELECT * FROM e2ee_receipts WHERE scope_id=? AND operation_id=?',[$scope['scope_id'],$p['pendingOperationId']]);
            if($row) {
                if(!hash_equals($row['payload_hash'],$p['pendingHash']))throw new DomainException('E2EE_IDEMPOTENCY_CONFLICT');
                $receipt=['payloadHash'=>$row['payload_hash'],'result'=>json_decode($row['result'],true,512,JSON_THROW_ON_ERROR)];
            }
        } elseif($p['pendingHash']!==null)genesisE2eeInvalid();
        $fence=(int)$lease['fence']+1;$until=time()+900;genesisE2eeInteger($fence,1);
        // This write lock proves whether the pending operation committed before
        // invalidating old packets. Never guess after an ambiguous timeout.
        $db->prepare('UPDATE e2ee_migrations SET fence=?,lease_until=? WHERE scope_id=?')->execute([$fence,$until,$scope['scope_id']]);
        return ['fence'=>$fence,'leaseUntil'=>$until,'generation'=>(int)$scope['generation'],'pendingReceipt'=>$receipt];
    }
    if ($c['action']==='migration-start') {
        $p=genesisE2eeMigrationStartPayload($p);
        $previous=genesisE2eeRow($db,'SELECT * FROM e2ee_migrations WHERE scope_id=?',[$scope['scope_id']]);
        if ($previous && (int)$previous['lease_until']>=time() && ($previous['device_id']!==$c['deviceId'] || $previous['migration_id']!==$p['migrationId']))
            throw new DomainException('E2EE_MIGRATION_BUSY');
        $reviewHash=$p['templateReviewHash']??null;
        if($reviewHash===null)$source=genesisE2eeSourceHash($db,$scope);
        else{
            require_once __DIR__.'/e2ee-reviewed-template-lease.php';
            $reviewed=genesisE2eeReviewedTemplateLeaseSource($db,$scope,$c['deviceId'],$reviewHash);
            $source=$reviewed['sourceHash'];
        }
        if (!hash_equals($source,$p['sourceHash'])) throw new DomainException('E2EE_SOURCE_CHANGED');
        if($previous && $previous['migration_id']===$p['migrationId'] && !hash_equals($previous['source_hash'],$source))throw new DomainException('E2EE_SOURCE_CHANGED');
        $fence=$previous?(int)$previous['fence']+1:1; $until=time()+900;
        $target=(int)$scope['generation'];
        if($previous && $previous['migration_id']!==$p['migrationId']) {
            // Abandoned shadow objects are retained, never mixed into the next attempt.
            $target++;
        }
        if($scope['kind']==='personal') {
            $legacy=genesisE2eeRow($db,'SELECT data_generation FROM users WHERE id=?',[$scope['resource_id']]);
            if(!$legacy)throw new DomainException('E2EE_SOURCE_UNAVAILABLE');
            // A restore may occur after directory bootstrap, before the first
            // lease or between cancelled attempts. Never cut over to its older
            // generation or reuse abandoned shadow objects.
            $target=max($target,(int)$legacy['data_generation']+1);
        }
        if($target>9007199254740991)throw new DomainException('E2EE_ROTATION_REQUIRED');
        if($target!==(int)$scope['generation']) {
            $scope['generation']=$target;
            $db->prepare('UPDATE e2ee_scopes SET generation=? WHERE scope_id=?')->execute([$scope['generation'],$scope['scope_id']]);
        }
        $db->prepare('INSERT INTO e2ee_migrations VALUES(?,?,?,?,?,?,?,NULL,NULL) ON CONFLICT(scope_id) DO UPDATE SET migration_id=excluded.migration_id,device_id=excluded.device_id,source_hash=excluded.source_hash,target_generation=excluded.target_generation,fence=excluded.fence,lease_until=excluded.lease_until,manifest_hash=NULL,verified_checkpoint=NULL')
            ->execute([$scope['scope_id'],$p['migrationId'],$c['deviceId'],$source,$scope['generation'],$fence,$until]);
        if($reviewHash===null && $previous)
            $db->prepare('DELETE FROM e2ee_reviewed_template_leases WHERE scope_id=?')->execute([$scope['scope_id']]);
        if($reviewHash!==null)
            $db->prepare('INSERT INTO e2ee_reviewed_template_leases VALUES(?,?,?,?,?,?)
                ON CONFLICT(scope_id) DO UPDATE SET migration_id=excluded.migration_id, review_hash=excluded.review_hash,
                    checkpoint_hash=excluded.checkpoint_hash, directory_revision=excluded.directory_revision, sources_json=excluded.sources_json')
                ->execute([$scope['scope_id'],$p['migrationId'],$reviewHash,$scope['checkpoint_hash'],
                    $scope['directory_revision'],genesisE2eeJson($reviewed['sources'])]);
        $db->prepare("UPDATE e2ee_scopes SET state='uploading' WHERE scope_id=?")->execute([$scope['scope_id']]);
        return ['migrationId'=>$p['migrationId'],'fence'=>$fence,'leaseUntil'=>$until,'generation'=>(int)$scope['generation']];
    }
    $lease=$c['action']==='migration-cancel'?genesisE2eeRow($db,'SELECT * FROM e2ee_migrations WHERE scope_id=?',[$scope['scope_id']]):genesisE2eeRequireLease($db,$scope,$c['deviceId']);
    if(!$lease||$lease['device_id']!==$c['deviceId'])throw new DomainException('E2EE_MIGRATION_FENCED');
    if ($c['action']==='migration-verify') {
        genesisE2eeExactFields($p,['migrationId','fence','manifestHash','objectCount','verifiedCheckpoint']);
        // An entirely device-local or empty source has zero uploaded objects.
        // This is still a signed current-device assertion with the exact lease,
        // source revision and empty manifest; it grants no new content authority.
        genesisE2eeDecode($p['manifestHash'],32); genesisE2eeDecode($p['verifiedCheckpoint'],32); genesisE2eeInteger($p['objectCount'],0);
        $manifest=genesisE2eeManifest($db,$scope);
        if ($scope['state']!=='uploading' || $p['manifestHash']!==$manifest['manifestHash'] || $p['objectCount']!==$manifest['objectCount']) throw new DomainException('E2EE_MANIFEST_MISMATCH');
        $db->prepare('UPDATE e2ee_migrations SET manifest_hash=?,verified_checkpoint=? WHERE scope_id=?')->execute([$p['manifestHash'],$p['verifiedCheckpoint'],$scope['scope_id']]);
        $db->prepare("UPDATE e2ee_scopes SET state='verified' WHERE scope_id=?")->execute([$scope['scope_id']]);
        $result=['state'=>'verified','manifestHash'=>$p['manifestHash']];
    } elseif ($c['action']==='migration-commit') {
        $reviewed=array_key_exists('reviewedSourceHash',$p);
        $fields=['migrationId','fence','manifestHash','verifiedCheckpoint','generation','objectCount'];
        genesisE2eeExactFields($p,$reviewed?[...$fields,'reviewedSourceHash']:$fields);
        if($lease['review_hash']!==null && !$reviewed)throw new DomainException('E2EE_TEMPLATE_REKEY_REQUIRED');
        if($lease['review_hash']===null && $reviewed)throw new DomainException('E2EE_CONTEXT_MISMATCH');
        $manifest=genesisE2eeManifest($db,$scope);genesisE2eeInteger($p['objectCount']);
        if ($scope['state']!=='verified' || $p['manifestHash']!==$lease['manifest_hash'] || $p['verifiedCheckpoint']!==$lease['verified_checkpoint']
            || $p['manifestHash']!==$manifest['manifestHash'] || $p['objectCount']!==$manifest['objectCount']
            || $p['generation']!==(int)$scope['generation']) throw new DomainException('E2EE_MIGRATION_UNVERIFIED');
        if ($reviewed) {
            $heads=genesisE2eeHeadQuery($db,$scope);
            try { genesisE2eeVerifyTemplateMigrationPublications($db,$scope,$lease,$p['reviewedSourceHash'],$heads); }
            finally { $heads->closeCursor(); }
        } elseif (!hash_equals($lease['source_hash'],genesisE2eeSourceHash($db,$scope))) throw new DomainException('E2EE_MIGRATION_UNVERIFIED');
        genesisE2eeRetireManifest($db,$scope,$manifest,0);
        $db->prepare("UPDATE e2ee_scopes SET state='active' WHERE scope_id=?")->execute([$scope['scope_id']]);
        genesisE2eeCheckpointEvent($db,$scope,$packet);
        $result=['state'=>'active','directoryRevision'=>$scope['directory_revision'],'checkpointHash'=>$scope['checkpoint_hash']];
    } else {
        // The resolver validated extended packets before the directory revision check.
        if(!array_key_exists('pendingCommitId',$p))genesisE2eeExactFields($p,['migrationId','fence']);
        $db->prepare("UPDATE e2ee_scopes SET state='preparing' WHERE scope_id=?")->execute([$scope['scope_id']]);
        $db->prepare('UPDATE e2ee_migrations SET lease_until=0,manifest_hash=NULL,verified_checkpoint=NULL WHERE scope_id=?')->execute([$scope['scope_id']]);
        $result=['state'=>'preparing'];
    }
    $fence=$c['action']==='migration-cancel'?genesisE2eeCancellationFence($db,$c,$lease):genesisE2eeInteger($p['fence'],1);
    if ($p['migrationId']!==$lease['migration_id'] || $fence!==(int)$lease['fence']) throw new DomainException('E2EE_MIGRATION_FENCED');
    if($c['action']==='migration-cancel')$db->prepare('INSERT OR IGNORE INTO e2ee_migration_cancellations VALUES(?,?,?,?,?)')
        ->execute([$scope['scope_id'],$lease['migration_id'],$c['deviceId'],$lease['source_hash'],genesisNow()]);
    return $result;
}

function genesisE2eeDirectoryWireBytes(PDO $db, string $scopeId): int
{
    $q = $db->prepare('SELECT COALESCE(SUM(length(CAST(signed_command AS BLOB)) + 1),0) + 1 FROM e2ee_events WHERE scope_id=?');
    $q->execute([$scopeId]);
    $bytes = (int)$q->fetchColumn();
    $q->closeCursor();
    return $bytes;
}

function genesisE2eeDirectory(string $actor,string $scopeId,?int $offset=null): array
{
    $scope=genesisE2eeScope($actor,$scopeId); $db=genesisDb();
    $q=$db->prepare('SELECT device_id AS deviceId,user_id AS userId,role,signing_key AS signingKey,receiving_key AS receivingKey,revoked FROM e2ee_devices WHERE scope_id=? ORDER BY device_id');
    $q->execute([$scopeId]);$devices=$q->fetchAll();$q->closeCursor();
    $query = 'SELECT revision,signed_command FROM e2ee_events WHERE scope_id=?';
    $q = $offset === null
        ? $db->prepare($query . ' ORDER BY revision')
        : $db->prepare($query . ' AND revision>? ORDER BY revision LIMIT ' . GENESIS_E2EE_DIRECTORY_PAGE_EVENTS);
    if ($offset === null) {
        $q->execute([$scopeId]);
    } else {
        $q->bindValue(1, $scopeId, PDO::PARAM_STR);
        $q->bindValue(2, $offset, PDO::PARAM_INT);
        $q->execute();
    }
    $events = [];
    $bytes = 0;
    try {
        while ($row = $q->fetch()) {
            if ($offset !== null) {
                if ((int)$row['revision'] !== $offset + count($events) + 1) {
                    throw new DomainException('E2EE_DIRECTORY_CONFLICT');
                }
                $bytes += strlen($row['signed_command']);
                if ($bytes > GENESIS_E2EE_DIRECTORY_PAGE_BYTES) {
                    if ($events === []) throw new GenesisResourceLimitException(413, 'E2EE_DIRECTORY_CAPACITY');
                    break;
                }
            }
            $events[] = json_decode($row['signed_command'], true, 512, JSON_THROW_ON_ERROR);
        }
    } finally {
        $q->closeCursor();
    }
    return ['scopeId'=>$scopeId,'ownerId'=>$scope['owner_id'],'state'=>$scope['state'],'directoryRevision'=>(int)$scope['directory_revision'],
        'cryptoEpoch'=>(int)$scope['crypto_epoch'],'securityEpoch'=>(int)$scope['security_epoch'],'keyId'=>$scope['key_id'],'generation'=>(int)$scope['generation'],
        'checkpointHash'=>$scope['checkpoint_hash'],'recoveryKit'=>json_decode($scope['recovery_kit'],true,512,JSON_THROW_ON_ERROR),'devices'=>$devices,'events'=>$events]
        + (genesisE2eePagedInitialPlan($scopeId) ? ['pagedInitialPlanScope'=>$scopeId] : []);
}

function genesisE2eeDirectoryResponse(string $actor, array $input): array
{
    $continuing = array_key_exists('offset', $input);
    genesisE2eeExactFields($input, $continuing ? ['scopeId','offset','directoryRevision','checkpointHash'] : ['scopeId']);
    $scopeId = genesisE2eeIdentifier($input['scopeId']);
    $db = genesisDb();
    $db->beginTransaction();
    try {
        $scope = genesisE2eeScope($actor, $scopeId);
        genesisE2eeRequireDirectoryProtocol($scope);
        $revision = (int)$scope['directory_revision'];
        $paged = $revision > GENESIS_E2EE_DIRECTORY_MAX_EVENTS || (genesisE2eeExtendedDirectoryClient() &&
            ($continuing || genesisE2eeDirectoryWireBytes($db, $scopeId) > GENESIS_E2EE_DIRECTORY_PAGE_BYTES));
        $offset = $continuing ? genesisE2eeInteger($input['offset'], 1) : 0;
        if ($continuing && (!$paged || $offset >= $revision || $input['directoryRevision'] !== $revision
            || $input['checkpointHash'] !== $scope['checkpoint_hash'])) {
            throw new GenesisResourceLimitException(409, 'E2EE_DIRECTORY_CONFLICT');
        }
        $directory = genesisE2eeDirectory($actor, $scopeId, $paged ? $offset : null);
        if ($paged) {
            $count = count($directory['events']);
            if ($count < 1 || $count > min(GENESIS_E2EE_DIRECTORY_PAGE_EVENTS, $revision - $offset)) {
                throw new DomainException('E2EE_DIRECTORY_CONFLICT');
            }
            $end = $offset + $count;
            $directory['directoryPage'] = ['offset'=>$offset,'nextOffset'=>$end < $revision ? $end : null];
        }
        if ($scope['owner_id'] === $actor) {
            $directory['recoveryCapsule'] = json_decode($scope['recovery_capsule'],true,512,JSON_THROW_ON_ERROR);
        }
        $db->commit();
        return $directory;
    } catch (Throwable $error) {
        if ($db->inTransaction()) $db->rollBack();
        throw $error;
    }
}

/** Read ciphertext only through a trusted device proof; owner login alone never returns a raw key. */
function genesisE2eeRead(string $actor,array $packet,string $sessionBinding): array
{
    $command=genesisE2eeCommand($packet['command']??null);
    if(str_starts_with($command['action'],'legacy-')&&$command['action']!=='legacy-shared-mindmaps')return genesisE2eeWithPersonalIo($actor,true,static fn():array=>genesisE2eeReadTransaction($actor,$packet,$sessionBinding));
    return genesisE2eeReadTransaction($actor,$packet,$sessionBinding);
}
function genesisE2eeReadTransaction(string $actor,array $packet,string $sessionBinding): array
{
    // Authorization and reading share the writer lock: revocation, lease replacement
    // and cutover cannot race a legacy migration read (which can include an OLD key).
    $db=genesisDb();genesisBeginWriteTransaction($db);
    try {
        $result=genesisE2eeReadLocked($actor,$packet,$sessionBinding);$db->commit();return$result;
    } catch(Throwable $error) {if($db->inTransaction())$db->rollBack();throw$error;}
}
function genesisE2eeReadLocked(string $actor,array $packet,string $sessionBinding): array
{
    // Read identities are signed but do not create command receipts or change data.
    $c=genesisE2eeCommand($packet['command']??null);$scope=genesisE2eeScope($actor,$c['scopeId']);
    genesisE2eeRequireDirectoryProtocol($scope);
    if (!in_array($c['action'],['read','get','receipt','sealed-heads','active-heads','content-heads','shared-read-history','resource-transition-candidates','project-create-preview','shared-invitation-state','shared-invitations-page','shared-invitation-response-state','shared-invitation-pending','stoicheion-state','advice-policy','product-index','product-history','template-audit-publications','product-context','product-bootstrap-state','legacy-workspace','legacy-aurora','legacy-stoicheion','legacy-advice','legacy-tasks','legacy-diary','legacy-mindmaps','legacy-physis','legacy-reminders','legacy-archives','legacy-shared-mindmaps','legacy-private-path'],true) || $c['ownerId']!==$scope['owner_id'] || $c['securityEpoch']!==(int)$scope['security_epoch']
        || $c['expectedRevision']!==(int)$scope['directory_revision'] || !hash_equals($scope['checkpoint_hash'],$c['checkpointHash'])) throw new DomainException('E2EE_STALE_EPOCH');
    $device=genesisE2eeRow(genesisDb(),'SELECT * FROM e2ee_devices WHERE scope_id=? AND device_id=?',[$c['scopeId'],$c['deviceId']]);
    if (!$device || $device['revoked'] || $device['user_id']!==$actor) throw new DomainException('E2EE_REVOKED_DEVICE');
    genesisE2eeVerifyCommand($packet,$device['signing_key']);
    if($c['action']==='resource-transition-candidates'){
        require_once __DIR__.'/e2ee-resource-transition.php';return genesisE2eeResourceTransitionCandidates(genesisDb(),$actor,$scope,$device,$c['payload']);
    }
    if($c['action']==='project-create-preview'){
        genesisE2eeExactFields($c['payload'],['resourceId','topology']);genesisE2eeIdentifier($c['payload']['resourceId']);
        if($scope['kind']!=='personal'||$scope['resource_id']!==$actor||$scope['owner_id']!==$actor||$scope['state']!=='active'||$device['role']!=='owner')
            throw new DomainException('E2EE_OWNER_REQUIRED');
        require_once __DIR__.'/shared-projects.php';require_once __DIR__.'/e2ee-project-create.php';
        return GenesisE2eeProjectCreation::preview(genesisDb(),$actor,$c['payload']['resourceId'],$c['payload']['topology'])
            +['checkpointHash'=>$scope['checkpoint_hash'],'directoryRevision'=>(int)$scope['directory_revision']];
    }
    if(in_array($c['action'],['shared-invitations-page','shared-invitation-response-state','shared-invitation-pending'],true)){
        require_once __DIR__.'/e2ee-invitation-responses.php';return match($c['action']){'shared-invitations-page'=>genesisE2eeInvitationPage(genesisDb(),$actor,$scope,$c['payload'],$c['deviceId']),'shared-invitation-response-state'=>genesisE2eeInvitationResponseRead(genesisDb(),$actor,$scope,$c['payload']),default=>genesisE2eeInvitationPendingPage(genesisDb(),$actor,$scope,$c['payload'])};
    }
    if($c['action']==='shared-invitation-state'){
        require_once __DIR__.'/e2ee-shared-invitations.php';return genesisE2eeSharedInvitationsRead(genesisDb(),$actor,$scope,$c['payload']);
    }
    if($c['action']==='shared-read-history'){
        genesisE2eeReadPayload($c['payload']);
        if($scope['kind']!=='personal'||$scope['resource_id']!==$actor||$scope['state']!=='active')throw new DomainException('E2EE_SCOPE_FORBIDDEN');
        $flags=[];$q=genesisDb()->prepare('SELECT event_id FROM shared_notification_reads WHERE user_id=? ORDER BY event_id LIMIT 100001');$q->execute([$actor]);
        try{while($row=$q->fetch()){$flags[$row['event_id']]=true;if(count($flags)>100000)throw new GenesisResourceLimitException(413,'E2EE_SHARED_QUERY_TOO_LARGE');}}finally{$q->closeCursor();}
        $watch=[];$q=genesisDb()->prepare('SELECT task_id,watching FROM shared_task_watchers WHERE user_id=? ORDER BY task_id LIMIT 100001');$q->execute([$actor]);
        try{while($row=$q->fetch()){$watch[$row['task_id']]=(bool)$row['watching'];if(count($watch)>100000)throw new GenesisResourceLimitException(413,'E2EE_SHARED_QUERY_TOO_LARGE');}}finally{$q->closeCursor();}
        return ['history'=>['ownerId'=>$actor,'readFlags'=>(object)$flags,'watching'=>(object)$watch],'checkpointHash'=>$scope['checkpoint_hash'],'directoryRevision'=>(int)$scope['directory_revision']];
    }
    if($c['action']==='product-context'){
        require_once __DIR__.'/e2ee-product.php';
        if(($c['payload']['protocol']??null)===2){
            genesisE2eeExactFields($c['payload'],['protocol']);
            return ['templateAccess'=>genesisE2eeProductTemplateAccess(genesisDb(),$actor,$scope),'checkpointHash'=>$scope['checkpoint_hash'],'directoryRevision'=>(int)$scope['directory_revision']];
        }
        if(($c['payload']['protocol']??null)===3){
            $payload=genesisE2eeExactFields($c['payload'],['protocol','templateId']);
            $templateId=genesisE2eeIdentifier($payload['templateId']);
            return ['templateSources'=>genesisE2eeProductTemplateSources(genesisDb(),$actor,$scope,$templateId),
                'checkpointHash'=>$scope['checkpoint_hash'],'directoryRevision'=>(int)$scope['directory_revision']];
        }
        if(($c['payload']['protocol']??null)===4){
            $payload=genesisE2eeExactFields($c['payload'],['protocol','templateIds']);
            return ['templateSources'=>genesisE2eeProductTemplateSourcesBatch(genesisDb(),$actor,$scope,$payload['templateIds']),
                'checkpointHash'=>$scope['checkpoint_hash'],'directoryRevision'=>(int)$scope['directory_revision']];
        }
        if(in_array($c['payload']['protocol']??null,[5,6],true)){
            $payload=genesisE2eeExactFields($c['payload'],['protocol','after']);
            $after=$payload['after']===''?'':genesisE2eeIdentifier($payload['after']);
            genesisE2eeRequireDirectoryAuthority($scope,$device,false);
            $preview=genesisE2eeTemplateMigrationPreview(genesisDb(),$actor,$scope,$after);
            if($payload['protocol']===6) $preview['sourceCheckpoints']=genesisE2eeTemplateMigrationCheckpoints(genesisDb(),$preview,$device);
            return ['templateMigrationPreview'=>$preview,
                'checkpointHash'=>$scope['checkpoint_hash'],'directoryRevision'=>(int)$scope['directory_revision']];
        }
        if(in_array($c['payload']['protocol']??null,[7,8],true)){
            $payload=genesisE2eeExactFields($c['payload'],['protocol','reviewHash']);
            genesisE2eeDecode($payload['reviewHash'],32);
            genesisE2eeRequireDirectoryAuthority($scope,$device,false);
            $review=genesisE2eeTemplateMigrationReview(genesisDb(),$actor,$scope,$device)['reviewHash'];
            if(!hash_equals($review,$payload['reviewHash']))throw new DomainException('E2EE_SOURCE_CHANGED');
            $result=['templateMigrationReviewHash'=>$review,'checkpointHash'=>$scope['checkpoint_hash'],
                'directoryRevision'=>(int)$scope['directory_revision']];
            if($payload['protocol']===8)$result['reviewedSourceHash']=genesisE2eeReviewedTemplateSourceHash(genesisDb(),$scope,$review);
            return $result;
        }
        genesisE2eeReadPayload($c['payload']);
        return ['context'=>genesisE2eeProductContext(genesisDb(),$actor,$scope),'checkpointHash'=>$scope['checkpoint_hash'],'directoryRevision'=>(int)$scope['directory_revision']];
    }
    if($c['action']==='product-bootstrap-state'){
        require_once __DIR__.'/e2ee-product-bootstrap.php';genesisE2eeRequireDirectoryAuthority($scope,$device,false);
        return genesisE2eeProductBootstrapRead(genesisDb(),$actor,$scope,$c['payload'])+['checkpointHash'=>$scope['checkpoint_hash'],'directoryRevision'=>(int)$scope['directory_revision']];
    }
    if($c['action']==='advice-policy'){
        genesisE2eeReadPayload($c['payload']);require_once __DIR__.'/e2ee-advice-product.php';return genesisE2eeAdvicePolicy(genesisDb(),$actor,$scope);
    }
    if($c['action']==='stoicheion-state'){
        genesisE2eeReadPayload($c['payload']);require_once __DIR__.'/e2ee-stoicheion-product.php';return genesisE2eeStoicheionState(genesisDb(),$actor,$scope);
    }
    if(in_array($c['action'],['active-heads','content-heads'],true)) {
        // A bounded, checkpoint-bound read for an owner-reviewed rotation. The
        // hash is a CAS binding, not a server assertion of cryptographic trust.
        if($c['action']==='active-heads')genesisE2eeRequireDirectoryAuthority($scope,$device,false);
        elseif(!in_array($scope['state'],['active','retirement'],true))throw new DomainException('E2EE_NOT_ACTIVE');
        genesisE2eeExactFields($c['payload'],['offset','manifestHash']);
        $offset=genesisE2eeInteger($c['payload']['offset']);
        $manifest=genesisE2eeManifest(genesisDb(),$scope);
        if($offset>$manifest['objectCount'])genesisE2eeInvalid();
        if($c['payload']['manifestHash']!==null){genesisE2eeDecode($c['payload']['manifestHash'],32);
            if($c['payload']['manifestHash']!==$manifest['manifestHash'])throw new DomainException('E2EE_MANIFEST_MISMATCH');}
        elseif($offset!==0)genesisE2eeInvalid();
        $page=genesisE2eeHeadQuery(genesisDb(),$scope,$offset);
        try{$objects=$page->fetchAll();}finally{$page->closeCursor();}
        return $manifest+['objects'=>$objects,'checkpointHash'=>$scope['checkpoint_hash'],'directoryRevision'=>(int)$scope['directory_revision']];
    }
    if($c['action']==='product-index'){
        if(!in_array($scope['kind'],['project','space'],true)||$scope['state']!=='active')throw new DomainException('E2EE_NOT_ACTIVE');
        require_once __DIR__.'/e2ee-product.php';return genesisE2eeProductIndex(genesisDb(),$scope,$c['payload']);
    }
    if($c['action']==='product-history'){
        if(!in_array($scope['kind'],['project','space'],true)||$scope['state']!=='active')throw new DomainException('E2EE_NOT_ACTIVE');
        require_once __DIR__.'/e2ee-product.php';return genesisE2eeProductHistory(genesisDb(),$scope,$c['payload']);
    }
    if($c['action']==='template-audit-publications'){
        require_once __DIR__.'/e2ee-template-audit-publications.php';
        return genesisE2eeReadTemplateAuditPublications(genesisDb(),$actor,$scope,$c['payload']);
    }
    if($c['action']==='legacy-private-path') {
        require_once __DIR__.'/e2ee-legacy-private-path.php';
        return genesisE2eeLegacyPrivatePath(genesisDb(),$actor,$scope,$c);
    }
    if($c['action']==='legacy-shared-mindmaps') {
        require_once __DIR__.'/e2ee-legacy-shared-mindmaps.php';
        return genesisE2eeLegacySharedMindmaps(genesisDb(),$actor,$scope,$c);
    }
    if($c['action']==='legacy-workspace') {
        require_once __DIR__.'/e2ee-legacy-workspace.php';
        return genesisE2eeLegacyWorkspace(genesisDb(),$actor,$scope,$c);
    }
    if($c['action']==='legacy-aurora') {
        require_once __DIR__.'/e2ee-legacy-aurora.php';
        return genesisE2eeLegacyAurora(genesisDb(),$actor,$scope,$c);
    }
    if($c['action']==='legacy-stoicheion') {
        require_once __DIR__.'/e2ee-legacy-stoicheion.php';
        return genesisE2eeLegacyStoicheion(genesisDb(),$actor,$scope,$c);
    }
    if($c['action']==='legacy-advice') {
        require_once __DIR__.'/e2ee-legacy-advice.php';
        return genesisE2eeLegacyAdvice(genesisDb(),$actor,$scope,$c);
    }
    if($c['action']==='legacy-tasks') {
        require_once __DIR__.'/e2ee-legacy-tasks.php';
        return genesisE2eeLegacyTasks(genesisDb(),$actor,$scope,$c);
    }
    if($c['action']==='legacy-diary') {
        require_once __DIR__.'/e2ee-legacy-diary.php';
        return genesisE2eeLegacyDiary(genesisDb(),$actor,$scope,$c);
    }
    if($c['action']==='legacy-mindmaps') {
        require_once __DIR__.'/e2ee-legacy-mindmaps.php';
        return genesisE2eeLegacyMindmaps(genesisDb(),$actor,$scope,$c);
    }
    if($c['action']==='legacy-physis') {
        require_once __DIR__.'/e2ee-legacy-physis.php';
        return genesisE2eeLegacyPhysis(genesisDb(),$actor,$scope,$c);
    }
    if($c['action']==='legacy-reminders') {
        require_once __DIR__.'/e2ee-legacy-reminders.php';
        return genesisE2eeLegacyReminders(genesisDb(),$actor,$scope,$c);
    }
    if($c['action']==='legacy-archives') {
        require_once __DIR__.'/e2ee-legacy-archives.php';
        return genesisE2eeLegacyArchives(genesisDb(),$actor,$scope,$c);
    }
    if($c['action']==='sealed-heads') {
        $paged=array_key_exists('page',$c['payload']);
        genesisE2eeExactFields($c['payload'],$paged?['cryptoEpoch','page']:['cryptoEpoch']);genesisE2eeInteger($c['payload']['cryptoEpoch']);
        $row=genesisE2eeRow(genesisDb(),'SELECT * FROM e2ee_retired_manifests WHERE scope_id=? AND crypto_epoch=?',[$c['scopeId'],$c['payload']['cryptoEpoch']]);
        if(!$row)throw new GenesisResourceLimitException(404,'E2EE_MANIFEST_NOT_FOUND');
        if($row['objects_json']==='null'){
            if(!$paged)throw new GenesisResourceLimitException(409,'E2EE_CATALOGUE_PAGES_REQUIRED');
            $index=genesisE2eeInteger($c['payload']['page']);
            $page=genesisE2eeRow(genesisDb(),'SELECT heads_json FROM e2ee_retired_manifest_pages WHERE scope_id=? AND crypto_epoch=? AND page_index=?',[$c['scopeId'],$c['payload']['cryptoEpoch'],$index]);
            if(!$page)throw new GenesisResourceLimitException(404,'E2EE_MANIFEST_NOT_FOUND');
            $json=$page['heads_json'];
        }else{
            if($paged)throw new InvalidArgumentException('E2EE_INVALID_COMMAND');
            $json=$row['objects_json'];
        }
        return ['objects'=>json_decode($json,true,512,JSON_THROW_ON_ERROR),'checkpointHash'=>$scope['checkpoint_hash'],'directoryRevision'=>(int)$scope['directory_revision']];
    }
    if($c['action']==='receipt') {
        genesisE2eeExactFields($c['payload'],['operationId','payloadHash']);genesisE2eeIdentifier($c['payload']['operationId']);genesisE2eeDecode($c['payload']['payloadHash'],32);
        $receipt=genesisE2eeRow(genesisDb(),'SELECT * FROM e2ee_receipts WHERE scope_id=? AND operation_id=?',[$c['scopeId'],$c['payload']['operationId']]);
        if($receipt&&!hash_equals($receipt['payload_hash'],$c['payload']['payloadHash']))throw new DomainException('E2EE_IDEMPOTENCY_CONFLICT');
        return ['receipt'=>$receipt?['payloadHash'=>$receipt['payload_hash'],'result'=>json_decode($receipt['result'],true,512,JSON_THROW_ON_ERROR)]:null,
            'checkpointHash'=>$scope['checkpoint_hash'],'directoryRevision'=>(int)$scope['directory_revision']];
    }
    genesisE2eeExactFields($c['payload'],$c['action']==='get'?['domain','objectId']:['domain','after','limit']);
    if (!in_array($scope['state'], ['active','retirement'], true)) {
        $db=genesisDb();
        $lease=$scope['kind']==='project'?genesisE2eeMigrationLease($db,$scope['scope_id']):false;
        if($lease&&$lease['review_hash']!==null)genesisE2eeRequireLease($db,$scope,$c['deviceId']);
        else genesisE2eeRequireTemplateMigrationBoundary($db, $scope);
    }
    if (!in_array($c['payload']['domain'],GENESIS_E2EE_DOMAINS,true)) genesisE2eeInvalid();
    $single=$c['action']==='get';$after=$single?genesisE2eeIdentifier($c['payload']['objectId']):$c['payload']['after']; if ($after!=='') genesisE2eeIdentifier($after);
    $limit=$single?1:genesisE2eeInteger($c['payload']['limit'],1); if ($limit>50) genesisE2eeInvalid();
    $q=genesisDb()->prepare('SELECT envelope FROM e2ee_objects WHERE scope_id=? AND generation=? AND domain=? AND object_id'.($single?'=':'>').'? ORDER BY object_id LIMIT ?');
    $q->bindValue(1,$c['scopeId']);$q->bindValue(2,(int)$scope['generation'],PDO::PARAM_INT);$q->bindValue(3,$c['payload']['domain']);$q->bindValue(4,$after);$q->bindValue(5,$limit,PDO::PARAM_INT);$q->execute();
    $envelopes=[];$bytes=0;
    while($row=$q->fetch()) { $bytes+=strlen($row['envelope']); if($bytes>12*1024*1024 && $envelopes!==[])break; $envelopes[]=json_decode($row['envelope'],true,512,JSON_THROW_ON_ERROR); }
    $q->closeCursor();
    return ['envelopes'=>$envelopes,'deviceCapsule'=>json_decode($device['root_capsule'],true,512,JSON_THROW_ON_ERROR),
        'checkpointHash'=>$scope['checkpoint_hash'],'directoryRevision'=>(int)$scope['directory_revision']];
}
