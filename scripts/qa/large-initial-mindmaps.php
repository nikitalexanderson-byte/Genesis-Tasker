<?php
declare(strict_types=1);

/** Populate only the new local fixture's ordinary legacy map store. */
function genesisQaLargeInitialMindmaps(string $owner): array
{
    if (PHP_SAPI !== 'cli' || !defined('GENESIS_LOCAL_TEST_CONFIG') || !str_starts_with($owner, 'qa-')) {
        throw new RuntimeException('An isolated fixture owner is required.');
    }
    require_once dirname(__DIR__, 2) . '/server/src/mindmaps.php';
    $account = genesisFindUser($owner);
    $key = base64_decode(genesisDecrypt($account['workspace_key_enc']), true);
    if (!is_string($key) || strlen($key) !== 32) throw new RuntimeException('Legacy fixture key required.');
    $chunk = static fn(string $type, string $bytes): string =>
        pack('N', strlen($bytes)) . $type . $bytes . pack('N', crc32($type . $bytes));
    $first = $last = '';
    try {
        for ($map = 0; $map < 10; ++$map) {
            $id = 'qa-initial-map-' . $map;
            $nodes = [];
            for ($n = 0; $n < 505; ++$n) {
                $ordinal = $map * 505 + $n;
                $pixel = "\0" . substr(pack('N', $ordinal), 1);
                $png = "\x89PNG\r\n\x1a\n" . $chunk('IHDR', pack('N2C5', 1, 1, 8, 2, 0, 0, 0))
                    . $chunk('IDAT', gzcompress($pixel)) . $chunk('IEND', '');
                $last = hash('sha256', $png);
                if ($ordinal === 0) $first = $last;
                $nodes[] = ['id'=>'node-'.$n, 'parentId'=>$n === 0 ? null : 'node-0',
                    'kind'=>'idea', 'text'=>'Point '.$ordinal, 'note'=>'',
                    'presentation'=>['image'=>['data'=>'data:image/png;base64,'.base64_encode($png), 'alt'=>'Pixel '.$ordinal, 'fit'=>'contain']]];
            }
            $document = ['schemaVersion'=>1, 'id'=>$id, 'title'=>'Synthetic colour samples '.$map,
                'projectId'=>null, 'pinned'=>false, 'archived'=>false, 'nodes'=>$nodes, 'links'=>[]];
            $iv = random_bytes(12);
            $cipher = openssl_encrypt(json_encode($document, JSON_THROW_ON_ERROR), 'aes-256-gcm', $key,
                OPENSSL_RAW_DATA, $iv, $tag, 'genesis-mindmap-v1:'.$owner.':map:'.$id);
            if ($cipher === false) throw new RuntimeException('Legacy fixture encryption failed.');
            $result = genesisSaveMindmap($owner, $id, ['schemaVersion'=>1, 'operationId'=>'save-'.$id,
                'expectedRevision'=>0, 'ciphertext'=>base64_encode($cipher.$tag), 'iv'=>base64_encode($iv)]);
            if ($result['revision'] !== 1) throw new RuntimeException('Expected an initial ordinary revision.');
        }
    } finally { sodium_memzero($key); }
    return ['legacyMaps'=>10, 'legacyImages'=>5050, 'firstImageSha256'=>$first, 'lastImageSha256'=>$last,
        'seededE2eeObjects'=>(int)genesisDb()->query('SELECT COUNT(*) FROM e2ee_objects')->fetchColumn()];
}
