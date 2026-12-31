<?php
declare(strict_types=1);

if (getenv('GENESIS_FULL_QA') !== 'isolated' || !defined('GENESIS_LOCAL_TEST_CONFIG')) {
    throw new RuntimeException('An isolated fixture is required.');
}
require_once dirname(__DIR__).'/src/bootstrap.php';
require_once dirname(__DIR__).'/src/repository.php';
require_once dirname(__DIR__).'/src/google.php';
require_once dirname(__DIR__).'/src/e2ee-commands.php';
require_once dirname(__DIR__).'/src/e2ee-policy.php';
require_once dirname(__DIR__).'/src/private-google-copy.php';

function copyExpect(bool $condition, string $message): void
{
    if (!$condition) throw new RuntimeException($message);
}

$db = genesisDb();
$owner = 'synthetic-tasks-owner';
$now = genesisNow();
$db->prepare('INSERT INTO users (id,google_sub,email,granted_scopes,created_at,updated_at) VALUES (?,?,?,?,?,?)')
    ->execute([$owner,$owner,'tasks@example.invalid',GENESIS_GOOGLE_TASKS_SCOPE,$now,$now]);
$db->prepare("INSERT INTO e2ee_scopes (scope_id,owner_id,kind,resource_id,state,directory_revision,crypto_epoch,security_epoch,key_id,generation,recovery_signing_key,recovery_receiving_key,recovery_kit,recovery_capsule,checkpoint_hash,created_at,updated_at) VALUES (?,?,'personal',?,'active',1,1,1,'fixture',1,'fixture','fixture','fixture','fixture','fixture',?,?)")
    ->execute(['personal:'.$owner,$owner,$owner,$now,$now]);

// The fixture has the Tasks scope but no OAuth tokens, so valid requests stop
// at the credential check before any network call. Exercise the actual adapter.
$tasksListPath = '/lists/@default/tasks';
$tasksReadPath = $tasksListPath.'?maxResults=100&showCompleted=true&showHidden=true&fields=items%28id%2Cnotes%29%2CnextPageToken';
foreach ([
    ['POST', $tasksListPath],
    ['GET', $tasksReadPath],
    ['GET', $tasksReadPath.'&pageToken=next~page%2B'],
] as [$method, $path]) {
    try {
        genesisPrivateGoogleCopyApi($owner, $owner, 'google-tasks', $method, $path);
        throw new RuntimeException('The account has no usable OAuth credential.');
    } catch (RuntimeException $error) {
        copyExpect($error->getMessage()==='Google Calendar authorization must be renewed.',
            'A valid Tasks request must reach the credential check.');
    }
}
try {
    genesisPrivateGoogleCopyApi($owner, $owner, 'google-tasks', 'GET', '/lists/unrelated/tasks');
    throw new RuntimeException('An unexpected Tasks list was accepted.');
} catch (LogicException $error) {
    copyExpect($error->getMessage()==='E2EE_EXTERNAL_COPY_INVALID',
        'Unexpected Tasks lists must be rejected during request validation.');
}


function copyInput(string $operationId, string $owner): array
{
    return ['operationId'=>$operationId,'provider'=>'google-tasks','accountId'=>$owner,'consentVersion'=>'external-copy-336-v1',
        'copy'=>['title'=>'Synthetic task','description'=>'Synthetic private body','dueDate'=>null,'startDate'=>null,
            'startTime'=>null,'endTime'=>null,'timeZone'=>'UTC','completedAt'=>null]];
}

$input = copyInput('aaaaaaaa-0000-4000-8000-000000000001',$owner);
$calls = [];
$providerTask = null;
$transport = static function(string $actor,string $account,string $provider,string $method,string $path,?array $body=null) use(&$calls,&$providerTask,$db,$owner,$input): array {
    $calls[] = $method;
    if ($method==='POST') {
        $receipt = $db->prepare('SELECT state,external_id FROM private_external_copies WHERE user_id=? AND operation_id=?');
        $receipt->execute([$owner,$input['operationId']]);
        copyExpect(!$db->inTransaction() && $receipt->fetch()===['state'=>'attempted','external_id'=>null],'Attempt must be durable before POST.');
        copyExpect($actor===$owner && $account===$owner && $provider==='google-tasks' && $path==='/lists/@default/tasks','Provider binding changed.');
        $providerTask = ['id'=>'synthetic-google-id','notes'=>$body['notes']];
        throw new RuntimeException('Synthetic response lost after provider commit.');
    }
    return str_contains($path,'&pageToken=next-page') ? ['items'=>[$providerTask]] : ['items'=>[],'nextPageToken'=>'next-page'];
};
$lost = genesisPrivateGoogleCopy($owner,$input,$transport);
copyExpect($lost['state']==='uncertain' && $lost['externalId']===null && $calls===['POST'],'Lost acknowledgement must remain uncertain.');
$recovered = genesisPrivateGoogleCopy($owner,$input,$transport,reconcileOnly:true);
copyExpect($recovered['state']==='complete' && $recovered['externalId']==='synthetic-google-id' && $calls===['POST','GET','GET'],'Reconciliation must find the marker without a second POST.');
copyExpect(genesisPrivateGoogleCopy($owner,$input,$transport,reconcileOnly:true)===$recovered && $calls===['POST','GET','GET'],'A complete receipt should not call Google again.');

$stopped = copyInput('aaaaaaaa-0000-4000-8000-000000000002',$owner);
$db->prepare('INSERT INTO private_external_copies VALUES(?,?,?,?,?,?,?,?,?)')
    ->execute([$owner,$stopped['operationId'],'google-tasks',$owner,hash('sha256',genesisE2eeCanonical($stopped)),'attempted',null,$now,$now]);
$reconciled = [];
$result = genesisPrivateGoogleCopy($owner,$stopped,static function(string $actor,string $account,string $provider,string $method)use(&$reconciled):array {
    $reconciled[] = $method;
    return ['items'=>[]];
},reconcileOnly:true);
copyExpect($result['state']==='uncertain' && $result['externalId']===null && $reconciled===['GET'],'A crash before dispatch must leave only manual reconciliation.');

$missing = copyInput('aaaaaaaa-0000-4000-8000-000000000003',$owner);
$noProviderCalls = 0;
$result = genesisPrivateGoogleCopy($owner,$missing,static function()use(&$noProviderCalls):array {
    $noProviderCalls++;
    return ['id'=>'unexpected-provider-call'];
},reconcileOnly:true);
copyExpect($result['state']==='uncertain' && $noProviderCalls===0,'A manual check for an unknown operation must never send a copy.');
$receipt = $db->prepare('SELECT 1 FROM private_external_copies WHERE user_id=? AND operation_id=?');
$receipt->execute([$owner,$missing['operationId']]);
copyExpect(!$receipt->fetchColumn(),'A manual check must not create an attempt for an unknown operation.');
$receipt->closeCursor();

echo "PASS Google Tasks loss after POST, retry by marker and stop before POST.\n";
