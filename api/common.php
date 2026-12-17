<?php
/**
 * Shared config, session, and account-creation log for /join.
 * The creator key and OAuth secrets stay in gitignored files under config/.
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

const CS77_API_SESSION = "cs77_join";
const CS77_API_METHODS = ["x", "google", "microsoft"];

function cs77_api_json(array $body, int $status = 200): void
{
    http_response_code($status);
    header("Content-Type: application/json; charset=utf-8");
    header("Cache-Control: no-store");
    header("X-Content-Type-Options: nosniff");
    echo json_encode($body, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    exit;
}

function cs77_api_https(): bool
{
    $https = $_SERVER["HTTPS"] ?? "";
    if (is_string($https) && $https !== "" && strtolower($https) !== "off") {
        return true;
    }
    return (int)($_SERVER["SERVER_PORT"] ?? 0) === 443;
}

function cs77_api_origin(): string
{
    $host = strtolower((string)($_SERVER["HTTP_HOST"] ?? "localhost"));
    if (!preg_match("/^[a-z0-9.-]+(?::\\d+)?$/", $host)) {
        $host = "localhost";
    }
    return (cs77_api_https() ? "https://" : "http://") . $host;
}

function cs77_api_session(): void
{
    if (session_status() === PHP_SESSION_ACTIVE) {
        return;
    }
    ini_set("session.use_strict_mode", "1");
    ini_set("session.use_only_cookies", "1");
    ini_set("session.cookie_httponly", "1");
    ini_set("session.gc_maxlifetime", "1800");
    session_name(CS77_API_SESSION);
    session_set_cookie_params([
        "lifetime" => 0,
        "path" => "/",
        "secure" => cs77_api_https(),
        "httponly" => true,
        "samesite" => "Lax",
    ]);
    session_start();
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

function cs77_api_subject_ok(string $subject): bool
{
    return (bool)preg_match("/^[A-Za-z0-9._:|=-]{1,200}$/", $subject);
}

function cs77_api_email(string $raw): string
{
    $raw = trim($raw);
    if ($raw === "" || strlen($raw) > 200 || strpbrk($raw, " \t\r\n") !== false) {
        return "-";
    }
    if (filter_var($raw, FILTER_VALIDATE_EMAIL) === false) {
        return "-";
    }
    return $raw;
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
    $data = require $file;
    if (!is_array($data) || !defined("CS77_KEY") || !is_string(CS77_KEY) || trim(CS77_KEY) === "") {
        return null;
    }
    $creator = strtolower(trim((string)($data["creator"] ?? "")));
    $active = trim((string)($data["active_key"] ?? ""));
    if (!cs77_api_name_ok($creator) || $active === "") {
        return null;
    }
    $config = [
        "creator" => $creator,
        "active_key" => $active,
        "daily_limit" => cs77_api_int($data["daily_limit"] ?? 10, 10, 0, 100000),
        "identity_limit" => cs77_api_int($data["identity_limit"] ?? 3, 3, 0, 100000),
        "log_max_bytes" => cs77_api_int($data["log_max_bytes"] ?? 262144, 262144, 4096, 50000000),
    ];
    return $config;
}

function cs77_api_oauth_file(): ?array
{
    static $loaded = false;
    static $config = null;
    if ($loaded) {
        return $config;
    }
    $loaded = true;
    $file = __DIR__ . "/config/oauth.php";
    if (!is_file($file)) {
        return null;
    }
    $data = require $file;
    $config = is_array($data) ? $data : null;
    return $config;
}

function cs77_api_providers(): array
{
    $ready = ["x" => false, "google" => false, "microsoft" => false];
    $data = cs77_api_oauth_file();
    if (!is_array($data)) {
        return $ready;
    }
    foreach ($ready as $name => $unused) {
        $row = $data[$name] ?? null;
        if (!is_array($row)) {
            continue;
        }
        $id = trim((string)($row["id"] ?? ""));
        $secret = trim((string)($row["secret"] ?? ""));
        $ready[$name] = $id !== "" && $secret !== "";
    }
    return $ready;
}

function cs77_api_provider(string $name): ?array
{
    if (!in_array($name, CS77_API_METHODS, true)) {
        return null;
    }
    $data = cs77_api_oauth_file();
    $row = is_array($data) ? ($data[$name] ?? null) : null;
    if (!is_array($row)) {
        return null;
    }
    $id = trim((string)($row["id"] ?? ""));
    $secret = trim((string)($row["secret"] ?? ""));
    if ($id === "" || $secret === "" || preg_match("/[\\r\\n]/", $id . $secret)) {
        return null;
    }
    return ["id" => $id, "secret" => $secret];
}

function cs77_api_auth(): ?array
{
    cs77_api_session();
    $auth = $_SESSION["auth"] ?? null;
    if (!is_array($auth)) {
        return null;
    }
    $at = (int)($auth["at"] ?? 0);
    if ($at < time() - 1800) {
        unset($_SESSION["auth"]);
        return null;
    }
    $method = (string)($auth["method"] ?? "");
    $subject = (string)($auth["subject"] ?? "");
    if (!in_array($method, CS77_API_METHODS, true) || !cs77_api_subject_ok($subject)) {
        unset($_SESSION["auth"]);
        return null;
    }
    $email = cs77_api_email((string)($auth["email"] ?? ""));
    return [
        "method" => $method,
        "subject" => $subject,
        "email" => $email,
        "at" => $at,
    ];
}

function cs77_api_login(string $method, string $subject, string $email): void
{
    cs77_api_session();
    session_regenerate_id(true);
    $_SESSION["auth"] = [
        "method" => $method,
        "subject" => $subject,
        "email" => $email,
        "at" => time(),
    ];
    unset($_SESSION["oauth"]);
}

function cs77_api_body(): array
{
    $length = (int)($_SERVER["CONTENT_LENGTH"] ?? 0);
    if ($length > 8192) {
        cs77_api_json(["ok" => false, "error" => "Could not create the account."], 413);
    }
    $type = strtolower((string)($_SERVER["CONTENT_TYPE"] ?? ""));
    if (!str_starts_with($type, "application/json")) {
        cs77_api_json(["ok" => false, "error" => "Could not create the account."], 415);
    }
    $raw = file_get_contents("php://input");
    if (!is_string($raw) || strlen($raw) > 8192) {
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
    if ($count !== 7 && $count !== 8) {
        return null;
    }
    if (!preg_match("/^\\d{4}-\\d{2}-\\d{2}$/", $parts[0]) || $parts[2] !== "UTC") {
        return null;
    }
    $offset = $count === 8 ? 1 : 0;
    $method = $parts[4 + $offset];
    $subject = $parts[6 + $offset];
    if (!in_array($method, CS77_API_METHODS, true) || !cs77_api_subject_ok($subject)) {
        return null;
    }
    return [
        "date" => $parts[0],
        "username" => $parts[3 + $offset],
        "method" => $method,
        "email" => $parts[5 + $offset],
        "subject" => $subject,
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

function cs77_api_counts(array $rows, ?array $auth): array
{
    $today = gmdate("Y-m-d");
    $daily = 0;
    $identity = 0;
    foreach ($rows as $row) {
        if ($row["date"] === $today) {
            $daily++;
        }
        if ($auth && $row["method"] === $auth["method"] && $row["subject"] === $auth["subject"]) {
            $identity++;
        }
    }
    return ["daily" => $daily, "identity" => $identity];
}

function cs77_api_append_log(array $auth, string $username): void
{
    $email = $auth["email"];
    $subject = $auth["subject"];
    if (!cs77_api_name_ok($username) || !cs77_api_subject_ok($subject)) {
        throw new RuntimeException("log");
    }
    if ($email !== "-" && cs77_api_email($email) !== $email) {
        $email = "-";
    }
    $line = gmdate("Y-m-d H:i:s") . " UTC " . $username . " " . $auth["method"] . " " . $email . " " . $subject . "\n";
    $written = file_put_contents(cs77_api_log_path(), $line, FILE_APPEND);
    if ($written === false) {
        throw new RuntimeException("log");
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
