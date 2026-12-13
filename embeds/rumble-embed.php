<?php
/**
 * Resolve a Rumble short to its player.
 * The short id is not the /embed/ id, and rumble.com sends no CORS header,
 * so the browser cannot ask. This returns JSON {"src","w","h"} for one video.
 * Hits are cached for a day in embeds/temp. Anything else is {"src":""}
 * and is not cached.
 */

declare(strict_types=1);

ini_set("display_errors", "0");

function cs77_rumble_send(int $code, array $body): void
{
    http_response_code($code);
    header("Content-Type: application/json; charset=utf-8");
    header("X-Content-Type-Options: nosniff");
    header("Access-Control-Allow-Origin: *");
    header($code === 200 ? "Cache-Control: public, max-age=86400" : "Cache-Control: no-store");
    echo json_encode($body, JSON_UNESCAPED_SLASHES);
    exit;
}

function cs77_rumble_target(string $raw): array
{
    $raw = trim($raw);
    if ($raw === "" || strlen($raw) > 300) {
        return ["", ""];
    }
    $parts = parse_url($raw);
    if (!is_array($parts)) {
        return ["", ""];
    }
    $scheme = strtolower((string)($parts["scheme"] ?? ""));
    if ($scheme !== "https" && $scheme !== "http") {
        return ["", ""];
    }
    $host = strtolower((string)($parts["host"] ?? ""));
    $host = rtrim($host, ".");
    if ($host === "www.rumble.com") {
        $host = "rumble.com";
    }
    if ($host !== "rumble.com") {
        return ["", ""];
    }
    $path = (string)($parts["path"] ?? "");
    if (strlen($path) > 1 && substr($path, -1) === "/") {
        $path = substr($path, 0, -1);
    }
    if (preg_match("#^/shorts/(v[0-9a-z]{4,16})$#i", $path, $match)) {
        return ["s", strtolower($match[1])];
    }
    return ["", ""];
}

function cs77_rumble_cache_file(string $key): string
{
    if (!preg_match("/^s-v[0-9a-z]{4,16}$/", $key)) {
        return "";
    }
    return __DIR__ . DIRECTORY_SEPARATOR . "temp" . DIRECTORY_SEPARATOR . $key . ".json";
}

function cs77_rumble_read_cache(string $id): ?array
{
    $file = cs77_rumble_cache_file($id);
    if ($file === "" || !is_file($file)) {
        return null;
    }
    $age = time() - (int)filemtime($file);
    if ($age < 0 || $age > 86400) {
        return null;
    }
    $raw = file_get_contents($file);
    if (!is_string($raw) || $raw === "") {
        return null;
    }
    $data = json_decode($raw, true);
    if (!is_array($data) || !cs77_rumble_embed_src((string)($data["src"] ?? ""))) {
        return null;
    }
    return $data;
}

function cs77_rumble_embed_src(string $html): string
{
    if (!preg_match("#https://rumble\\.com/embed/([a-z0-9]{4,20}(?:\\.[a-z0-9]{4,20})?)/?#i", $html, $match)) {
        return "";
    }
    return "https://rumble.com/embed/" . strtolower($match[1]) . "/";
}

function cs77_rumble_dim($value): int
{
    if (is_int($value) || is_float($value)) {
        $n = (int)$value;
    } elseif (is_string($value) && preg_match("/^\\d{1,5}$/", $value)) {
        $n = (int)$value;
    } else {
        return 0;
    }
    return $n > 0 && $n < 20000 ? $n : 0;
}

function cs77_rumble_fetch(string $kind, string $id): ?array
{
    if ($kind !== "s" || !preg_match("/^v[0-9a-z]{4,16}$/", $id)) {
        return null;
    }
    $page = "https://rumble.com/shorts/" . $id;
    $endpoint = "https://rumble.com/api/Media/oembed.json?url=" . rawurlencode($page);
    $body = null;
    if (function_exists("curl_init")) {
        $ch = curl_init($endpoint);
        if ($ch === false) {
            return null;
        }
        curl_setopt_array($ch, [
            CURLOPT_HTTPGET => true,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT => 6,
            CURLOPT_CONNECTTIMEOUT => 3,
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_PROTOCOLS => CURLPROTO_HTTPS,
            CURLOPT_HTTPHEADER => ["Accept: application/json"],
            CURLOPT_USERAGENT => "Mozilla/5.0",
        ]);
        $raw = curl_exec($ch);
        $code = (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        curl_close($ch);
        if (is_string($raw) && $raw !== "" && $code >= 200 && $code < 300) {
            $body = substr($raw, 0, 20000);
        }
    }
    if ($body === null) {
        return null;
    }
    $data = json_decode($body, true);
    if (!is_array($data)) {
        return null;
    }
    $src = cs77_rumble_embed_src((string)($data["html"] ?? ""));
    if ($src === "") {
        return null;
    }
    $out = ["src" => $src];
    $w = cs77_rumble_dim($data["width"] ?? 0);
    $h = cs77_rumble_dim($data["height"] ?? 0);
    if ($w && $h) {
        $out["w"] = $w;
        $out["h"] = $h;
    }
    return $out;
}

function cs77_rumble_store(string $key, array $fresh): void
{
    $file = cs77_rumble_cache_file($key);
    if ($file === "") {
        return;
    }
    $dir = dirname($file);
    if (!is_dir($dir)) {
        @mkdir($dir, 0755, true);
    }
    if (!is_dir($dir) || !is_writable($dir)) {
        return;
    }
    file_put_contents($file, json_encode($fresh, JSON_UNESCAPED_SLASHES), LOCK_EX);
}

[$kind, $id] = cs77_rumble_target((string)($_GET["url"] ?? ""));
if ($kind === "" || $id === "") {
    cs77_rumble_send(404, ["src" => ""]);
}
$key = $kind . "-" . $id;

$cached = cs77_rumble_read_cache($key);
if ($cached !== null) {
    cs77_rumble_send(200, $cached);
}

$fresh = cs77_rumble_fetch($kind, $id);
if ($fresh === null) {
    cs77_rumble_send(404, ["src" => ""]);
}

cs77_rumble_store($key, $fresh);
cs77_rumble_send(200, $fresh);
