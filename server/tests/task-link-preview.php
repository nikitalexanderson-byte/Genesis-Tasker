<?php
declare(strict_types=1);
require dirname(__DIR__) . '/src/task-link-preview.php';

function expectPreviewValue(mixed $expected, mixed $actual): void
{
    if ($expected !== $actual) throw new RuntimeException('Unexpected link preview result');
}

$target = genesisTaskPreviewTarget('https://www.example.com/articles/start#headline');
expectPreviewValue('https://www.example.com/articles/start', $target['url']);
expectPreviewValue('https://www.example.com/articles/cover.png', genesisTaskPreviewReference($target, 'cover.png')['url']);
expectPreviewValue('https://www.example.com/articles/start?image=1', genesisTaskPreviewReference($target, '?image=1')['url']);
expectPreviewValue(null, genesisTaskPreviewTarget('https://genesiscalendar.com/?affairs=shared'));
expectPreviewValue(null, genesisTaskPreviewTarget('https://example.com:8443/'));
expectPreviewValue(null, genesisTaskPreviewTarget('file:///some-file'));
expectPreviewValue(false, genesisTaskPreviewPublicAddress('127.0.0.1'));
expectPreviewValue(false, genesisTaskPreviewPublicAddress('fd00::1'));
expectPreviewValue(true, genesisTaskPreviewPublicAddress('1.1.1.1'));
expectPreviewValue(true, genesisTaskPreviewPublicAddress('2606:4700:4700::1111'));

$metadata = genesisTaskPreviewMetadata('<html><head><title>Fallback</title>
<meta property="og:title" content="Заголовок &amp; тема">
<meta name="description" content=" Короткое  описание ">
<meta property="og:image" content="cover.png"></head><body>Untrusted page</body></html>', 'text/html; charset=UTF-8');
expectPreviewValue(['title' => 'Заголовок & тема', 'description' => 'Короткое описание', 'image' => 'cover.png'], $metadata);
expectPreviewValue([], genesisTaskPreviewMetadata('', 'text/html'));
$db = new PDO('sqlite::memory:', null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
$db->exec('PRAGMA foreign_keys=ON');
$db->exec("CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES ('one'),('two');
    CREATE TABLE e2ee_scopes(kind TEXT,resource_id TEXT,state TEXT);
    INSERT INTO e2ee_scopes VALUES ('personal','one','preparing')");
$db->exec(file_get_contents(dirname(__DIR__).'/migrations/147_task_link_preview_cache.sql'));
$db->exec("INSERT INTO task_link_preview_cache VALUES ('unattributed',999999,'{}')");
$db->exec(file_get_contents(dirname(__DIR__).'/migrations/150_task_link_preview_retention.sql'));
$count = fn() => (int)$db->query('SELECT COUNT(*) FROM task_link_preview_cache')->fetchColumn();
expectPreviewValue(0, $count());
$sample = ['preview'=>['title'=>'Synthetic public metadata']];
genesisCachePublicTaskPreview($db, 'one', 'a', 1000, $sample);
genesisCachePublicTaskPreview($db, 'two', 'b', 500, $sample);
expectPreviewValue(2, $count());
$db->exec("UPDATE e2ee_scopes SET state='active' WHERE resource_id='one'");
expectPreviewValue(1, $count());
genesisCachePublicTaskPreview($db, 'one', 'late', 5000, $sample);
expectPreviewValue(1, $count());
expectPreviewValue(0, genesisPruneExpiredTaskPreviews($db, 499));
expectPreviewValue(1, genesisPruneExpiredTaskPreviews($db, 500));
expectPreviewValue(0, $count());
expectPreviewValue('https://example.com/p%23x?q=%23y', genesisTaskPreviewTarget('https://example.com/p%23x?q=%23y#local')['url']);
echo "PASS preview retention on cutover, concurrent response, scheduled expiry and encoded URL\n";
echo "PASS task link preview URL policy and HTML metadata\n";
