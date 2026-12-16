<?php
declare(strict_types=1);

// CLI-only synthetic users. Nothing in this harness is loaded by the production API.
if (PHP_SAPI !== 'cli') exit(1);
$options = getopt('', ['dir:', 'origin:', 'run-id:', 'backup', 'e2ee', 'e2ee-peer', 'e2ee-all-accounts', 'e2ee-large-initial', 'e2ee-map-history', 'drive', 'calendar-directions', 'calendar-oauth']);
$directory = str_replace('\\', '/', (string)($options['dir'] ?? ''));
$origin = (string)($options['origin'] ?? 'http://127.0.0.1:4380');
$runId = (string)($options['run-id'] ?? ('run-' . gmdate('Ymd-His') . '-' . bin2hex(random_bytes(4))));
if ($directory === '' || !preg_match('/\A[a-zA-Z0-9-]{6,80}\z/D', $runId)
    || !preg_match('~\Ahttps?://(?:127\.0\.0\.1|localhost):\d{4,5}\z~D', $origin)) throw new RuntimeException('Explicit local fixture directory and origin required');
if (file_exists($directory)) throw new RuntimeException('Fresh fixture directory required; existing data will not be replaced');
if (!mkdir($directory . '/sessions', 0700, true)) throw new RuntimeException('Cannot create owned runtime');
$directory = str_replace('\\', '/', (string)realpath($directory));
$config = [
    // Explicit synthetic-only opt-in; this file is never part of server/public.
    'e2ee_v1_enabled' => array_key_exists('e2ee', $options),
    'e2ee_v1_allow_all_authenticated' => array_key_exists('e2ee-all-accounts', $options),
    'e2ee_v1_pilot_users' => array_key_exists('e2ee', $options) && !array_key_exists('e2ee-all-accounts', $options)
        ? ['qa-' . $runId . '-business', ...(array_key_exists('e2ee-peer', $options) ? ['qa-' . $runId . '-premium4life'] : [])]
        : [],
    'backup_v1_enabled' => array_key_exists('backup',$options),
    'private_drive_enabled' => array_key_exists('drive',$options),
    'app_url' => $origin, 'google_only' => true,
    'sunna_web_enabled' => array_key_exists('calendar-directions', $options),
    'google_client_id' => array_key_exists('calendar-oauth',$options) ? 'isolated-calendar-client' : (array_key_exists('drive',$options) ? 'isolated-drive-client' : (array_key_exists('e2ee',$options) ? 'isolated-enrollment.apps.googleusercontent.com' : '')),
    'google_client_secret' => array_key_exists('calendar-oauth',$options) ? 'isolated-calendar-secret' : (array_key_exists('drive',$options) ? 'isolated-drive-client-secret' : ''),
    'gigachat_enabled' => false, 'gemini_enabled' => false, 'physis_enabled' => true,
    'crypto_key' => base64_encode(random_bytes(32)), 'db_path' => $directory . '/genesis.sqlite',
    'session_path' => $directory . '/sessions', 'cookie_secure' => parse_url($origin, PHP_URL_SCHEME) === 'https', 'timezone' => 'Europe/Moscow',
    'admin_email' => 'no-admin-' . $runId . '@example.invalid',
    'notifications' => ['email' => ['transport' => 'disabled']], 'billing' => ['enabled' => false],
];
$scopeList = '';
if (array_key_exists('e2ee-large-initial', $options)) {
    file_put_contents($directory.'/initial-plan-scopes.json', '[]', LOCK_EX);
    $scopeList = " + ['e2ee_paged_initial_plan_scopes'=>json_decode(file_get_contents(__DIR__.'/initial-plan-scopes.json'),true,512,JSON_THROW_ON_ERROR)]";
}
file_put_contents($directory . '/config.php', '<?php return ' . var_export($config, true) . $scopeList . ';', LOCK_EX);
file_put_contents($directory . '/owner.json', json_encode(['runId' => $runId, 'directory' => $directory,
    'configSha256' => hash_file('sha256', $directory . '/config.php'), 'origin' => $origin,
    'synthetic' => true], JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR), LOCK_EX);
define('GENESIS_LOCAL_TEST_CONFIG', $directory . '/config.php');
require dirname(__DIR__, 2) . '/server/src/bootstrap.php';
require dirname(__DIR__, 2) . '/server/src/repository.php';
$users = [];
$fixturePlans = array_combine(['free', 'standart', 'premium', 'business', 'premium4life', 'outsider'], ['free', 'standart', 'premium', 'business', 'premium4life', 'free']);
foreach (['trial-standart','trial-premium','trial-business','trial-soon','trial-expired','trial-invalid'] as $fixture) $fixturePlans[$fixture]='free';
$fixturePlans['trial-paid']='standart';
foreach ($fixturePlans as $tier => $plan) {
    $id = 'qa-' . $runId . '-' . $tier;
    $expiry = in_array($plan, ['standart', 'premium', 'business'], true) ? '2035-01-01T00:00:00Z' : null;
    genesisDb()->prepare('INSERT INTO users(id,google_sub,email,display_name,auth_provider,subscription_plan,subscription_valid_until,shared_projects_enabled,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
        ->execute([$id, 'synthetic-' . $id, $id . '@example.invalid', 'QA ' . ucfirst($tier), 'google', $plan, $expiry, 1, genesisNow(), genesisNow()]);
    $user = genesisEnsureWorkspaceKey(genesisFindUser($id));
    if (genesisIsAdminUser($user) || genesisSharedTester($user)) throw new RuntimeException('Ordinary tariff fixture acquired elevated role');
    $users[$tier] = ['id' => $id, 'plan' => $plan, 'role' => 'ordinary-user', 'validUntil' => $expiry,
        'loginPath' => '/api/qa/login?tier=' . $tier];
}
if (array_key_exists('e2ee-large-initial', $options) || array_key_exists('e2ee-map-history', $options)) {
    require __DIR__.'/large-initial-mindmaps.php';
    $seed = genesisQaLargeInitialMindmaps($users['business']['id'], array_key_exists('e2ee-map-history', $options));
    if ($seed['seededE2eeObjects'] !== 0) throw new RuntimeException('Expected an empty encrypted catalogue.');
    file_put_contents($directory.'/initial-plan-source.json', json_encode($seed, JSON_THROW_ON_ERROR));
}
session_write_close();
file_put_contents($directory . '/users.json', json_encode(['runId' => $runId, 'users' => $users], JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR), LOCK_EX);
echo json_encode(['status' => 'READY', 'runId' => $runId, 'directory' => $directory, 'usersPath' => $directory . '/users.json',
    'origin' => $origin, 'externalDelivery' => 'disabled', 'adminUsers' => 0], JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR) . "\n";
