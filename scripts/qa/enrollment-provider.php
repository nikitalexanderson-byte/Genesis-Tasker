<?php
declare(strict_types=1);

/** Loaded only by the owned CLI/loopback router. Never included in the API distribution. */
function genesisQaEnrollmentToken(array $user, string $nonce, bool $recent, bool $newAccount = false, ?string $fixtureSubject = null): string
{
    $options = ['private_key_type' => OPENSSL_KEYTYPE_RSA, 'private_key_bits' => 2048];
    $bundled = dirname(PHP_BINARY) . '/extras/ssl/openssl.cnf';
    if (PHP_OS_FAMILY === 'Windows' && !getenv('OPENSSL_CONF') && is_file($bundled)) $options['config'] = $bundled;
    $key = openssl_pkey_new($options);
    if (!$key) throw new RuntimeException('Synthetic RSA key unavailable');
    $public = openssl_pkey_get_details($key);
    $now = time();
    $_SESSION['native_google_certs'] = ['expiresAt' => $now + 600, 'keys' => ['qa' => $public['key']]];
    $claims = ['iss' => 'https://accounts.google.com', 'aud' => genesisConfig()['google_client_id'], 'sub' => $newAccount ? 'fresh-synthetic-'.$user['id'] : ($fixtureSubject ?? $_SESSION['auth_identity']['sub']),
        'email' => $newAccount ? 'fresh-'.$user['email'] : $user['email'], 'email_verified' => true, 'nonce' => $nonce, 'iat' => $now, 'exp' => $now + 600, 'auth_time' => $recent ? $now : $now - 601];
    $encode = static fn(string $bytes): string => rtrim(strtr(base64_encode($bytes), '+/', '-_'), '=');
    $data = $encode(json_encode(['alg' => 'RS256', 'kid' => 'qa'], JSON_THROW_ON_ERROR)) . '.' . $encode(json_encode($claims, JSON_THROW_ON_ERROR));
    if (!openssl_sign($data, $signature, $key, OPENSSL_ALGO_SHA256)) throw new RuntimeException('Synthetic provider unavailable');
    return $data . '.' . $encode($signature);
}
