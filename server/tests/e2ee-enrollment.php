<?php
declare(strict_types=1);
require_once dirname(__DIR__) . '/src/e2ee-api.php';
require_once dirname(__DIR__) . '/src/resource-limits.php';
require_once dirname(__DIR__) . '/src/google.php';

$pilot = ['e2ee_v1_enabled' => true, 'e2ee_v1_pilot_users' => ['existing']];
$all = ['e2ee_v1_allow_all_authenticated' => true];
$cases = [
    'unconfigured' => [[], 'new', false],
    'all requires master switch' => [$all, 'new', false],
    'disabled even for listed account' => [['e2ee_v1_enabled' => false] + $all + $pilot, 'existing', false],
    'master switch requires boolean' => [['e2ee_v1_enabled' => 'true'] + $all, 'new', false],
    'existing pilot unchanged' => [$pilot, 'existing', true],
    'new account outside pilot' => [$pilot, 'new', false],
    'malformed pilot list' => [['e2ee_v1_pilot_users' => 'new'] + $pilot, 'new', false],
    'list compares identifiers strictly' => [['e2ee_v1_pilot_users' => [123]] + $pilot, '123', false],
    'string does not open enrollment' => [['e2ee_v1_allow_all_authenticated' => 'true'] + $pilot, 'new', false],
    'all admits newly registered account' => [$all + $pilot, 'new', true],
    'all works without a pilot list' => [$all + ['e2ee_v1_enabled' => true], 'new', true],
    'empty identity is ineligible' => [$all + $pilot, '', false],
];
foreach ($cases as $name => [$config, $userId, $expected]) {
    if (genesisE2eeEnrollmentAllowed($userId, $config) !== $expected) {
        throw new RuntimeException("Unexpected E2EE enrollment decision: $name");
    }
}
echo count($cases) . " E2EE enrollment decisions passed\n";

$freshness = new GenesisResourceLimitException(403, 'GOOGLE_FRESH_AUTH_NOT_PROVEN');
$callbackCases = [
    ['e2ee-confirm', $freshness, 'e2ee_fresh_login_required'],
    ['login', $freshness, 'oauth_failed'],
    ['reauth', $freshness, 'oauth_failed'],
    ['recovery', $freshness, 'oauth_failed'],
    ['e2ee-confirm', new GenesisResourceLimitException(403, 'GOOGLE_IDENTITY_NOT_LINKED'), 'oauth_failed'],
    ['e2ee-confirm', new GenesisResourceLimitException(409, 'E2EE_CONFIRMATION_STALE'), 'oauth_failed'],
    ['e2ee-confirm', new GenesisResourceLimitException(500, $freshness->getMessage()), 'oauth_failed'],
    ['e2ee-confirm', new RuntimeException($freshness->getMessage()), 'oauth_failed'],
];
foreach ($callbackCases as [$purpose, $error, $expected]) {
    if (genesisGoogleCallbackError($purpose, $error) !== $expected) {
        throw new RuntimeException("Unexpected public callback error for $purpose");
    }
}
echo count($callbackCases) . " OAuth callback error decisions passed\n";
