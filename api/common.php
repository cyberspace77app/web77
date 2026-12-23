<?php
/**
 * Shared config, PoWVerify proof of work, and account-creation log for /join.
 * The encrypted creator active key stays in a gitignored file under config/.
 * api/config/cs77.key decrypts that key. Paste it into config/encrypt-active-key.html.
 * That file is generated when missing. PoWVerify signatures use api/config/pow.key.
 * That file is generated on the server and is a different key. The signed
 * challenge includes the username.
 *
 * One lock covers the account log, the in-flight reservation file, and the
 * used-signature file. Those rewrites land by rename. The chain broadcast
 * stays outside the lock.
 *
 * Status, challenge, and create requests are rate-limited per address and
 * across the server. A short cache keeps those reads off Hive and off the
 * account lock. A solved proof is stored as used before the chain call, and
 * a failed create does not make that proof reusable.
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

const CS77_PoWVerify_TTL = 600;
const CS77_RESERVE_SECONDS = 600;
const CS77_GATE_CACHE_SECONDS = 15;
const CS77_RATE_WINDOW = 60;
const CS77_RATE_STATUS_IP = 20;
const CS77_RATE_CHALLENGE_IP = 4;
const CS77_RATE_CREATE_IP = 8;
const CS77_RATE_STATUS_ALL = 120;
const CS77_RATE_CHALLENGE_ALL = 20;
const CS77_RATE_CREATE_ALL = 20;
const CS77_RATE_MAX_IPS = 4096;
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

function cs77_api_public_error(string $message, string $fallback = "Could not create the account."): string
{
    static $allowed = [
        "The username is already taken." => true,
        "Daily limit for free account creation reached." => true,
        "The username is not correct." => true,
        "Account creation is paused." => true,
        "Could not create the account." => true,
        "Verification did not pass. Verify again." => true,
        "Verification expired. Verify again." => true,
        "Too many requests. Try again later." => true,
        "This browser could not run the check." => true,
        "Verification did not start. Try again." => true,
    ];
    return isset($allowed[$message]) ? $message : $fallback;
}

function cs77_api_int($value, int $fallback, int $min, int $max): int
{
    if (!is_int($value) && !(is_string($value) && preg_match("/^\\d+$/D", $value))) {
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
        if (!preg_match("/^[a-z][a-z0-9-]{1,14}[a-z0-9]$/D", $part)) {
            return false;
        }
    }
    return true;
}

function cs77_api_join_name_ok(string $name): bool
{
    return cs77_api_name_ok($name) && !str_contains($name, ".");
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
    // Older copies defined CS77_KEY beside the ciphertext. api/config/cs77.key owns that secret.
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
    @chmod($php, 0600);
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
    $file = __DIR__ . "/config/account.php";
    if (!is_file($file)) {
        return null;
    }
    $data = cs77_api_require_creator($file);
    if (!is_array($data)) {
        return null;
    }
    try {
        if (cs77_api_static_key() === "") {
            return null;
        }
    } catch (Throwable $err) {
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

function cs77_api_body(string $invalid = "Could not create the account."): array
{
    $length = (int)($_SERVER["CONTENT_LENGTH"] ?? 0);
    if ($length > 16384) {
        cs77_api_json(["ok" => false, "error" => $invalid], 413);
    }
    $type = strtolower(trim((string)($_SERVER["CONTENT_TYPE"] ?? "")));
    $media = trim(explode(";", $type, 2)[0]);
    if ($media !== "application/json") {
        cs77_api_json(["ok" => false, "error" => $invalid], 415);
    }
    $raw = file_get_contents("php://input");
    if (!is_string($raw) || strlen($raw) > 16384) {
        cs77_api_json(["ok" => false, "error" => $invalid], 400);
    }
    $data = json_decode($raw, true, 16);
    if (!is_array($data)) {
        cs77_api_json(["ok" => false, "error" => $invalid], 400);
    }
    return $data;
}

function cs77_api_text(array $body, string $key): string
{
    if (!array_key_exists($key, $body) || !is_string($body[$key])) {
        return "";
    }
    return $body[$key];
}

function cs77_api_log_dir(): string
{
    return __DIR__ . "/logs";
}

function cs77_api_prepare_log_dir(): bool
{
    $dir = cs77_api_log_dir();
    if (is_dir($dir)) {
        return true;
    }
    if (!mkdir($dir, 0750, true) && !is_dir($dir)) {
        return false;
    }
    @chmod($dir, 0750);
    return is_dir($dir);
}

function cs77_api_limit_log_file(string $path): void
{
    clearstatcache(true, $path);
    if (!is_file($path)) {
        return;
    }
    $perms = fileperms($path);
    if ($perms === false) {
        @chmod($path, 0640);
        return;
    }
    $mode = $perms & 0777;
    $next = $mode & 0660;
    if (($next & 0600) !== 0600) {
        $next = 0640;
    }
    if ($next !== $mode) {
        @chmod($path, $next);
    }
}

function cs77_api_log_path(): string
{
    return cs77_api_log_dir() . "/account-creation.log";
}

function cs77_api_client_ip(): string
{
    $ip = trim((string)($_SERVER["REMOTE_ADDR"] ?? ""));
    if ($ip !== "" && filter_var($ip, FILTER_VALIDATE_IP)) {
        return $ip;
    }
    return "unknown";
}

function cs77_api_rate_limits(string $kind): array
{
    if ($kind === "status") {
        return [CS77_RATE_STATUS_IP, CS77_RATE_STATUS_ALL, 0];
    }
    if ($kind === "challenge") {
        return [CS77_RATE_CHALLENGE_IP, CS77_RATE_CHALLENGE_ALL, 1];
    }
    return [CS77_RATE_CREATE_IP, CS77_RATE_CREATE_ALL, 2];
}

function cs77_api_rate_path(): string
{
    return cs77_api_log_dir() . "/join-rate.log";
}

function cs77_api_rate_read(int $window): array
{
    $state = [
        "window" => $window,
        "all" => [0, 0, 0],
        "ips" => [],
    ];
    $lines = cs77_api_read_lines(cs77_api_rate_path());
    if (!$lines) {
        return $state;
    }
    $head = explode(" ", (string)$lines[0]);
    if (count($head) !== 2 || $head[0] !== "window" || !preg_match("/^\\d+$/D", $head[1]) || (int)$head[1] !== $window) {
        return $state;
    }
    foreach ($lines as $index => $line) {
        if ($index === 0) {
            continue;
        }
        $parts = explode(" ", (string)$line);
        if (count($parts) === 4 && $parts[0] === "all" && preg_match("/^\\d+$/D", $parts[1]) && preg_match("/^\\d+$/D", $parts[2]) && preg_match("/^\\d+$/D", $parts[3])) {
            $state["all"] = [(int)$parts[1], (int)$parts[2], (int)$parts[3]];
            continue;
        }
        if (
            count($parts) === 5 &&
            $parts[0] === "ip" &&
            cs77_api_powVerify_hex($parts[1], 32) &&
            preg_match("/^\\d+$/D", $parts[2]) &&
            preg_match("/^\\d+$/D", $parts[3]) &&
            preg_match("/^\\d+$/D", $parts[4])
        ) {
            $state["ips"][$parts[1]] = [(int)$parts[2], (int)$parts[3], (int)$parts[4]];
        }
    }
    return $state;
}

function cs77_api_rate_write(array $state): void
{
    $lines = [
        "window " . $state["window"],
        "all " . $state["all"][0] . " " . $state["all"][1] . " " . $state["all"][2],
    ];
    foreach ($state["ips"] as $hash => $counts) {
        $lines[] = "ip " . $hash . " " . $counts[0] . " " . $counts[1] . " " . $counts[2];
    }
    cs77_api_write_atomic(cs77_api_rate_path(), implode("\n", $lines) . "\n");
}

function cs77_api_rate_allow(string $kind): bool
{
    [$ipLimit, $allLimit, $slot] = cs77_api_rate_limits($kind);
    $dir = cs77_api_log_dir();
    if (!cs77_api_prepare_log_dir()) {
        throw new RuntimeException("rate");
    }
    $lock = $dir . "/join-rate.lock";
    $handle = fopen($lock, "c");
    if ($handle === false) {
        throw new RuntimeException("rate");
    }
    cs77_api_limit_log_file($lock);
    $locked = false;
    try {
        $deadline = microtime(true) + 1;
        do {
            $locked = flock($handle, LOCK_EX | LOCK_NB);
            if ($locked) {
                break;
            }
            usleep(20000);
        } while (microtime(true) < $deadline);
        if (!$locked) {
            return false;
        }
        $window = intdiv(time(), CS77_RATE_WINDOW);
        $state = cs77_api_rate_read($window);
        $hash = hash("sha256", cs77_api_client_ip());
        $ipCounts = $state["ips"][$hash] ?? [0, 0, 0];
        if ($state["all"][$slot] >= $allLimit || $ipCounts[$slot] >= $ipLimit) {
            return false;
        }
        if (!isset($state["ips"][$hash]) && count($state["ips"]) >= CS77_RATE_MAX_IPS) {
            return false;
        }
        $state["all"][$slot]++;
        $ipCounts[$slot]++;
        $state["ips"][$hash] = $ipCounts;
        cs77_api_rate_write($state);
        return true;
    } finally {
        if ($locked) {
            flock($handle, LOCK_UN);
        }
        fclose($handle);
    }
}

function cs77_api_rate_hit(string $kind): void
{
    try {
        $allowed = cs77_api_rate_allow($kind);
    } catch (Throwable $err) {
        error_log("[cs77 join] could not update the request limit");
        $allowed = false;
    }
    if (!$allowed) {
        cs77_api_json(["ok" => false, "error" => "Too many requests. Try again later."], 429);
    }
}

function cs77_api_gate_cache_path(): string
{
    return cs77_api_log_dir() . "/join-gate.cache";
}

function cs77_api_gate_cache_read(string $creator): ?array
{
    $path = cs77_api_gate_cache_path();
    clearstatcache(true, $path);
    if (!is_file($path)) {
        return null;
    }
    $raw = file_get_contents($path);
    $data = is_string($raw) ? json_decode($raw, true) : null;
    if (!is_array($data)) {
        return null;
    }
    $at = (int)($data["at"] ?? 0);
    $daily = $data["daily"] ?? null;
    $ready = $data["ready"] ?? null;
    if (
        ($data["creator"] ?? "") !== $creator ||
        $at < time() - CS77_GATE_CACHE_SECONDS ||
        $at > time() + 5 ||
        (!is_int($daily) && !(is_string($daily) && preg_match("/^\\d+$/D", $daily))) ||
        !is_bool($ready)
    ) {
        return null;
    }
    return [
        "daily" => (int)$daily,
        "ready" => $ready,
    ];
}

function cs77_api_gate_cache_write(string $creator, int $daily, bool $ready): void
{
    $payload = json_encode([
        "at" => time(),
        "creator" => $creator,
        "daily" => $daily,
        "ready" => $ready,
    ], JSON_UNESCAPED_SLASHES);
    if (!is_string($payload)) {
        return;
    }
    try {
        if (!cs77_api_prepare_log_dir()) {
            return;
        }
        cs77_api_write_atomic(cs77_api_gate_cache_path(), $payload . "\n");
    } catch (Throwable $err) {
    }
}

function cs77_api_gate_cache_clear(): void
{
    $path = cs77_api_gate_cache_path();
    clearstatcache(true, $path);
    if (is_file($path)) {
        @unlink($path);
    }
}

function cs77_api_with_lock(callable $fn)
{
    $dir = cs77_api_log_dir();
    if (!cs77_api_prepare_log_dir()) {
        throw new RuntimeException("log");
    }
    $lock = $dir . "/account-creation.lock";
    $handle = fopen($lock, "c");
    if ($handle === false) {
        throw new RuntimeException("log");
    }
    cs77_api_limit_log_file($lock);
    $locked = false;
    try {
        $deadline = microtime(true) + 8;
        do {
            $locked = flock($handle, LOCK_EX | LOCK_NB);
            if ($locked) {
                break;
            }
            usleep(20000);
        } while (microtime(true) < $deadline);
        if (!$locked) {
            throw new RuntimeException("log");
        }
        cs77_api_logs_prepare();
        return $fn();
    } finally {
        if ($locked) {
            flock($handle, LOCK_UN);
        }
        fclose($handle);
    }
}

function cs77_api_logs_prepare(): void
{
    $dir = cs77_api_log_dir();
    foreach ([
        "/account-creation.log",
        "/account-creation.pending",
        "/account-creation.lock",
        "/powVerify-used.log",
        "/join-rate.log",
        "/join-rate.lock",
        "/join-gate.cache",
    ] as $name) {
        cs77_api_limit_log_file($dir . $name);
    }
    $archives = glob($dir . "/archive/account-creation-*.log");
    if (is_array($archives)) {
        foreach ($archives as $archive) {
            cs77_api_limit_log_file($archive);
        }
    }
    foreach (["/account-creation.pending", "/powVerify-used.log"] as $name) {
        $path = $dir . $name;
        $bak = $path . ".bak";
        clearstatcache(true, $path);
        clearstatcache(true, $bak);
        if (!is_file($path) && is_file($bak)) {
            @rename($bak, $path);
        } elseif (is_file($bak)) {
            @unlink($bak);
        }
        $temps = glob($path . ".*.tmp");
        if (!is_array($temps)) {
            continue;
        }
        foreach ($temps as $tmp) {
            if (is_file($tmp)) {
                @unlink($tmp);
            }
        }
    }
}

function cs77_api_read_lines(string $path): array
{
    clearstatcache(true, $path);
    if (!is_file($path)) {
        return [];
    }
    $lines = file($path, FILE_IGNORE_NEW_LINES);
    return is_array($lines) ? $lines : [];
}

function cs77_api_write_atomic(string $path, string $contents): void
{
    $tmp = $path . "." . bin2hex(random_bytes(8)) . ".tmp";
    $handle = fopen($tmp, "wb");
    if ($handle === false) {
        throw new RuntimeException("log");
    }
    $stored = false;
    try {
        $length = strlen($contents);
        if ($length !== 0 && fwrite($handle, $contents) !== $length) {
            throw new RuntimeException("log");
        }
        if (!fflush($handle) || (function_exists("fsync") && !fsync($handle))) {
            throw new RuntimeException("log");
        }
        $stored = true;
    } finally {
        fclose($handle);
        if (!$stored) {
            @unlink($tmp);
        }
    }
    cs77_api_limit_log_file($tmp);
    if (!cs77_api_replace_file($tmp, $path)) {
        @unlink($tmp);
        throw new RuntimeException("log");
    }
    cs77_api_limit_log_file($path);
}

function cs77_api_replace_file(string $tmp, string $path): bool
{
    clearstatcache(true, $path);
    if (!is_file($path)) {
        return @rename($tmp, $path);
    }
    if (DIRECTORY_SEPARATOR !== "\\") {
        return @rename($tmp, $path);
    }
    $bak = $path . ".bak";
    clearstatcache(true, $bak);
    if (is_file($bak) && !@unlink($bak)) {
        return false;
    }
    if (!@rename($path, $bak)) {
        return false;
    }
    if (!@rename($tmp, $path)) {
        @rename($bak, $path);
        return false;
    }
    @unlink($bak);
    return true;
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
    if (!preg_match("/^\\d{4}-\\d{2}-\\d{2}$/D", $parts[0]) || !preg_match("/^\\d{2}:\\d{2}:\\d{2}$/D", $parts[1]) || $parts[2] !== "UTC") {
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
    $rows = [];
    foreach (cs77_api_read_lines(cs77_api_log_path()) as $line) {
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
    clearstatcache(true, $path);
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
    $archive = cs77_api_log_dir() . "/archive";
    if (!is_dir($archive)) {
        if (!mkdir($archive, 0750, true) && !is_dir($archive)) {
            error_log("[cs77 join] could not open the log archive");
            return;
        }
        @chmod($archive, 0750);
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
        return;
    }
    cs77_api_limit_log_file($dest);
}

function cs77_api_counts(array $rows): array
{
    $today = gmdate("Y-m-d");
    $daily = 0;
    $logged = [];
    foreach ($rows as $row) {
        if (($row["date"] ?? "") !== $today) {
            continue;
        }
        $daily++;
        $logged[(string)($row["username"] ?? "")] = true;
    }
    $now = time();
    foreach (cs77_api_pending_rows() as $pending) {
        $username = (string)$pending["username"];
        if ($now - (int)$pending["reserved"] >= CS77_RESERVE_SECONDS || isset($logged[$username])) {
            continue;
        }
        $logged[$username] = true;
        $daily++;
    }
    return ["daily" => $daily];
}

function cs77_api_logged_today(string $username): bool
{
    $today = gmdate("Y-m-d");
    foreach (cs77_api_read_log() as $row) {
        if ($row["date"] === $today && $row["username"] === $username) {
            return true;
        }
    }
    return false;
}

function cs77_api_append_log(string $username): void
{
    if (!cs77_api_name_ok($username)) {
        throw new RuntimeException("log");
    }
    $payload = gmdate("Y-m-d H:i:s") . " UTC " . $username . "\n";
    $handle = fopen(cs77_api_log_path(), "ab");
    if ($handle === false) {
        throw new RuntimeException("log");
    }
    try {
        if (fwrite($handle, $payload) !== strlen($payload) || !fflush($handle)) {
            throw new RuntimeException("log");
        }
        if (function_exists("fsync") && !fsync($handle)) {
            throw new RuntimeException("log");
        }
    } finally {
        fclose($handle);
        cs77_api_limit_log_file(cs77_api_log_path());
    }
}

function cs77_api_pending_path(): string
{
    return cs77_api_log_dir() . "/account-creation.pending";
}

function cs77_api_pending_rows(): array
{
    $rows = [];
    foreach (cs77_api_read_lines(cs77_api_pending_path()) as $line) {
        $parts = explode(" ", (string)$line);
        if (
            count($parts) !== 4 ||
            !preg_match("/^\\d+$/D", $parts[0]) ||
            !preg_match("/^\\d+$/D", $parts[1]) ||
            !cs77_api_powVerify_hex($parts[2], 32) ||
            !cs77_api_name_ok($parts[3])
        ) {
            continue;
        }
        $rows[] = [
            "reserved" => (int)$parts[0],
            "expires" => (int)$parts[1],
            "signature" => $parts[2],
            "username" => $parts[3],
        ];
    }
    return $rows;
}

function cs77_api_pending_write(array $rows): void
{
    $now = time();
    $lines = [];
    foreach ($rows as $row) {
        if ($now - (int)$row["reserved"] >= CS77_RESERVE_SECONDS) {
            continue;
        }
        $lines[] = $row["reserved"] . " " . $row["expires"] . " " . $row["signature"] . " " . $row["username"];
    }
    cs77_api_write_atomic(cs77_api_pending_path(), $lines ? implode("\n", $lines) . "\n" : "");
}

function cs77_api_pending_name(string $username): bool
{
    $now = time();
    foreach (cs77_api_pending_rows() as $row) {
        if ($row["username"] === $username && $now - (int)$row["reserved"] < CS77_RESERVE_SECONDS) {
            return true;
        }
    }
    return false;
}

function cs77_api_pending_add(string $signature, int $expires, string $username): void
{
    $rows = cs77_api_pending_rows();
    $rows[] = [
        "reserved" => time(),
        "expires" => $expires,
        "signature" => $signature,
        "username" => $username,
    ];
    cs77_api_pending_write($rows);
}

function cs77_api_pending_release(string $signature): void
{
    $rows = [];
    foreach (cs77_api_pending_rows() as $row) {
        if ($row["signature"] !== $signature) {
            $rows[] = $row;
        }
    }
    cs77_api_pending_write($rows);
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

function cs77_api_secret_ok(string $stored, bool $hex): bool
{
    if ($hex) {
        return (bool)preg_match("/^[0-9a-f]{64}$/D", $stored);
    }
    return (bool)preg_match("/^[A-Za-z0-9_-]{32,128}$/D", $stored);
}

function cs77_api_secret_file(string $name, bool $hex): string
{
    static $cache = [];
    if (isset($cache[$name])) {
        return $cache[$name];
    }
    if (!preg_match("/^[a-z0-9]+\\.key$/D", $name)) {
        throw new RuntimeException("key");
    }
    $path = __DIR__ . "/config/" . $name;
    if (is_file($path)) {
        $stored = trim((string)file_get_contents($path));
        if ($hex) {
            $stored = strtolower($stored);
        }
        if (!cs77_api_secret_ok($stored, $hex)) {
            throw new RuntimeException("key");
        }
        $cache[$name] = $stored;
        return $stored;
    }
    $dir = __DIR__ . "/config";
    if (!is_dir($dir)) {
        throw new RuntimeException("key");
    }
    $created = bin2hex(random_bytes(32));
    $tmp = $path . "." . bin2hex(random_bytes(4)) . ".tmp";
    $handle = fopen($tmp, "wb");
    if ($handle === false) {
        throw new RuntimeException("key");
    }
    $written = false;
    try {
        if (fwrite($handle, $created . "\n") !== 65 || !fflush($handle)) {
            throw new RuntimeException("key");
        }
        if (function_exists("fsync") && !fsync($handle)) {
            throw new RuntimeException("key");
        }
        $written = true;
    } finally {
        fclose($handle);
        if (!$written) {
            @unlink($tmp);
        }
    }
    @chmod($tmp, 0600);
    // link() publishes the finished key only when the path is still empty.
    // rename() would replace a key another request just wrote.
    if (!function_exists("link") || !@link($tmp, $path)) {
        @unlink($tmp);
        clearstatcache(true, $path);
        if (!is_file($path)) {
            throw new RuntimeException("key");
        }
        $existing = trim((string)file_get_contents($path));
        if ($hex) {
            $existing = strtolower($existing);
        }
        if (!cs77_api_secret_ok($existing, $hex)) {
            throw new RuntimeException("key");
        }
        $cache[$name] = $existing;
        return $existing;
    }
    @unlink($tmp);
    @chmod($path, 0600);
    $cache[$name] = $created;
    return $created;
}

function cs77_api_static_key(): string
{
    return cs77_api_secret_file("cs77.key", false);
}

function cs77_api_pow_secret(): string
{
    return cs77_api_secret_file("pow.key", true);
}

function cs77_api_powVerify_mac(string $label): string
{
    return hash_hmac("sha256", $label, cs77_api_pow_secret(), true);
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
    return (bool)preg_match("/^[0-9a-f]{" . ($bytes * 2) . "}$/D", $value);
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

function cs77_api_powVerify_create(int $cost, int $counter, int $limit, int $expiresAt, string $stamp, string $username): array
{
    if (
        $cost < 10000 || $cost > 2000000 ||
        $counter < 0 || $counter > $limit || $limit < 1 || $limit > 200000 ||
        $expiresAt < 1 || !cs77_api_powVerify_hex($stamp, 32) ||
        !cs77_api_join_name_ok($username)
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
        "username" => $username,
    ];
    ksort($parameters, SORT_STRING);
    $signature = hash_hmac("sha256", cs77_api_powVerify_json($parameters), cs77_api_powVerify_mac("powVerify-challenge"));
    return [
        "parameters" => $parameters,
        "signature" => $signature,
    ];
}

function cs77_api_powVerify_issue(int $cost, int $counterMin, int $counterMax, string $stamp, string $username): array
{
    if (!cs77_api_powVerify_hex($stamp, 32) || !hash_equals(cs77_api_powVerify_passing_stamp(), $stamp)) {
        throw new RuntimeException("powVerify");
    }
    if (!cs77_api_join_name_ok($username)) {
        throw new RuntimeException("powVerify");
    }
    return cs77_api_powVerify_create($cost, random_int($counterMin, $counterMax), $counterMax, time() + CS77_PoWVerify_TTL, $stamp, $username);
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
    $data = json_decode($raw, true, 16);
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
    $username = $parameters["username"] ?? null;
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
        !is_string($username) || !cs77_api_join_name_ok($username) ||
        !is_int($counter) || $counter < 0 || $counter > $limit ||
        !is_string($derivedKey) || !cs77_api_powVerify_hex($derivedKey, 32)
    ) {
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
        "username" => $username,
    ];
    ksort($signed, SORT_STRING);
    $expected = hash_hmac("sha256", cs77_api_powVerify_json($signed), cs77_api_powVerify_mac("powVerify-challenge"));
    if (!hash_equals($expected, $signature)) {
        return $fail;
    }
    if ($expiresAt < time()) {
        return ["error" => "expired", "signature" => "", "expires" => 0];
    }
    if ($expiresAt > time() + 3600) {
        return $fail;
    }
    if (cs77_api_powVerify_seen($signature)) {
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
    return ["error" => "", "signature" => $signature, "expires" => $expiresAt, "username" => $username];
}

function cs77_api_powVerify_path(): string
{
    return cs77_api_log_dir() . "/powVerify-used.log";
}

function cs77_api_powVerify_rows(): array
{
    $now = time();
    $rows = [];
    foreach (cs77_api_read_lines(cs77_api_powVerify_path()) as $line) {
        $parts = explode(" ", (string)$line);
        if (count($parts) !== 2 || !preg_match("/^\\d+$/D", $parts[0]) || !cs77_api_powVerify_hex($parts[1], 32)) {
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

function cs77_api_powVerify_write(array $rows): void
{
    $lines = [];
    foreach ($rows as $signature => $expires) {
        $lines[] = $expires . " " . $signature;
    }
    cs77_api_write_atomic(cs77_api_powVerify_path(), $lines ? implode("\n", $lines) . "\n" : "");
}

function cs77_api_powVerify_seen(string $signature): bool
{
    if (isset(cs77_api_powVerify_rows()[$signature])) {
        return true;
    }
    $now = time();
    foreach (cs77_api_pending_rows() as $row) {
        if ($row["signature"] === $signature && $now - (int)$row["reserved"] < CS77_RESERVE_SECONDS) {
            return true;
        }
    }
    return false;
}

function cs77_api_powVerify_remember(string $signature, int $expires): void
{
    if (!cs77_api_powVerify_hex($signature, 32) || $expires < time()) {
        throw new RuntimeException("powVerify");
    }
    $rows = cs77_api_powVerify_rows();
    $rows[$signature] = $expires;
    cs77_api_powVerify_write($rows);
}

function cs77_api_powVerify_forget(string $signature): void
{
    if (!cs77_api_powVerify_hex($signature, 32)) {
        return;
    }
    $rows = cs77_api_powVerify_rows();
    if (!isset($rows[$signature])) {
        return;
    }
    unset($rows[$signature]);
    cs77_api_powVerify_write($rows);
}

function cs77_api_decrypt_active(string $stored): string
{
    $secret = cs77_api_static_key();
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
    $key = hash("sha256", $secret, true);
    $plain = openssl_decrypt($cipher, "aes-256-gcm", $key, OPENSSL_RAW_DATA, $iv, $tag);
    $key = str_repeat("\0", 32);
    if (!is_string($plain) || $plain === "") {
        throw new RuntimeException("key");
    }
    return $plain;
}

function cs77_api_http(string $url, string $method, ?string $body, array $headers, int $timeout = 12, int $connect = 5): array
{
    if (!preg_match("~^https://[a-z0-9.-]+(?:[/?#]|$)~iD", $url)) {
        throw new RuntimeException("url");
    }
    if (!function_exists("curl_init")) {
        throw new RuntimeException("http");
    }
    if ($timeout < 1) {
        $timeout = 1;
    }
    if ($connect < 1) {
        $connect = 1;
    }
    $ch = curl_init($url);
    $options = [
        CURLOPT_CUSTOMREQUEST => $method,
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT => $timeout,
        CURLOPT_CONNECTTIMEOUT => $connect,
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
