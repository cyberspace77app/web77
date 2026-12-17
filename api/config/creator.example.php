<?php
/**
 * Copy to creator.php. That file is gitignored.
 * active_key is the base64 value from assets/intern/hive-active-key.html.
 * CS77_KEY is the same static string typed into that page. Leave both empty here.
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

const CS77_KEY = "";

return [
    "creator" => "cyberspace77",
    "active_key" => "",
    "daily_limit" => 10,
    "identity_limit" => 3,
    "log_max_bytes" => 262144,
];
