<?php
declare(strict_types=1);

function genesisRuntimeBackupInventory(string $backupRoot, int $retain, ?int $now = null): array
{
    $root = realpath($backupRoot);
    if ($root === false || is_link($backupRoot) || $retain < 1) {
        throw new RuntimeException('Invalid runtime backup inventory root or retention count.');
    }

    $names = scandir($root, SCANDIR_SORT_DESCENDING);
    if ($names === false) {
        throw new RuntimeException('Could not read runtime backup inventory.');
    }
    $minimumAgeDays = 30;
    $cutoff = ($now ?? time()) - $minimumAgeDays * 86400;
    $utc = new DateTimeZone('UTC');
    $expectedFiles = ['config.php', 'genesis.sqlite', 'metadata.json'];
    $snapshots = [];
    foreach ($names as $name) {
        if (!preg_match('/\Aruntime-(\d{8}T\d{6}Z)-\d+\z/', $name, $match)) {
            continue;
        }
        $path = $root . DIRECTORY_SEPARATOR . $name;
        $files = !is_link($path) && is_dir($path) ? scandir($path) : false;
        $complete = $files !== false && array_values(array_diff($files, ['.', '..'])) === $expectedFiles;
        foreach ($expectedFiles as $file) {
            $member = $path . DIRECTORY_SEPARATOR . $file;
            $complete = $complete && !is_link($member) && is_file($member)
                && is_readable($member) && filesize($member) > 0;
        }
        if ($complete) {
            $manifest = $path . DIRECTORY_SEPARATOR . 'metadata.json';
            $metadata = filesize($manifest) <= 4096 ? file_get_contents($manifest) : false;
            $descriptor = $metadata === false ? null : json_decode($metadata, true);
            $complete = ($descriptor['format'] ?? null) === 1
                && ($descriptor['databaseBytes'] ?? null) === filesize($path . DIRECTORY_SEPARATOR . 'genesis.sqlite');
        }
        $created = DateTimeImmutable::createFromFormat('!Ymd\THis\Z', $match[1], $utc);
        $complete = $complete && $created !== false && $created->format('Ymd\THis\Z') === $match[1];
        $snapshots[] = [
            'name' => $name,
            'pairPresent' => $complete,
            'createdAt' => $complete ? $created->getTimestamp() : null,
        ];
    }

    $latestPair = ($snapshots[0]['pairPresent'] ?? false) ? $snapshots[0]['name'] : null;
    $completeCount = 0;
    foreach ($snapshots as &$snapshot) {
        if ($snapshot['pairPresent']) $completeCount++;
        $snapshot['status'] = match (true) {
            !$snapshot['pairPresent'] => 'hold-incomplete',
            $completeCount <= $retain => 'hold-retention-window',
            $snapshot['createdAt'] > $cutoff => 'hold-age-window',
            $latestPair === null => 'hold-replacement-unavailable',
            default => 'review-after-isolated-restore',
        };
        $snapshot['replacementToVerify'] = $snapshot['status'] === 'review-after-isolated-restore' ? $latestPair : null;
    }
    unset($snapshot);
    return ['retentionCount' => $retain, 'minimumAgeDays' => $minimumAgeDays, 'snapshots' => $snapshots];
}

function genesisRuntimeBackupOptions(array $arguments): array
{
    $options = [];
    for ($index = 0, $count = count($arguments); $index < $count; $index++) {
        $parts = explode('=', $arguments[$index], 2);
        $flag = $parts[0];
        $value = $parts[1] ?? null;
        if (!in_array($flag, ['--server-root', '--backup-root', '--retain', '--preview'], true)
            || array_key_exists(substr($flag, 2), $options)) {
            throw new InvalidArgumentException('Unknown or repeated runtime backup option.');
        }
        if ($flag === '--preview') {
            if ($value !== null) throw new InvalidArgumentException('The preview flag takes no value.');
            $options['preview'] = true;
            continue;
        }
        if ($value === null && isset($arguments[$index + 1]) && !str_starts_with($arguments[$index + 1], '--')) {
            $value = $arguments[++$index];
        }
        if ($flag === '--retain') $value ??= '20';
        if ($value === null || $value === '' || ($flag === '--retain' && !ctype_digit($value))) {
            throw new InvalidArgumentException('Invalid runtime backup option value.');
        }
        $options[substr($flag, 2)] = $value;
    }
    return $options;
}

if (realpath($_SERVER['SCRIPT_FILENAME'] ?? '') !== __FILE__) {
    return;
}

if (PHP_SAPI !== 'cli') {
    fwrite(STDERR, "CLI only.\n");
    exit(1);
}

try {
    $options = genesisRuntimeBackupOptions(array_slice($argv, 1));
} catch (InvalidArgumentException $error) {
    fwrite(STDERR, $error->getMessage() . "\n");
    exit(1);
}
$serverRoot = rtrim((string)($options['server-root'] ?? ''), '/');
$backupRoot = rtrim((string)($options['backup-root'] ?? ''), '/');
$retain = max(20, min(100, (int)($options['retain'] ?? 20)));

if (!in_array($serverRoot, [
    '/home/u531952483/domains/genesiscalendar.com/server',
], true)) {
    fwrite(STDERR, "Unsafe server root.\n");
    exit(1);
}

$projectRoot = dirname($serverRoot);
if ($backupRoot !== $projectRoot . '/backups' || is_link($backupRoot)) {
    fwrite(STDERR, "Unsafe backup root.\n");
    exit(1);
}

if (isset($options['preview'])) {
    try {
        $report = genesisRuntimeBackupInventory($backupRoot, $retain);
        fwrite(STDOUT, json_encode($report, JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR) . "\n");
        exit(0);
    } catch (Throwable $error) {
        fwrite(STDERR, $error->getMessage() . "\n");
        exit(1);
    }
}

$configPath = $serverRoot . '/config.php';
if (!is_file($configPath)) {
    fwrite(STDERR, "Runtime config is missing.\n");
    exit(1);
}

$config = require $configPath;
if (!is_array($config)) {
    fwrite(STDERR, "Runtime config is invalid.\n");
    exit(1);
}

$databasePath = (string)($config['db_path'] ?? '');
$runtimeRoot = realpath($serverRoot . '/var');
$databaseRealPath = realpath($databasePath);
if (
    $runtimeRoot === false
    || $databaseRealPath === false
    || !str_starts_with($databaseRealPath, $runtimeRoot . DIRECTORY_SEPARATOR)
) {
    fwrite(STDERR, "Runtime database is missing or outside server/var.\n");
    exit(1);
}

if (!is_dir($backupRoot) && !mkdir($backupRoot, 0700, true) && !is_dir($backupRoot)) {
    fwrite(STDERR, "Could not create backup root.\n");
    exit(1);
}
chmod($backupRoot, 0700);

$name = 'runtime-' . gmdate('Ymd\THis\Z') . '-' . getmypid();
$temporaryPath = $backupRoot . '/.' . $name;
$finalPath = $backupRoot . '/' . $name;

function removeIncompleteBackup(string $directory): void
{
    if (!is_dir($directory)) {
        return;
    }
    foreach (glob($directory . '/*') ?: [] as $file) {
        if (is_file($file)) {
            @unlink($file);
        }
    }
    @rmdir($directory);
}

try {
    if (!mkdir($temporaryPath, 0700, false)) {
        throw new RuntimeException('Could not create temporary backup directory.');
    }

    $configBackup = $temporaryPath . '/config.php';
    if (!copy($configPath, $configBackup)) {
        throw new RuntimeException('Could not copy runtime config.');
    }
    chmod($configBackup, 0600);

    $databaseBackup = $temporaryPath . '/genesis.sqlite';
    $database = new PDO('sqlite:' . $databaseRealPath, null, null, [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_EMULATE_PREPARES => false,
    ]);
    $database->exec('PRAGMA busy_timeout = 10000');
    $database->exec('PRAGMA wal_checkpoint(FULL)');
    $quotedDestination = str_replace("'", "''", $databaseBackup);
    $database->exec("VACUUM INTO '{$quotedDestination}'");
    chmod($databaseBackup, 0600);

    $backupDatabase = new PDO('sqlite:' . $databaseBackup, null, null, [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
    ]);
    $integrity = $backupDatabase->query('PRAGMA integrity_check')->fetchColumn();
    if ($integrity !== 'ok') {
        throw new RuntimeException('Runtime database backup failed its integrity check.');
    }
    unset($backupDatabase);

    $metadata = [
        'createdAt' => gmdate('Y-m-d\TH:i:s\Z'),
        'databaseBytes' => filesize($databaseBackup),
        'format' => 1,
    ];
    $metadataBytes = file_put_contents(
        $temporaryPath . '/metadata.json',
        json_encode($metadata, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR) . "\n",
        LOCK_EX,
    );
    if ($metadataBytes === false) {
        throw new RuntimeException('Could not write runtime backup metadata.');
    }
    chmod($temporaryPath . '/metadata.json', 0600);

    if (!rename($temporaryPath, $finalPath)) {
        throw new RuntimeException('Could not publish runtime backup atomically.');
    }
    chmod($finalPath, 0700);
} catch (Throwable $error) {
    removeIncompleteBackup($temporaryPath);
    fwrite(STDERR, $error->getMessage() . "\n");
    exit(1);
}

fwrite(STDOUT, 'BACKUP_PATH=' . $finalPath . "\n");
