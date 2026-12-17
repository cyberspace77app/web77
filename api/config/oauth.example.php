<?php
/**
 * Copy to oauth.php. That file is gitignored.
 * Register this redirect for each app, with the matching provider name:
 * https://cyberspace77.com/api/oauth.php?provider=google
 * https://cyberspace77.com/api/oauth.php?provider=microsoft
 * https://cyberspace77.com/api/oauth.php?provider=x
 * X uses OAuth 2.0 with a client secret. tweet.read and users.read are enough.
 */

declare(strict_types=1);

if (PHP_SAPI !== "cli") {
    $self = realpath(__FILE__);
    $script = realpath((string)($_SERVER["SCRIPT_FILENAME"] ?? ""));
    if ($self !== false && $self === $script) {
        http_response_code(403);
        exit;
    }
}

return [
    "google" => ["id" => "", "secret" => ""],
    "microsoft" => ["id" => "", "secret" => ""],
    "x" => ["id" => "", "secret" => ""],
];
