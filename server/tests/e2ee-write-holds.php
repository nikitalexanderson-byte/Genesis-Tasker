<?php
declare(strict_types=1);

if (getenv('GENESIS_IMPROVEMENTS_TEST') !== 'isolated') throw new RuntimeException('Isolated synthetic environment required.');
// Reuse a migrated synthetic account with two key epochs and signed operations.
require __DIR__ . '/e2ee-store.php';

function holdTool(string $action, string $kind, string $scopeId): array {
    $spec = [1 => ['pipe', 'w'], 2 => ['pipe', 'w']];
    $process = proc_open([PHP_BINARY, '-c', php_ini_loaded_file(), dirname(__DIR__) . '/tools/e2ee-write-hold.php',
        $action, $kind, $scopeId], $spec, $pipes);
    if (!is_resource($process)) throw new RuntimeException('E2EE_HOLD_TOOL_START_FAILED');
    $result = stream_get_contents($pipes[1]);
    fclose($pipes[1]);
    $error = stream_get_contents($pipes[2]);
    fclose($pipes[2]);
    if (proc_close($process) !== 0) throw new RuntimeException('E2EE_HOLD_TOOL_FAILED ' . trim($error));
    return json_decode($result, true, 16, JSON_THROW_ON_ERROR);
}

$pending = storePut('workspace-main', 2, []);
$before = genesisE2eeManifest($db, genesisE2eeScope($owner, $scopeId));
$scope = genesisE2eeScope($owner,$scopeId);
$different = storePair();
$copy = static function(string $id,string $signer,string $receiver) use ($db,$scope): void {
    $peer = array_replace($scope, ['scope_id'=>$id,'kind'=>'project','resource_id'=>$id,
        'recovery_signing_key'=>$signer,'recovery_receiving_key'=>$receiver]);
    $columns = array_keys($scope);
    $db->prepare('INSERT INTO e2ee_scopes ('.implode(',',$columns).') VALUES ('.
        implode(',',array_fill(0,count($columns),'?')).')')->execute(array_values($peer));
};
$copy('peer-signer',$authority['signingKey'],$different['receivingKey']);
$copy('peer-receiver',$different['signingKey'],$authority['receivingKey']);
$copy('independent',$different['signingKey'],$different['receivingKey']);
foreach (['scope', 'recovery'] as $kind) {
    $state = holdTool('pause', $kind, $scopeId);
    storeCheck($state['writesPaused'] && $state['holdInstalled']);
    storeCheck(holdTool('pause', $kind, $scopeId) === $state);
    storeCheck(holdTool('status', $kind, $scopeId) === $state);
    foreach(['peer-signer','peer-receiver'] as $peer) storeCheck(holdTool('status','scope',$peer)['writesPaused'] === ($kind==='recovery'));
    storeCheck(holdTool('status','scope','independent')['writesPaused'] === false);
    storeReject(fn() => genesisE2eeExecute($owner, $pending, $session), 'E2EE_SCOPE_WRITES_PAUSED');
    storeCheck(genesisE2eeExecute($owner, $accepted, $session) === $acceptedResult);
    $read = genesisE2eeRead($owner, storeCommand('get', ['domain' => 'workspace', 'objectId' => 'workspace-main']), $session);
    storeCheck($read['envelopes'] === [$accepted['command']['payload']['envelope']]);
    storeCheck(genesisE2eeManifest($db, genesisE2eeScope($owner, $scopeId)) === $before);
}
storeReject(fn()=>$copy('future-scope',$different['signingKey'],$authority['receivingKey']), 'E2EE_SCOPE_WRITES_PAUSED');
storeCheck(holdTool('resume', 'scope', $scopeId)['writesPaused'] === true);
storeReject(fn() => genesisE2eeExecute($owner, $pending, $session), 'E2EE_SCOPE_WRITES_PAUSED');
storeCheck(holdTool('resume', 'recovery', $scopeId)['writesPaused'] === false);
$result = genesisE2eeExecute($owner, $pending, $session);
storeCheck($result['revision'] === 3 && genesisE2eeExecute($owner, $pending, $session) === $result);
echo "PASS operator holds survive process exit, preserve reads and prior receipts, keep new writes pending and overlap independently.\n";
