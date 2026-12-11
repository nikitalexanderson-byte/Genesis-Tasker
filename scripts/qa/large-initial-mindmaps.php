<?php
declare(strict_types=1);

/** Populate ordinary legacy maps, their versions, and diary notes through the application writers. */
function genesisQaLargeInitialMindmaps(string $owner, bool $smallHistory = false): array
{
    if (PHP_SAPI !== 'cli' || !defined('GENESIS_LOCAL_TEST_CONFIG') || !str_starts_with($owner, 'qa-')) {
        throw new RuntimeException('An isolated fixture owner is required.');
    }
    require_once dirname(__DIR__, 2) . '/server/src/mindmaps.php';
    require_once dirname(__DIR__, 2) . '/server/src/diary.php';
    $account = genesisFindUser($owner);
    $key = base64_decode(genesisDecrypt($account['workspace_key_enc']), true);
    if (!is_string($key) || strlen($key) !== 32) throw new RuntimeException('Legacy fixture key required.');
    $chunk = static fn(string $type, string $bytes): string =>
        pack('N', strlen($bytes)) . $type . $bytes . pack('N', crc32($type . $bytes));
    $first = $last = '';
    $maps = $smallHistory ? 2 : 100;
    $versions = $smallHistory ? 3 : 20;
    $notes = $smallHistory ? 2 : 1000;
    try {
        $seal = static function(array $document, string $purpose) use ($key, $owner): array {
            $iv = random_bytes(12);
            $cipher = openssl_encrypt(json_encode($document, JSON_THROW_ON_ERROR), 'aes-256-gcm', $key,
                OPENSSL_RAW_DATA, $iv, $tag, 'genesis-mindmap-v1:'.$owner.':'.$purpose);
            if ($cipher === false) throw new RuntimeException('Legacy fixture encryption failed.');
            return ['schemaVersion'=>1, 'iv'=>base64_encode($iv), 'ciphertext'=>base64_encode($cipher.$tag)];
        };
        for ($map = 0; $map < $maps; ++$map) {
            $id = 'qa-initial-map-' . $map;
            for ($version = 0; $version < $versions; ++$version) {
                $ordinal = $map * $versions + $version;
                $pixel = "\0" . substr(pack('N', $ordinal), 1);
                $png = "\x89PNG\r\n\x1a\n" . $chunk('IHDR', pack('N2C5', 1, 1, 8, 2, 0, 0, 0))
                    . $chunk('IDAT', gzcompress($pixel)) . $chunk('IEND', '');
                $last = hash('sha256', $png);
                if ($ordinal === 0) $first = $last;
                $node = ['id'=>'node-0', 'parentId'=>null,
                    'kind'=>'idea', 'text'=>'Point '.$ordinal, 'note'=>'',
                    'presentation'=>['image'=>['data'=>'data:image/png;base64,'.base64_encode($png), 'alt'=>'Pixel '.$ordinal, 'fit'=>'contain']]];
                $document = ['schemaVersion'=>1, 'id'=>$id, 'title'=>'Synthetic colour samples '.$map,
                    'projectId'=>null, 'pinned'=>false, 'archived'=>false, 'nodes'=>[$node], 'links'=>[]];
                $result = genesisSaveMindmap($owner, $id, $seal($document, 'map:'.$id) +
                    ['operationId'=>'save-'.$id.'-'.$version, 'expectedRevision'=>$version]);
                if ($result['revision'] !== $version + 1) throw new RuntimeException('Expected the next ordinary revision.');
            }
        }
        for ($i = 0; $i < $notes; ++$i) {
            $id = 'qa-initial-note-'.$i;
            $note = ['version'=>1,'id'=>$id,'title'=>'Colour note '.$i,'body'=>'Synthetic observation '.$i,'color'=>'sage',
                'createdAt'=>'2026-11-19T09:00:00Z','updatedAt'=>'2026-11-19T09:00:00Z','archived'=>false,'pinned'=>false,'reaction'=>null];
            $result = genesisSaveDiaryNote($owner, $id, $seal($note, 'diary-note:v1:'.$id) + ['expectedRevision'=>0]);
            if ($result['revision'] !== 1) throw new RuntimeException('Expected an ordinary diary note.');
        }
    } finally { sodium_memzero($key); }
    return ['legacyMaps'=>$maps, 'legacyVersions'=>$maps * $versions, 'legacyImages'=>$maps * $versions, 'legacyDiaryNotes'=>$notes,
        'firstImageSha256'=>$first, 'lastImageSha256'=>$last,
        'seededE2eeObjects'=>(int)genesisDb()->query('SELECT COUNT(*) FROM e2ee_objects')->fetchColumn()];
}
