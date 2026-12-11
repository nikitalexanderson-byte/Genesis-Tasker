<?php
declare(strict_types=1);

function genesisTaskPreviewTarget(string $url): ?array
{
    if (strlen($url) > 4096 || str_contains($url, '\\') || preg_match('/[\p{C}\p{Z}]/u', $url) !== 0) return null;
    $url = explode('#', $url, 2)[0];
    $parts = parse_url($url);
    if (!is_array($parts) || isset($parts['user']) || isset($parts['pass'])) return null;
    $scheme = strtolower((string)($parts['scheme'] ?? ''));
    $host = strtolower(rtrim((string)($parts['host'] ?? ''), '.'));
    if (!in_array($scheme, ['http', 'https'], true) || !str_contains($host, '.') ||
        !filter_var($host, FILTER_VALIDATE_DOMAIN, FILTER_FLAG_HOSTNAME) ||
        !preg_match('/\.[a-z][a-z0-9-]*$/D', $host) ||
        $host === 'genesiscalendar.com' || str_ends_with($host, '.genesiscalendar.com') ||
        $host === 'genesiscalendar.ru' || str_ends_with($host, '.genesiscalendar.ru')) return null;
    $port = $scheme === 'https' ? 443 : 80;
    if (isset($parts['port']) && $parts['port'] !== $port) return null;
    $origin = "$scheme://$host";
    $path = ($parts['path'] ?? '') ?: '/';
    $query = isset($parts['query']) ? '?' . $parts['query'] : '';
    return ['url' => $origin . $path . $query, 'origin' => $origin, 'path' => $path, 'host' => $host, 'port' => $port];
}

function genesisTaskPreviewReference(array $base, string $reference): ?array
{
    $reference = trim($reference);
    if ($reference === '' || str_starts_with($reference, '#')) return null;
    if (preg_match('/^[a-z][a-z0-9+.-]*:/i', $reference)) return genesisTaskPreviewTarget($reference);
    if (str_starts_with($reference, '//')) {
        return genesisTaskPreviewTarget(strtok($base['origin'], ':') . ':' . $reference);
    }
    if ($reference[0] === '/') return genesisTaskPreviewTarget($base['origin'] . $reference);
    if ($reference[0] === '?') return genesisTaskPreviewTarget($base['origin'] . $base['path'] . $reference);
    return genesisTaskPreviewTarget($base['origin'] . substr($base['path'], 0, strrpos($base['path'], '/') + 1) . $reference);
}

function genesisTaskPreviewPublicAddress(string $address): bool
{
    if (!filter_var($address, FILTER_VALIDATE_IP, FILTER_FLAG_GLOBAL_RANGE)) return false;
    if (!str_contains($address, ':')) return true;
    $bytes = inet_pton($address);
    return is_string($bytes) && (ord($bytes[0]) & 0xe0) === 0x20;
}

function genesisTaskPreviewFetch(array $target, float $deadline, bool $image = false): ?array
{
    $bodyLimit = $image ? 192 * 1024 : 256 * 1024;
    $accept = $image ? 'image/jpeg,image/png,image/webp,image/gif' : 'text/html,application/xhtml+xml';
    for ($redirects = 0; $redirects <= 2; ++$redirects) {
        if (microtime(true) >= $deadline) return null;
        $records = @dns_get_record($target['host'], DNS_A | DNS_AAAA);
        if (!is_array($records) || count($records) > 32) return null;
        $addresses = [];
        foreach ($records as $record) {
            $address = $record['ip'] ?? $record['ipv6'] ?? null;
            if ($address === null) continue;
            if (!genesisTaskPreviewPublicAddress($address)) return null;
            $addresses[] = str_contains($address, ':') ? "[$address]" : $address;
        }
        $timeout = (int)(1000 * ($deadline - microtime(true)));
        if (!$addresses || $timeout < 1) return null;
        $handle = curl_init($target['url']);
        if ($handle === false) return null;
        $body = '';
        $truncated = false;
        $location = '';
        $headers = 0;
        $resolve = $target['host'] . ':' . $target['port'] . ':' . implode(',', $addresses);
        curl_setopt_array($handle, [
            CURLOPT_PROTOCOLS => CURLPROTO_HTTP | CURLPROTO_HTTPS,
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_PROXY => '',
            CURLOPT_NETRC => CURL_NETRC_IGNORED,
            CURLOPT_RESOLVE => [$resolve],
            CURLOPT_NOSIGNAL => true,
            CURLOPT_CONNECTTIMEOUT_MS => min(1500, $timeout),
            CURLOPT_TIMEOUT_MS => $timeout,
            CURLOPT_SSL_VERIFYPEER => true,
            CURLOPT_SSL_VERIFYHOST => 2,
            CURLOPT_HTTPHEADER => ["Accept: $accept", 'Accept-Encoding: identity'],
            CURLOPT_USERAGENT => 'GENESIS Link Preview',
            CURLOPT_HEADERFUNCTION => static function ($handle, string $line) use (&$location, &$headers): int {
                $headers += strlen($line);
                if ($headers > 16384) return 0;
                if (str_starts_with($line, 'HTTP/')) $location = '';
                if (strncasecmp($line, 'Location:', 9) === 0) $location = trim(substr($line, 9));
                return strlen($line);
            },
            CURLOPT_WRITEFUNCTION => static function ($handle, string $chunk) use (&$body, &$truncated, $bodyLimit): int {
                $left = $bodyLimit - strlen($body);
                if (strlen($chunk) <= $left) {
                    $body .= $chunk;
                    return strlen($chunk);
                }
                $body .= substr($chunk, 0, $left);
                $truncated = true;
                return 0;
            },
        ]);
        $ok = curl_exec($handle);
        $info = curl_getinfo($handle);
        $status = (int)($info['http_code'] ?? 0);
        if (in_array($status, [301, 302, 303, 307, 308], true)) {
            $target = genesisTaskPreviewReference($target, $location);
            if ($target === null) return null;
            continue;
        }
        if ($status !== 200 || ($ok === false && (!$truncated || $image))) return null;
        return ['body' => $body, 'type' => (string)($info['content_type'] ?? ''), 'target' => $target];
    }
    return null;
}

function genesisTaskPreviewMetadata(string $html, string $contentType): array
{
    if (preg_match('/charset\s*=\s*["\']?([a-z0-9_-]+)/i', $contentType, $match)) {
        try { $html = mb_convert_encoding($html, 'UTF-8', $match[1]); }
        catch (ValueError) { $html = mb_scrub($html, 'UTF-8'); }
    } else {
        $html = mb_scrub($html, 'UTF-8');
    }
    $document = new DOMDocument();
    if ($html === '' || !@$document->loadHTML('<?xml encoding="UTF-8">' . $html, LIBXML_NONET | LIBXML_NOERROR | LIBXML_NOWARNING)) return [];
    $tags = [];
    $xpath = new DOMXPath($document);
    foreach ($xpath->query('//head/meta[@content]') as $element) {
        $key = strtolower($element->getAttribute('property') ?: $element->getAttribute('name'));
        if (in_array($key, ['og:title', 'og:description', 'og:image', 'twitter:title', 'twitter:description', 'twitter:image', 'description'], true)) {
            $value = trim($element->getAttribute('content'));
            if ($value !== '') $tags[$key] ??= $value;
        }
    }
    $clean = static fn(string $value, int $max): string =>
        mb_substr(trim((string)preg_replace('/[\p{Z}\p{Cc}\p{Cf}]+/u', ' ', $value)), 0, $max);
    return [
        'title' => $clean($tags['og:title'] ?? $tags['twitter:title'] ?? $xpath->evaluate('string(//head/title[1])'), 160),
        'description' => $clean($tags['og:description'] ?? $tags['twitter:description'] ?? $tags['description'] ?? '', 300),
        'image' => $tags['og:image'] ?? $tags['twitter:image'] ?? '',
    ];
}

function genesisPruneExpiredTaskPreviews(PDO $db, int $now): int
{
    $prune = $db->prepare('DELETE FROM task_link_preview_cache WHERE expires_at <= ?');
    $prune->execute([$now]);
    return $prune->rowCount();
}

function genesisCachePublicTaskPreview(PDO $db, string $owner, string $key, int $expires, array $result): void
{
    // A transfer can commit while DNS, redirects or image fetching is in progress.
    // Evaluate the final state in the same SQLite statement as the cache write.
    $db->prepare("INSERT INTO task_link_preview_cache(cache_key,expires_at,preview_json,owner_id)
        SELECT ?,?,?,? WHERE NOT EXISTS (
            SELECT 1 FROM e2ee_scopes WHERE kind='personal' AND resource_id=? AND state IN ('active','retirement')
        ) ON CONFLICT(cache_key) DO UPDATE SET expires_at=excluded.expires_at,preview_json=excluded.preview_json,owner_id=excluded.owner_id")
        ->execute([$key, $expires, json_encode($result, JSON_THROW_ON_ERROR), $owner, $owner]);
}

function genesisTaskLinkPreview(string $user, array $input): array
{
    $url = $input['url'] ?? null;
    $mode = $input['mode'] ?? null;
    if (!is_string($url) || !in_array($mode, ['public', 'private-v1'], true) ||
        array_diff(array_keys($input), ['url', 'mode'])) throw new InvalidArgumentException('INVALID_LINK_PREVIEW');
    if ($mode === 'public' && in_array(genesisE2eeUserState($user)['state'] ?? null, ['active', 'retirement'], true)) {
        throw new DomainException('E2EE_EXTERNAL_COPY_CONSENT_REQUIRED');
    }
    $target = genesisTaskPreviewTarget($url);
    if ($target === null) return ['preview' => null];
    genesisConsumeApiBudget('user:' . $user, 'task-link-preview', 60, 245760, strlen($url));
    $db = genesisDb();
    $key = hash('sha256', $user . "\0" . $target['url']);
    $now = time();
    if ($mode === 'public') {
        $query = $db->prepare('SELECT preview_json FROM task_link_preview_cache WHERE cache_key=? AND expires_at>?');
        $query->execute([$key, $now]);
        $cached = $query->fetchColumn();
        if (is_string($cached)) return json_decode($cached, true, 8, JSON_THROW_ON_ERROR);
    }
    genesisConsumeApiBudget('service:task-link-preview', 'uncached', 600, 2457600, strlen($url));
    $deadline = microtime(true) + 5;
    $page = genesisTaskPreviewFetch($target, $deadline);
    $result = ['preview' => null];
    if ($page !== null && preg_match('~^(?:text/html|application/xhtml\+xml)(?:\s*;|$)~i', $page['type'])) {
        $metadata = genesisTaskPreviewMetadata($page['body'], $page['type']);
        if ($metadata) {
            $imageTarget = genesisTaskPreviewReference($page['target'], $metadata['image']);
            $image = $imageTarget === null ? null : genesisTaskPreviewFetch($imageTarget, $deadline, true);
            $metadata['image'] = null;
            if ($image !== null) {
                $shape = @getimagesizefromstring($image['body']);
                $mime = $shape['mime'] ?? null;
                if (in_array($mime, ['image/png', 'image/jpeg', 'image/webp', 'image/gif'], true) &&
                    $shape[0] > 0 && $shape[0] <= 2048 && $shape[1] > 0 && $shape[1] <= 2048) {
                    $metadata['image'] = 'data:' . $mime . ';base64,' . base64_encode($image['body']);
                }
            }
            if ($metadata['title'] !== '' || $metadata['description'] !== '' || $metadata['image'] !== null) {
                $result['preview'] = $metadata;
            }
        }
    }
    if ($mode === 'public') {
        genesisCachePublicTaskPreview($db, $user, $key, $now + ($result['preview'] === null ? 120 : 3600), $result);
        genesisPruneExpiredTaskPreviews($db, $now);
        $db->exec('DELETE FROM task_link_preview_cache WHERE cache_key IN (
            SELECT cache_key FROM task_link_preview_cache ORDER BY expires_at DESC,cache_key LIMIT -1 OFFSET 256)');
    }
    return $result;
}
