<?php
declare(strict_types=1);

function genesisSunnaAvailable(array $config): bool
{
    if (array_key_exists('sunna_web_enabled', $config)) return $config['sunna_web_enabled'] === true;
    $host = parse_url((string)($config['app_url'] ?? ''), PHP_URL_HOST);
    return is_string($host) && strtolower($host) === 'genesiscalendar.com';
}

function genesisCalendarDirectionEnabled(string $direction, bool $sunnaEnabled): bool
{
    return $direction === 'aurora' || ($direction === 'sunna' && $sunnaEnabled);
}

/** Older authenticated sessions use Aurora without changing their stored state. */
function genesisSessionCalendarDirection(array $session, ?string $userId): ?string
{
    if ($userId === null) return null;
    $selection = $session['web_calendar_direction'] ?? null;
    return ($selection['user_id'] ?? null) === $userId && ($selection['direction'] ?? null) === 'sunna'
        ? 'sunna' : 'aurora';
}

function genesisHasExplicitCalendarDirection(array $session, ?string $userId): bool
{
    return $userId !== null && ($session['web_calendar_direction']['user_id'] ?? null) === $userId;
}

/** Called only after a successful login-purpose Google exchange. */
function genesisRecordCalendarDirection(array &$session, string $userId, ?string $direction): void
{
    if ($direction === 'aurora' || $direction === 'sunna') {
        $session['web_calendar_direction'] = ['user_id' => $userId, 'direction' => $direction];
    } elseif (!genesisHasExplicitCalendarDirection($session, $userId)) {
        unset($session['web_calendar_direction']);
    }
}

/** Keep the query and fragment of an OAuth return already checked as same-origin. */
function genesisCalendarDirectionReturn(string $returnTo, string $direction): string
{
    $suffix = strcspn($returnTo, '?#');
    return '/' . $direction . substr($returnTo, $suffix);
}
