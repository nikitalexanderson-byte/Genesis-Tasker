<?php
declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

require dirname(__DIR__) . '/src/bootstrap.php';

if ($argc !== 4 || !in_array($argv[1], ['pause', 'status', 'resume'], true)
    || !in_array($argv[2], ['scope', 'recovery'], true)
    || !preg_match('~^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$~D', $argv[3])) {
    fwrite(STDERR, "Usage: php e2ee-write-hold.php pause|status|resume scope|recovery SCOPE_ID\n");
    exit(2);
}
[$action, $kind, $scopeId] = array_slice($argv, 1);
$db = genesisDb();
genesisBeginWriteTransaction($db);
try {
    $query = $db->prepare('SELECT recovery_signing_key,recovery_receiving_key FROM e2ee_scopes WHERE scope_id=?');
    $query->execute([$scopeId]);
    $keys = $query->fetch(PDO::FETCH_NUM);
    $query->closeCursor();
    if ($keys === false) throw new RuntimeException('E2EE_SCOPE_NOT_FOUND');
    [$table, $where, $parameters] = $kind === 'scope'
        ? ['e2ee_scope_write_holds', 'scope_id=?', [$scopeId]]
        : ['e2ee_recovery_write_holds', 'recovery_signing_key=? AND recovery_receiving_key=?', $keys];
    if ($action === 'pause') {
        $placeholders = implode(',', array_fill(0, count($parameters), '?'));
        $db->prepare("INSERT OR IGNORE INTO $table VALUES ($placeholders)")->execute($parameters);
    }
    if ($action === 'resume') $db->prepare("DELETE FROM $table WHERE $where")->execute($parameters);
    $query = $db->prepare("SELECT EXISTS(SELECT 1 FROM $table WHERE $where)");
    $query->execute($parameters);
    $hold = (bool)$query->fetchColumn();
    $query->closeCursor();
    $query = $db->prepare('SELECT EXISTS(SELECT 1 FROM e2ee_held_scopes WHERE scope_id=?)');
    $query->execute([$scopeId]);
    $paused = (bool)$query->fetchColumn();
    $query->closeCursor();
    $db->commit();
    echo json_encode(['scopeId' => $scopeId, 'holdKind' => $kind, 'holdInstalled' => $hold,
        'writesPaused' => $paused], JSON_THROW_ON_ERROR) . PHP_EOL;
} catch (Throwable $error) {
    if ($db->inTransaction()) $db->rollBack();
    fwrite(STDERR, ($error->getMessage() === 'E2EE_SCOPE_NOT_FOUND' ? $error->getMessage() : 'E2EE_HOLD_FAILED') . PHP_EOL);
    exit(1);
}
