<?php
declare(strict_types=1);
if (PHP_SAPI !== 'cli' || getenv('GENESIS_IMPROVEMENTS_TEST') !== 'isolated')
    throw new RuntimeException('Isolated synthetic environment required.');
$runtime = realpath((string)getenv('GENESIS_QA_TEST_DIR'));
if (!$runtime || !in_array(basename($runtime), ['e2ee-catalogue-capacity','e2ee-catalogue-paged'], true))
    throw new RuntimeException('Isolated catalogue fixture required.');
define('GENESIS_LOCAL_TEST_CONFIG', $runtime . '/tmp/catalogue-closed.php');
require dirname(__DIR__,2) . '/server/src/bootstrap.php';
require dirname(__DIR__,2) . '/server/src/repository.php';
require dirname(__DIR__,2) . '/server/src/e2ee-store.php';
$input = json_decode(stream_get_contents(STDIN), true, 64, JSON_THROW_ON_ERROR);
try {
    $result=genesisE2eeExecute($input['owner'],$input['packet'],$input['session']);
} catch (DomainException $error) {
    if ($error->getMessage()!=='E2EE_OBJECT_CONFLICT') throw $error;
    $result=['conflict'=>true];
}
echo json_encode($result, JSON_THROW_ON_ERROR);
