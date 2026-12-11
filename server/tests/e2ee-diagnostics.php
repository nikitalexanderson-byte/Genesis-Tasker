<?php
declare(strict_types=1);

if (getenv('GENESIS_IMPROVEMENTS_TEST') !== 'isolated') throw new RuntimeException('An isolated fixture is required.');
require dirname(__DIR__).'/src/bootstrap.php';
$marker = 'synthetic-diagnostic-' . bin2hex(random_bytes(16));
genesisLogRequestFailure(new RuntimeException($marker));
$log = file_get_contents(dirname(genesisConfig()['db_path']).'/app-error.log');
if (!is_string($log) || !str_contains($log, 'Unhandled API request failure.') ||
    !str_contains($log, '[RuntimeException]') || str_contains($log, $marker)) {
    throw new RuntimeException('The diagnostic did not preserve the technical event and redact its payload.');
}
echo "PASS isolated API error journal retains type and location, zero exception payload matches\n";
