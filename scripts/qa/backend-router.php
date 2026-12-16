<?php
declare(strict_types=1);

// This router is outside server/public and is usable only by an explicitly opted-in loopback CLI server.
if (PHP_SAPI !== 'cli-server' || getenv('GENESIS_FULL_QA') !== 'isolated'
    || !in_array($_SERVER['REMOTE_ADDR'] ?? '', ['127.0.0.1', '::1'], true)) { http_response_code(404); exit; }
$directory = str_replace('\\', '/', (string)getenv('GENESIS_FULL_QA_DIR'));
if ($directory === '' || !is_file($directory . '/owner.json')) { http_response_code(404); exit; }
$policyLock = fopen($directory . '/fixture-policy.lock', 'c+');
if (!$policyLock || !flock($policyLock, LOCK_SH)) throw new RuntimeException('Fixture policy lock unavailable');
$owner = json_decode((string)file_get_contents($directory . '/owner.json'), true, 16, JSON_THROW_ON_ERROR);
if (($owner['synthetic'] ?? false) !== true || ($owner['directory'] ?? '') !== $directory
    || !hash_equals((string)$owner['configSha256'], (string)hash_file('sha256', $directory . '/config.php'))) throw new RuntimeException('Owned configuration mismatch');
define('GENESIS_LOCAL_TEST_CONFIG', $directory . '/config.php');
$config = require GENESIS_LOCAL_TEST_CONFIG;
if ($config['db_path'] !== $directory . '/genesis.sqlite' || $config['session_path'] !== $directory . '/sessions'
    || $config['app_url'] !== $owner['origin']) throw new RuntimeException('Fixture isolation mismatch');
$path = parse_url((string)($_SERVER['REQUEST_URI'] ?? ''), PHP_URL_PATH);
if ($path === '/api/qa/identity') {
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode(['synthetic' => true, 'runId' => $owner['runId']], JSON_THROW_ON_ERROR);
    exit;
}
// Compatibility adapter for the repository's opt-in JVM/native HTTP tests.
// It is reachable only inside the same owned, credential-free QA runtime.
if (is_string($path) && str_starts_with($path, '/__fixture/') && is_file($directory . '/legacy-http.json')) {
    $legacy = json_decode((string)file_get_contents($directory . '/legacy-http.json'), true, 16, JSON_THROW_ON_ERROR);
    if (($legacy['synthetic'] ?? false) !== true) throw new RuntimeException('Legacy fixture marker required');
    foreach (['bootstrap','repository','google','shared-projects'] as $module) require_once dirname(__DIR__, 2) . '/server/src/' . $module . '.php';
    if ($path === '/__fixture/sign-in') {
        $actor = (string)($_GET['actor'] ?? '');
        if (!in_array($actor, ['editor','viewer'], true)) { http_response_code(400); exit; }
        $user = genesisFindUser($legacy['actors'][$actor] ?? '');
        if (!$user || $user['email'] !== 'improvements-' . $actor . '@example.invalid' || genesisIsAdminUser($user) || genesisSharedTester($user)) throw new RuntimeException('Invalid legacy fixture actor');
        genesisEstablishGoogleSession($user, $user['google_sub']);
        header('Location: /'); exit;
    }
    http_response_code(404); exit;
}
if (!is_string($path) || !str_starts_with($path, '/api/')) { http_response_code(404); exit; }
$_GET['path'] = substr($path, 5);
if (getenv('GENESIS_QA_PHONE_PREVIEWS') === '1' && in_array($_GET['path'], ['private-services/task-link-preview', 'qa/preview-count'], true)) {
    require dirname(__DIR__, 2) . '/server/src/bootstrap.php';
    require dirname(__DIR__, 2) . '/server/src/repository.php';
    $userId = genesisRequireUserId();
    if ($userId !== 'qa-' . $owner['runId'] . '-business') genesisJson(['error' => 'UNKNOWN_FIXTURE_ACCOUNT'], 403);
    $events = $directory . '/phone-previews.jsonl';
    header('Cache-Control: no-store');
    if ($_GET['path'] === 'qa/preview-count' && $_SERVER['REQUEST_METHOD'] === 'GET') {
        genesisJson(['count' => is_file($events) ? count(file($events, FILE_IGNORE_NEW_LINES)) : 0]);
    }
    if ($_GET['path'] !== 'private-services/task-link-preview' || $_SERVER['REQUEST_METHOD'] !== 'POST') genesisJson(['error' => 'METHOD_NOT_ALLOWED'], 405);
    genesisRequireCsrf();
    $input = genesisReadJson();
    $matches = ($input['url'] ?? null) === 'https://example.invalid/a%23b?q=%23part';
    $mode = $input['mode'] ?? null;
    $validMode = in_array($mode, ['public', 'private-v1'], true);
    file_put_contents($events, json_encode(['matches' => $matches, 'mode' => $validMode ? $mode : 'invalid'], JSON_THROW_ON_ERROR) . "\n", FILE_APPEND | LOCK_EX);
    if (!$matches || !$validMode) genesisJson(['error' => 'PREVIEW_REQUEST_MISMATCH'], 422);
    genesisJson(['preview' => ['title' => 'Fixture ' . $mode]]);
}
if ($_GET['path'] === 'qa/login') {
    require dirname(__DIR__, 2) . '/server/src/bootstrap.php';
    require dirname(__DIR__, 2) . '/server/src/repository.php';
    require dirname(__DIR__, 2) . '/server/src/calendar-direction.php';
    $direction = $_GET['calendar_direction'] ?? null;
    if ($direction !== null && (!is_string($direction) ||
        !genesisCalendarDirectionEnabled($direction, ($config['sunna_web_enabled'] ?? false) === true))) {
        genesisJson(['error' => 'CALENDAR_DIRECTION_UNAVAILABLE'], 400);
    }
    $existingUserId = genesisCurrentUserId();
    if ($direction !== null && $existingUserId !== null) {
        genesisJson(['error' => 'SIGN_OUT_REQUIRED'], 409);
    }
    $users = json_decode((string)file_get_contents($directory . '/users.json'), true, 16, JSON_THROW_ON_ERROR)['users'];
    $tier = (string)($_GET['tier'] ?? '');
    if (!isset($users[$tier])) genesisJson(['error' => 'UNKNOWN_SYNTHETIC_USER'], 400);
    $user = genesisFindUser($users[$tier]['id']);
    if (!$user || genesisIsAdminUser($user) || genesisSharedTester($user)) throw new RuntimeException('Invalid ordinary fixture user');
    if (!session_regenerate_id(true)) throw new RuntimeException('Cannot rotate synthetic session');
    $sub=$user['google_sub'];$email=$user['email'];
    if(($_GET['identity']??'primary')==='linked'){
        $sub='synthetic-linked-'.$user['id'];$email='linked-'.$user['id'].'@example.invalid';
        genesisDb()->prepare('INSERT OR IGNORE INTO linked_google_accounts(id,owner_user_id,google_sub,email,display_name,created_at,updated_at) VALUES(?,?,?,?,?,?,?)')
            ->execute(['qa-link-'.$user['id'],$user['id'],$sub,$email,'Synthetic linked identity',genesisNow(),genesisNow()]);
    }
    genesisEstablishGoogleSession($user, $sub, ['sub' => $sub, 'email' => $email, 'email_verified' => true], 'web');
    genesisRecordCalendarDirection($_SESSION, (string)$user['id'], $direction);
    if ($direction !== null && ($_GET['navigate'] ?? null) === '1') {
        header('Cache-Control: no-store');
        header('Location: /' . $direction, true, 303);
        exit;
    }
    genesisJson(['ok' => true, 'synthetic' => true, 'userId' => $user['id']]);
}
if (in_array($_GET['path'], ['qa/identity-confirmation','qa/enrollment-provider'], true)) {
    // Synthetic provider delivery only, under the CLI/loopback/owned-runtime
    // guards above. The actual E2EE route still enforces its real 300s policy.
    require dirname(__DIR__, 2) . '/server/src/bootstrap.php';
    require dirname(__DIR__, 2) . '/server/src/repository.php';
    if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST' || ($config['e2ee_v1_enabled'] ?? false) !== true) genesisJson(['error' => 'NOT_FOUND'], 404);
    $userId = genesisRequireUserId();
    genesisRequireCsrf();
    $users = json_decode((string)file_get_contents($directory . '/users.json'), true, 16, JSON_THROW_ON_ERROR)['users'];
    $known = array_column($users, 'id');
    $user = genesisFindUser($userId);
    $syntheticSubs = array_map(static fn(string $id): string => 'fresh-synthetic-'.$id, $known);
    if (!$user || (!in_array($userId, $known, true) && !in_array($user['google_sub'], $syntheticSubs, true)) || !str_ends_with($user['email'], '@example.invalid') || genesisIsAdminUser($user) || genesisSharedTester($user)) throw new RuntimeException('Ordinary synthetic identity required');
    $input = genesisReadJson();
    require_once __DIR__ . '/enrollment-provider.php';
    if ($_GET['path'] === 'qa/enrollment-provider') {
        if (!is_string($input['nonce'] ?? null) || !preg_match('/\A[A-Za-z0-9_-]{43}\z/D',$input['nonce']) || !is_bool($input['recent'] ?? null))
            genesisJson(['error' => 'INVALID_CONFIRMATION'], 400);
        genesisJson(['idToken' => genesisQaEnrollmentToken($user, $input['nonce'], $input['recent'], ($input['newAccount'] ?? false) === true)]);
    }
    if (!is_bool($input['confirmed'] ?? null)) genesisJson(['error' => 'INVALID_CONFIRMATION'], 400);
    if (!$input['confirmed']) unset($_SESSION['e2ee_confirmation']);
    elseif (isset($input['intent'])) {
        require_once dirname(__DIR__,2) . '/server/src/e2ee-enrollment.php';
        require_once dirname(__DIR__,2) . '/server/src/native-auth.php';
        $nonce = genesisNativeChallenge($_SESSION, time());
        $challenge = genesisNativeConsumeChallenge($_SESSION, time());
        genesisE2eeConfirmEnrollment($userId, $input['intent'], genesisQaEnrollmentToken($user, $nonce, true), $challenge);
    }
    genesisJson(['synthetic' => true, 'confirmed' => $input['confirmed']]);
}
require dirname(__DIR__, 2) . '/server/public/api/index.php';
