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
echo "PASS task link preview URL policy and HTML metadata\n";
