<?php
declare(strict_types=1);

require dirname(__DIR__, 2) . '/ops/backup-runtime.php';

$options = genesisRuntimeBackupOptions(['--server-root=/fixture/server', '--backup-root', '/fixture/backups', '--retain=20', '--preview']);
if ($options !== ['server-root'=>'/fixture/server', 'backup-root'=>'/fixture/backups', 'retain'=>'20', 'preview'=>true]) {
    throw new RuntimeException('Runtime backup preview must retain the documented CLI settings.');
}
foreach ([['--preveiw'], ['--preview=false'], ['--preview', '--preview'], ['--backup-root', '--preview']] as $arguments) {
    try {
        genesisRuntimeBackupOptions($arguments);
        throw new RuntimeException('Invalid runtime backup options must stop before any file operation.');
    } catch (InvalidArgumentException) {
        // Expected refusal.
    }
}

$inventoryRoot = dirname(GENESIS_LOCAL_TEST_CONFIG) . '/runtime-backup-inventory';
mkdir($inventoryRoot);
$newest = 'runtime-20261228T120000Z-10';
$middle = 'runtime-20261227T120000Z-10';
$recent = 'runtime-20261226T120000Z-10';
$oldest = 'runtime-20261128T120000Z-10';
$imported = 'runtime-20261125T120000Z-10';
$now = strtotime('2026-12-28T12:00:00Z');
$members = ['config.php', 'genesis.sqlite', 'metadata.json'];
foreach ([$newest, $middle, $recent, $oldest, $imported] as $name) {
    mkdir($inventoryRoot . '/' . $name);
    foreach ($members as $member) {
        $contents = $member === 'metadata.json' ? '{"format":1,"databaseBytes":9}' : 'synthetic';
        file_put_contents($inventoryRoot . '/' . $name . '/' . $member, $contents);
    }
}
file_put_contents($inventoryRoot . '/' . $imported . '/imported.archive', 'protected');
file_put_contents($inventoryRoot . '/offsite.age', 'outside the inventory');

$inventory = genesisRuntimeBackupInventory($inventoryRoot, 2, $now);
$snapshots = array_column($inventory['snapshots'], null, 'name');
if ($snapshots[$newest]['status'] !== 'hold-retention-window'
    || $snapshots[$middle]['status'] !== 'hold-retention-window'
    || $snapshots[$recent]['status'] !== 'hold-age-window'
    || $snapshots[$oldest]['status'] !== 'review-after-isolated-restore'
    || $snapshots[$oldest]['replacementToVerify'] !== $newest
    || $snapshots[$imported]['status'] !== 'hold-incomplete'
    || count($snapshots) !== 5
    || !is_file($inventoryRoot . '/' . $oldest . '/genesis.sqlite')
    || !is_file($inventoryRoot . '/offsite.age')) {
    throw new RuntimeException('Runtime backup inventory must preserve all files and protect its retention window.');
}

$replacement = $inventoryRoot . '/' . $newest . '/genesis.sqlite';
file_put_contents($replacement, 'short');
$unavailable = genesisRuntimeBackupInventory($inventoryRoot, 2, $now);
$held = array_column($unavailable['snapshots'], null, 'name');
if ($held[$newest]['status'] !== 'hold-incomplete'
    || $held[$oldest]['status'] !== 'hold-replacement-unavailable'
    || $held[$oldest]['replacementToVerify'] !== null) {
    throw new RuntimeException('Runtime backup inventory must stop review when the latest pair is incomplete.');
}
file_put_contents($replacement, 'synthetic');
if (genesisRuntimeBackupInventory($inventoryRoot, 2, $now) !== $inventory) {
    throw new RuntimeException('Runtime backup inventory must resume consistently when the pair returns.');
}

echo "PASS runtime backup preview protects the retention window and held files; a missing replacement blocks review.\n";
