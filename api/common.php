<?php
/**
 * Shared config, PoWVerify proof of work, and account-creation log for /join.
 * The encrypted creator active key stays in a gitignored file under config/.
 * CS77_KEY below decrypts that key. config/encrypt-active-key.html uses the same string.
 */

declare(strict_types=1);

if (PHP_SAPI !== "cli") {
    $cs77ApiSelf = realpath(__FILE__);
    $cs77ApiScript = realpath((string)($_SERVER["SCRIPT_FILENAME"] ?? ""));
    if ($cs77ApiSelf !== false && $cs77ApiSelf === $cs77ApiScript) {
        http_response_code(403);
        exit;
    }
}

const CS77_KEY = 'Y209WCP7NbeqkqvXVPoMEgiUcNYBkDQ6ycZukaGqjKw';
const CS77_PoWVerify_TTL = 600;
const CS77_PoWVerify_KEYS = [
    "agent",
    "automation",
    "crypto",
    "frame",
    "headless",
    "language",
    "outer",
    "screen",
    "trusted",
    "visible",
    "webdriver",
];

function cs77_api_json(array $body, int $status = 200): void
{
    http_response_code($status);
    header("Content-Type: application/json; charset=utf-8");
    header("Cache-Control: no-store");
    header("X-Content-Type-Options: nosniff");
    echo json_encode($body, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    exit;
}

function cs77_api_int($value, int $fallback, int $min, int $max): int
{
    if (!is_int($value) && !(is_string($value) && preg_match("/^\\d+$/", $value))) {
        return $fallback;
    }
    $number = (int)$value;
    if ($number < $min || $number > $max) {
        return $fallback;
    }
    return $number;
}

function cs77_api_name_ok(string $name): bool
{
    if (strlen($name) < 3 || strlen($name) > 16) {
        return false;
    }
    foreach (explode(".", $name) as $part) {
        if (!preg_match("/^[a-z][a-z0-9-]{1,14}[a-z0-9]$/", $part)) {
            return false;
        }
    }
    return true;
}

function cs77_api_require_creator(string $file): mixed
{
    $source = file_get_contents($file);
    if (!is_string($source)) {
        return null;
    }
    if (!preg_match("/const\\s+CS77_KEY\\s*=/", $source)) {
        return require $file;
    }
    // Older copies defined CS77_KEY beside the ciphertext. This file owns that constant.
    $source = preg_replace(
        "/const\\s+CS77_KEY\\s*=\\s*(?:\"(?:\\\\.|[^\"\\\\])*\"|'(?:\\\\.|[^'\\\\])*')\\s*;/",
        "",
        $source,
        1
    );
    if (!is_string($source)) {
        return null;
    }
    $tmp = tempnam(sys_get_temp_dir(), "cs77");
    if (!is_string($tmp)) {
        return null;
    }
    $php = $tmp . ".php";
    if (!@rename($tmp, $php)) {
        @unlink($tmp);
        return null;
    }
    if (file_put_contents($php, $source) === false) {
        @unlink($php);
        return null;
    }
    try {
        return require $php;
    } finally {
        @unlink($php);
    }
}

function cs77_api_creator(): ?array
{
    static $loaded = false;
    static $config = null;
    if ($loaded) {
        return $config;
    }
    $loaded = true;
    $file = __DIR__ . "/config/creator.php";
    if (!is_file($file)) {
        return null;
    }
    $data = cs77_api_require_creator($file);
    if (!is_array($data) || !defined("CS77_KEY") || !is_string(CS77_KEY) || trim(CS77_KEY) === "") {
        return null;
    }
    $creator = strtolower(trim((string)($data["creator"] ?? "")));
    $active = trim((string)($data["active_key"] ?? ""));
    if (!cs77_api_name_ok($creator) || $active === "") {
        return null;
    }
    $powVerify = cs77_api_powVerify_config($data);
    $config = [
        "creator" => $creator,
        "active_key" => $active,
        "daily_limit" => cs77_api_int($data["daily_limit"] ?? 10, 10, 0, 100000),
        "log_max_bytes" => cs77_api_int($data["log_max_bytes"] ?? 262144, 262144, 4096, 50000000),
        "powVerify_cost" => $powVerify["cost"],
        "powVerify_counter_min" => $powVerify["counter_min"],
        "powVerify_counter_max" => $powVerify["counter_max"],
    ];
    return $config;
}

function cs77_api_body(): array
{
    $length = (int)($_SERVER["CONTENT_LENGTH"] ?? 0);
    if ($length > 16384) {
        cs77_api_json(["ok" => false, "error" => "Could not create the account."], 413);
    }
    $type = strtolower((string)($_SERVER["CONTENT_TYPE"] ?? ""));
    if (!str_starts_with($type, "application/json")) {
        cs77_api_json(["ok" => false, "error" => "Could not create the account."], 415);
    }
    $raw = file_get_contents("php://input");
    if (!is_string($raw) || strlen($raw) > 16384) {
        cs77_api_json(["ok" => false, "error" => "Could not create the account."], 400);
    }
    $data = json_decode($raw, true);
    if (!is_array($data)) {
        cs77_api_json(["ok" => false, "error" => "Could not create the account."], 400);
    }
    return $data;
}

function cs77_api_log_path(): string
{
    return __DIR__ . "/logs/account-creation.log";
}

function cs77_api_with_lock(bool $exclusive, callable $fn)
{
    $dir = __DIR__ . "/logs";
    if (!is_dir($dir) && !mkdir($dir, 0750, true) && !is_dir($dir)) {
        throw new RuntimeException("log");
    }
    $handle = fopen($dir . "/account-creation.lock", "c");
    if ($handle === false) {
        throw new RuntimeException("log");
    }
    try {
        if (!flock($handle, $exclusive ? LOCK_EX : LOCK_SH)) {
            throw new RuntimeException("log");
        }
        return $fn();
    } finally {
        flock($handle, LOCK_UN);
        fclose($handle);
    }
}

function cs77_api_parse_line(string $line): ?array
{
    $line = rtrim($line, "\r\n");
    if ($line === "") {
        return null;
    }
    $parts = explode(" ", $line);
    $count = count($parts);
    if ($count !== 4 && $count !== 7 && $count !== 8) {
        return null;
    }
    if (!preg_match("/^\\d{4}-\\d{2}-\\d{2}$/", $parts[0]) || !preg_match("/^\\d{2}:\\d{2}:\\d{2}$/", $parts[1]) || $parts[2] !== "UTC") {
        return null;
    }
    $username = $count === 8 ? $parts[4] : $parts[3];
    if (!cs77_api_name_ok($username)) {
        return null;
    }
    return [
        "date" => $parts[0],
        "username" => $username,
    ];
}

function cs77_api_read_log(): array
{
    $path = cs77_api_log_path();
    if (!is_file($path)) {
        return [];
    }
    $lines = file($path, FILE_IGNORE_NEW_LINES);
    if (!is_array($lines)) {
        return [];
    }
    $rows = [];
    foreach ($lines as $line) {
        $row = cs77_api_parse_line((string)$line);
        if ($row !== null) {
            $rows[] = $row;
        }
    }
    return $rows;
}

function cs77_api_rotate(int $maxBytes): void
{
    $path = cs77_api_log_path();
    if (!is_file($path) || filesize($path) <= $maxBytes) {
        return;
    }
    $rows = cs77_api_read_log();
    if (!$rows) {
        return;
    }
    $newest = $rows[count($rows) - 1]["date"];
    if ($newest === gmdate("Y-m-d")) {
        return;
    }
    $archive = __DIR__ . "/logs/archive";
    if (!is_dir($archive) && !mkdir($archive, 0750, true) && !is_dir($archive)) {
        error_log("[cs77 join] could not open the log archive");
        return;
    }
    $dest = $archive . "/account-creation-" . $newest . ".log";
    $suffix = 2;
    while (is_file($dest)) {
        $dest = $archive . "/account-creation-" . $newest . "-" . $suffix . ".log";
        $suffix++;
        if ($suffix > 50) {
            error_log("[cs77 join] log archive name is full");
            return;
        }
    }
    if (!rename($path, $dest)) {
        error_log("[cs77 join] could not archive the account log");
    }
}

function cs77_api_counts(array $rows): array
{
    $today = gmdate("Y-m-d");
    $daily = 0;
    foreach ($rows as $row) {
        if ($row["date"] === $today) {
            $daily++;
        }
    }
    return ["daily" => $daily];
}

function cs77_api_append_log(string $username): void
{
    if (!cs77_api_name_ok($username)) {
        throw new RuntimeException("log");
    }
    $line = gmdate("Y-m-d H:i:s") . " UTC " . $username . "\n";
    $written = file_put_contents(cs77_api_log_path(), $line, FILE_APPEND);
    if ($written === false) {
        throw new RuntimeException("log");
    }
}

function cs77_api_powVerify_config(array $data): array
{
    $secondsMin = cs77_api_int($data["powVerify_seconds_min"] ?? 10, 10, 1, 120);
    $secondsMax = cs77_api_int($data["powVerify_seconds_max"] ?? 30, 30, 1, 180);
    if ($secondsMax < $secondsMin) {
        $secondsMin = 10;
        $secondsMax = 30;
    }
    $guessMs = cs77_api_int($data["powVerify_guess_ms"] ?? 13, 13, 5, 5000);
    $counterMin = (int)ceil(($secondsMin * 1000) / $guessMs);
    $counterMax = (int)ceil(($secondsMax * 1000) / $guessMs);
    if ($counterMin < 1) {
        $counterMin = 1;
    }
    if ($counterMax < $counterMin) {
        $counterMax = $counterMin;
    }
    if ($counterMax > 200000) {
        $counterMax = 200000;
    }
    if ($counterMin > $counterMax) {
        $counterMin = $counterMax;
    }
    return [
        "cost" => cs77_api_int($data["powVerify_cost"] ?? 100000, 100000, 10000, 2000000),
        "counter_min" => $counterMin,
        "counter_max" => $counterMax,
    ];
}

function cs77_api_powVerify_mac(string $label): string
{
    if (!defined("CS77_KEY") || !is_string(CS77_KEY) || CS77_KEY === "") {
        throw new RuntimeException("key");
    }
    return hash_hmac("sha256", $label, CS77_KEY, true);
}

function cs77_api_powVerify_json(array $parameters): string
{
    $json = json_encode($parameters, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    if (!is_string($json)) {
        throw new RuntimeException("powVerify");
    }
    return $json;
}

function cs77_api_powVerify_hex(string $value, int $bytes): bool
{
    return (bool)preg_match("/^[0-9a-f]{" . ($bytes * 2) . "}$/", $value);
}

function cs77_api_powVerify_canon(array $browser): string
{
    $parts = [];
    foreach (CS77_PoWVerify_KEYS as $key) {
        if (!array_key_exists($key, $browser) || !is_bool($browser[$key])) {
            return "";
        }
        $parts[] = $key . "=" . ($browser[$key] ? "1" : "0");
    }
    return implode("&", $parts);
}

function cs77_api_powVerify_browser_ok(array $browser): bool
{
    $need = ["agent", "crypto", "frame", "language", "outer", "screen", "trusted", "visible"];
    $ban = ["automation", "headless", "webdriver"];
    foreach ($need as $key) {
        if (($browser[$key] ?? null) !== true) {
            return false;
        }
    }
    foreach ($ban as $key) {
        if (($browser[$key] ?? null) !== false) {
            return false;
        }
    }
    return true;
}

function cs77_api_powVerify_passing_stamp(): string
{
    $browser = [
        "agent" => true,
        "automation" => false,
        "crypto" => true,
        "frame" => true,
        "headless" => false,
        "language" => true,
        "outer" => true,
        "screen" => true,
        "trusted" => true,
        "visible" => true,
        "webdriver" => false,
    ];
    return hash("sha256", cs77_api_powVerify_canon($browser));
}

function cs77_api_powVerify_create(int $cost, int $counter, int $limit, int $expiresAt, string $stamp): array
{
    if (
        $cost < 10000 || $cost > 2000000 ||
        $counter < 0 || $counter > $limit || $limit < 1 || $limit > 200000 ||
        $expiresAt < 1 || !cs77_api_powVerify_hex($stamp, 32)
    ) {
        throw new RuntimeException("powVerify");
    }
    $stampBytes = hex2bin($stamp);
    $nonce = random_bytes(16);
    $salt = random_bytes(16);
    if (!is_string($stampBytes) || strlen($stampBytes) !== 32) {
        throw new RuntimeException("powVerify");
    }
    $derived = hash_pbkdf2("sha256", $nonce . pack("N", $counter) . $stampBytes, $salt, $cost, 32, true);
    if (!is_string($derived) || strlen($derived) !== 32) {
        throw new RuntimeException("powVerify");
    }
    $parameters = [
        "algorithm" => "PoWVerify/1",
        "cost" => $cost,
        "expires" => $expiresAt,
        "limit" => $limit,
        "mac" => hash_hmac("sha256", $derived, cs77_api_powVerify_mac("powVerify-key")),
        "nonce" => bin2hex($nonce),
        "prefix" => bin2hex(substr($derived, 0, 16)),
        "salt" => bin2hex($salt),
        "stamp" => $stamp,
    ];
    ksort($parameters, SORT_STRING);
    $signature = hash_hmac("sha256", cs77_api_powVerify_json($parameters), cs77_api_powVerify_mac("powVerify-challenge"));
    return [
        "parameters" => $parameters,
        "signature" => $signature,
    ];
}

function cs77_api_powVerify_issue(int $cost, int $counterMin, int $counterMax, string $stamp): array
{
    if (!cs77_api_powVerify_hex($stamp, 32) || !hash_equals(cs77_api_powVerify_passing_stamp(), $stamp)) {
        throw new RuntimeException("powVerify");
    }
    return cs77_api_powVerify_create($cost, random_int($counterMin, $counterMax), $counterMax, time() + CS77_PoWVerify_TTL, $stamp);
}

function cs77_api_powVerify_open(string $payload, int $cost): array
{
    $fail = ["error" => "invalid", "signature" => "", "expires" => 0];
    if (strlen($payload) < 20 || strlen($payload) > 8192) {
        return $fail;
    }
    $raw = base64_decode($payload, true);
    if (!is_string($raw) || strlen($raw) > 8192) {
        return $fail;
    }
    $data = json_decode($raw, true);
    if (!is_array($data)) {
        return $fail;
    }
    $challenge = $data["challenge"] ?? null;
    $solution = $data["solution"] ?? null;
    $browser = $data["browser"] ?? null;
    if (!is_array($challenge) || !is_array($solution) || !is_array($browser)) {
        return $fail;
    }
    $parameters = $challenge["parameters"] ?? null;
    $signature = $challenge["signature"] ?? null;
    if (!is_array($parameters) || !is_string($signature) || !cs77_api_powVerify_hex($signature, 32)) {
        return $fail;
    }
    $algorithm = $parameters["algorithm"] ?? null;
    $paramCost = $parameters["cost"] ?? null;
    $expiresAt = $parameters["expires"] ?? null;
    $limit = $parameters["limit"] ?? null;
    $mac = $parameters["mac"] ?? null;
    $nonce = $parameters["nonce"] ?? null;
    $prefix = $parameters["prefix"] ?? null;
    $salt = $parameters["salt"] ?? null;
    $stamp = $parameters["stamp"] ?? null;
    $counter = $solution["counter"] ?? null;
    $derivedKey = $solution["derivedKey"] ?? null;
    if (
        $algorithm !== "PoWVerify/1" ||
        !is_int($paramCost) || $paramCost !== $cost ||
        !is_int($expiresAt) ||
        !is_int($limit) || $limit < 1 || $limit > 200000 ||
        !is_string($mac) || !cs77_api_powVerify_hex($mac, 32) ||
        !is_string($nonce) || !cs77_api_powVerify_hex($nonce, 16) ||
        !is_string($prefix) || !cs77_api_powVerify_hex($prefix, 16) ||
        !is_string($salt) || !cs77_api_powVerify_hex($salt, 16) ||
        !is_string($stamp) || !cs77_api_powVerify_hex($stamp, 32) ||
        !is_int($counter) || $counter < 0 || $counter > $limit ||
        !is_string($derivedKey) || !cs77_api_powVerify_hex($derivedKey, 32)
    ) {
        return $fail;
    }
    if ($expiresAt < time()) {
        return ["error" => "expired", "signature" => "", "expires" => 0];
    }
    if ($expiresAt > time() + 3600) {
        return $fail;
    }
    $signed = [
        "algorithm" => "PoWVerify/1",
        "cost" => $paramCost,
        "expires" => $expiresAt,
        "limit" => $limit,
        "mac" => $mac,
        "nonce" => $nonce,
        "prefix" => $prefix,
        "salt" => $salt,
        "stamp" => $stamp,
    ];
    ksort($signed, SORT_STRING);
    $expected = hash_hmac("sha256", cs77_api_powVerify_json($signed), cs77_api_powVerify_mac("powVerify-challenge"));
    if (!hash_equals($expected, $signature)) {
        return $fail;
    }
    $canon = cs77_api_powVerify_canon($browser);
    if ($canon === "" || !hash_equals($stamp, hash("sha256", $canon)) || !cs77_api_powVerify_browser_ok($browser)) {
        return $fail;
    }
    $key = hex2bin($derivedKey);
    $nonceBytes = hex2bin($nonce);
    $saltBytes = hex2bin($salt);
    $stampBytes = hex2bin($stamp);
    if (
        !is_string($key) || strlen($key) !== 32 ||
        !is_string($nonceBytes) || strlen($nonceBytes) !== 16 ||
        !is_string($saltBytes) || strlen($saltBytes) !== 16 ||
        !is_string($stampBytes) || strlen($stampBytes) !== 32
    ) {
        return $fail;
    }
    $keyMac = hash_hmac("sha256", $key, cs77_api_powVerify_mac("powVerify-key"));
    if (!hash_equals($keyMac, $mac)) {
        return $fail;
    }
    $prefixBytes = hex2bin($prefix);
    if (!is_string($prefixBytes) || strlen($prefixBytes) !== 16 || !hash_equals($prefixBytes, substr($key, 0, 16))) {
        return $fail;
    }
    $derived = hash_pbkdf2("sha256", $nonceBytes . pack("N", $counter) . $stampBytes, $saltBytes, $paramCost, 32, true);
    if (!is_string($derived) || !hash_equals($derived, $key)) {
        return $fail;
    }
    return ["error" => "", "signature" => $signature, "expires" => $expiresAt];
}

function cs77_api_powVerify_path(): string
{
    return __DIR__ . "/logs/powVerify-used.log";
}

function cs77_api_powVerify_rows(): array
{
    $path = cs77_api_powVerify_path();
    if (!is_file($path)) {
        return [];
    }
    $lines = file($path, FILE_IGNORE_NEW_LINES);
    if (!is_array($lines)) {
        return [];
    }
    $now = time();
    $rows = [];
    foreach ($lines as $line) {
        $parts = explode(" ", (string)$line);
        if (count($parts) !== 2 || !preg_match("/^\\d+$/", $parts[0]) || !cs77_api_powVerify_hex($parts[1], 32)) {
            continue;
        }
        $expires = (int)$parts[0];
        if ($expires < $now) {
            continue;
        }
        $rows[$parts[1]] = $expires;
    }
    return $rows;
}

function cs77_api_powVerify_seen(string $signature): bool
{
    $rows = cs77_api_powVerify_rows();
    return isset($rows[$signature]);
}

function cs77_api_powVerify_remember(string $signature, int $expires): void
{
    if (!cs77_api_powVerify_hex($signature, 32) || $expires < time()) {
        throw new RuntimeException("powVerify");
    }
    $rows = cs77_api_powVerify_rows();
    $rows[$signature] = $expires;
    $lines = [];
    foreach ($rows as $known => $knownExpires) {
        $lines[] = $knownExpires . " " . $known;
    }
    $written = file_put_contents(cs77_api_powVerify_path(), implode("\n", $lines) . "\n");
    if ($written === false) {
        throw new RuntimeException("powVerify");
    }
}

function cs77_api_decrypt_active(string $stored): string
{
    if (!defined("CS77_KEY") || !is_string(CS77_KEY) || CS77_KEY === "") {
        throw new RuntimeException("key");
    }
    $raw = base64_decode($stored, true);
    if (!is_string($raw) || strlen($raw) < 30 || ord($raw[0]) !== 1) {
        throw new RuntimeException("key");
    }
    $iv = substr($raw, 1, 12);
    $rest = substr($raw, 13);
    $tag = substr($rest, -16);
    $cipher = substr($rest, 0, -16);
    if ($cipher === "" || strlen($tag) !== 16) {
        throw new RuntimeException("key");
    }
    $key = hash("sha256", CS77_KEY, true);
    $plain = openssl_decrypt($cipher, "aes-256-gcm", $key, OPENSSL_RAW_DATA, $iv, $tag);
    $key = str_repeat("\0", 32);
    if (!is_string($plain) || $plain === "") {
        throw new RuntimeException("key");
    }
    return $plain;
}

function cs77_api_http(string $url, string $method, ?string $body, array $headers): array
{
    if (!preg_match("~^https://[a-z0-9.-]+(?:[/?#]|$)~i", $url)) {
        throw new RuntimeException("url");
    }
    if (!function_exists("curl_init")) {
        throw new RuntimeException("http");
    }
    $ch = curl_init($url);
    $options = [
        CURLOPT_CUSTOMREQUEST => $method,
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT => 12,
        CURLOPT_CONNECTTIMEOUT => 5,
        CURLOPT_HTTPHEADER => $headers,
        CURLOPT_USERAGENT => "CyberSpace77",
        CURLOPT_FOLLOWLOCATION => false,
    ];
    if (defined("CURLPROTO_HTTPS")) {
        $options[CURLOPT_PROTOCOLS] = CURLPROTO_HTTPS;
    }
    if ($body !== null) {
        $options[CURLOPT_POSTFIELDS] = $body;
    }
    curl_setopt_array($ch, $options);
    $raw = curl_exec($ch);
    $code = (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    curl_close($ch);
    if (!is_string($raw)) {
        throw new RuntimeException("http");
    }
    return ["status" => $code, "body" => $raw];
}
