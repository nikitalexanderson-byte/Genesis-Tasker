<?php
declare(strict_types=1);
if (PHP_SAPI !== 'cli' || $argc !== 4) exit(1);
[$script, $dir, $run, $mode] = $argv;
$dir = str_replace('\\','/', (string)realpath($dir));
$ownerFile = $dir.'/owner.json';
$configFile = $dir.'/config.php';
if (!is_file($ownerFile) || !is_file($configFile) || is_link($configFile) || !in_array($mode, ['off','list','all'],true)) exit(2);
$lock = fopen($dir.'/fixture-policy.lock','c+');
if (!$lock || !flock($lock,LOCK_EX)) exit(2);
$owner = json_decode(file_get_contents($ownerFile), true, 16, JSON_THROW_ON_ERROR);
if (($owner['synthetic']??false) !== true || $owner['runId'] !== $run || $owner['directory'] !== $dir
    || !hash_equals($owner['configSha256'],hash_file('sha256',$configFile))) exit(3);
$config = require $configFile;
if ($config['db_path'] !== $dir.'/genesis.sqlite' || $config['session_path'] !== $dir.'/sessions'
    || !preg_match('~\Ahttps?://(?:127\.0\.0\.1|localhost):\d+\z~D',$owner['origin'])) exit(4);
$config['e2ee_v1_enabled'] = $mode !== 'off';
$config['e2ee_v1_allow_all_authenticated'] = $mode === 'all';
file_put_contents($configFile, '<?php return '.var_export($config,true).';', LOCK_EX);
$owner['configSha256'] = hash_file('sha256',$configFile);
file_put_contents($ownerFile,json_encode($owner, JSON_PRETTY_PRINT|JSON_THROW_ON_ERROR),LOCK_EX);
