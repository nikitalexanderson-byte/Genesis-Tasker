<?php
declare(strict_types=1);

// Supplies only historical identity/profile state and synthetic Google delivery.
// The Node scenario sends the normal signed requests to the real HTTP entrypoint.
if (PHP_SAPI !== 'cli' || getenv('GENESIS_FULL_QA') !== 'isolated') exit(2);
[$program,$phase,$run] = $argv;
$dir = str_replace('\\','/', (string)realpath((string)getenv('GENESIS_FULL_QA_DIR')));
$marker = json_decode(file_get_contents($dir.'/owner.json'), true, 16, JSON_THROW_ON_ERROR);
if ($marker['synthetic'] !== true || $marker['directory'] !== $dir || $marker['runId'] !== $run
    || !hash_equals($marker['configSha256'],hash_file('sha256',$dir.'/config.php'))) exit(2);
$config = require $dir.'/config.php';
if ($config['db_path'] !== $dir.'/genesis.sqlite' || $config['session_path'] !== $dir.'/sessions'
    || !preg_match('~\Ahttp://127\.0\.0\.1:\d+\z~D',$marker['origin'])) exit(2);
if (in_array($phase,['historical-channel','public-channel'],true)) {
    $lock=fopen($dir.'/fixture-policy.lock','c+');
    if (!$lock || !flock($lock,LOCK_EX)) exit(2);
    $config['google_only'] = $phase === 'public-channel';
    file_put_contents($dir.'/config.php','<?php return '.var_export($config,true).';',LOCK_EX);
    $marker['configSha256']=hash_file('sha256',$dir.'/config.php');
    file_put_contents($dir.'/owner.json',json_encode($marker,JSON_PRETTY_PRINT|JSON_THROW_ON_ERROR),LOCK_EX);
    echo json_encode(['googleOnly'=>$config['google_only']],JSON_THROW_ON_ERROR);
    exit;
}
define('GENESIS_LOCAL_TEST_CONFIG',$dir.'/config.php');
if ($phase !== 'session') session_id($argv[3]);
require dirname(__DIR__,2).'/server/src/bootstrap.php';
require dirname(__DIR__,2).'/server/src/repository.php';
require __DIR__.'/enrollment-provider.php';
$uid = 'history-'.$run;
$email = $uid.'@example.invalid';
$oidcSubject = 'google-'.$run;
if ($phase === 'session') {
    $account = genesisUpsertYandexUser(['id'=>$uid,'email'=>$email,'name'=>'Historical fixture']);
    $_SESSION['user_id'] = $account['id'];
    $_SESSION['csrf'] = bin2hex(random_bytes(24));
    unset($_SESSION['auth_identity'],$_SESSION['authenticated_at']);
    $_SESSION['auth_login_id'] = bin2hex(random_bytes(16));
    $result = ['userId'=>$account['id'],'session'=>session_id()];
} else {
    $account = genesisFindUserByYandexUid($uid);
    if (!$account || genesisCurrentUserId() !== $account['id'] || genesisUserProvider($account) !== 'yandex'
        || $account['email'] !== $email) exit(3);
    if ($phase === 'token') {
        $nonce = $argv[4];
        if (!preg_match('/\A[A-Za-z0-9_-]{43}\z/D',$nonce)) exit(2);
        $result = ['idToken'=>genesisQaEnrollmentToken($account,$nonce,true,false,$oidcSubject)];
    } elseif ($phase === 'existing-link') {
        // Represents an account that already had a verified additional Google identity.
        // No real linked credentials exist in this isolated historical snapshot.
        if (genesisLinkedGoogleAccounts($account['id'])) exit(3);
        $now = genesisNow();
        genesisDb()->prepare('INSERT INTO linked_google_accounts(id,owner_user_id,google_sub,email,display_name,login_active,created_at,updated_at) VALUES(?,?,?,?,?,1,?,?)')
            ->execute([genesisUuid(),$account['id'],$oidcSubject,$email,'Previously linked fixture',$now,$now]);
        $result = ['existingLink'=>true];
    } else exit(2);
}
session_write_close();
echo json_encode($result,JSON_THROW_ON_ERROR);
