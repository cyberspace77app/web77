<?php
/**
 * Copy to account.php. That file is gitignored.
 * Modes: api/config 0750, keys 0600; api/logs 0750, log files 0640.
 * PHP sets those log modes when it creates the files.
 * PHP must own these. If PHP shares the group: keys 0640, logs 0770/0660.
 * active_key is the base64 value from api/config/encrypt-active-key.html.
 *
 * PoWVerify is the /join proof of work. The browser runs a short environment
 * check, then searches for a hidden counter with PBKDF2/SHA-256.
 * seconds_min and seconds_max are the solve time on a typical desktop.
 * cost is the iteration count inside each guess. guess_ms is how long one
 * guess takes at that cost. About 13 ms matches cost 100000 on a current desktop.
 * Raise the seconds to slow account creation. If solves finish much faster
 * or slower, adjust guess_ms. Phones take longer than this desktop guess.
 * The PoWVerify HMAC key is the generated file api/config/pow.key.
 * The creator active key is encrypted with api/config/cs77.key.
 * Status, challenge, and create are rate-limited in api/common.php.
 * A solved proof is single-use, including after a failed create.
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
    "creator" => "cyberspace77",
    "active_key" => "",
    "daily_limit" => 10,
    "log_max_bytes" => 262144,
    "powVerify_seconds_min" => 10,
    "powVerify_seconds_max" => 30,
    "powVerify_cost" => 100000,
    "powVerify_guess_ms" => 13,
];
