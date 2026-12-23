<?php
/**
 * /join status, PoWVerify challenge, and account creation.
 * The browser sends public keys. The master password never arrives here.
 * The account log stores the UTC time and the username.
 * A reservation holds the daily slot and the solved proof while the chain
 * broadcast runs. The reservation lasts as long as the proof. The broadcast
 * itself does not hold the log lock. Status and challenge reuse a short
 * cache so they do not take that lock or call Hive on every request.
 */

declare(strict_types=1);

ini_set("display_errors", "0");

require_once __DIR__ . "/common.php";
require_once __DIR__ . "/tx.php";

header("Cache-Control: no-store");
header("X-Content-Type-Options: nosniff");

$method = strtoupper((string)($_SERVER["REQUEST_METHOD"] ?? "GET"));
if ($method === "POST" && array_key_exists("challenge", $_GET)) {
    cs77_api_challenge();
}
if ($method === "GET" && array_key_exists("challenge", $_GET)) {
    cs77_api_json(["ok" => false, "error" => "Verification did not start. Try again."], 405);
}
if ($method === "GET") {
    cs77_api_status();
}
if ($method === "POST") {
    cs77_api_post();
}
cs77_api_json(["ok" => false, "error" => "Could not create the account."], 405);

function cs77_api_gate(): array
{
    $config = cs77_api_creator();
    $paused = $config === null;
    $message = $paused ? "Account creation is paused." : "";
    $dailyLimit = $config["daily_limit"] ?? 10;
    $counts = ["daily" => 0];
    $ready = true;
    $cached = ($config !== null) ? cs77_api_gate_cache_read($config["creator"]) : null;
    if ($cached !== null) {
        $counts = ["daily" => $cached["daily"]];
        $ready = $cached["ready"];
    } else {
        try {
            $counts = cs77_api_with_lock(static function (): array {
                return cs77_api_counts(cs77_api_read_log());
            });
        } catch (Throwable $err) {
            error_log("[cs77 join] could not read the account log");
            $paused = true;
            $message = "Account creation is paused.";
            $counts = ["daily" => $dailyLimit];
        }
        if (!$paused && $config !== null) {
            try {
                $choice = tx_creator_choice($config["creator"], true);
                $ready = !empty($choice["ready"]);
                cs77_api_gate_cache_write($config["creator"], (int)$counts["daily"], $ready);
            } catch (Throwable $err) {
                error_log("[cs77 join] could not read the creator account");
            }
        }
    }
    if (!$paused && !$ready) {
        $paused = true;
        $message = "Account creation is paused.";
    }
    return [
        "config" => $config,
        "paused" => $paused,
        "message" => $message,
        "daily_remaining" => max(0, $dailyLimit - $counts["daily"]),
    ];
}

function cs77_api_status(): void
{
    cs77_api_rate_hit("status");
    $gate = cs77_api_gate();
    cs77_api_json([
        "ok" => true,
        "daily_remaining" => $gate["daily_remaining"],
        "paused" => $gate["paused"],
        "message" => $gate["message"],
    ]);
}

function cs77_api_challenge(): void
{
    cs77_api_rate_hit("challenge");
    $gate = cs77_api_gate();
    if ($gate["paused"] || $gate["config"] === null) {
        cs77_api_json(["ok" => false, "error" => $gate["message"] ?: "Account creation is paused."], 503);
    }
    if ($gate["daily_remaining"] <= 0) {
        cs77_api_json(["ok" => false, "error" => "Daily limit for free account creation reached."], 429);
    }
    $body = cs77_api_body("Verification did not start. Try again.");
    $name = strtolower(trim(cs77_api_text($body, "username")));
    if (!cs77_api_join_name_ok($name)) {
        cs77_api_json(["ok" => false, "error" => "The username is not correct."], 400);
    }
    $stamp = strtolower(trim(cs77_api_text($body, "stamp")));
    if (!cs77_api_powVerify_hex($stamp, 32) || !hash_equals(cs77_api_powVerify_passing_stamp(), $stamp)) {
        cs77_api_json(["ok" => false, "error" => "This browser could not run the check."], 400);
    }
    try {
        $challenge = cs77_api_powVerify_issue(
            $gate["config"]["powVerify_cost"],
            $gate["config"]["powVerify_counter_min"],
            $gate["config"]["powVerify_counter_max"],
            $stamp,
            $name
        );
    } catch (Throwable $err) {
        error_log("[cs77 join] could not prepare verification");
        cs77_api_json(["ok" => false, "error" => "Verification did not start. Try again."], 500);
    }
    cs77_api_json([
        "ok" => true,
        "challenge" => $challenge,
    ]);
}

function cs77_api_post(): void
{
    cs77_api_rate_hit("create");
    $body = cs77_api_body();
    $company = trim(cs77_api_text($body, "company"));
    if ($company !== "") {
        cs77_api_json(["ok" => true]);
    }
    $config = cs77_api_creator();
    if ($config === null) {
        cs77_api_json(["ok" => false, "error" => "Account creation is paused."], 503);
    }
    $name = strtolower(trim(cs77_api_text($body, "username")));
    if (!cs77_api_join_name_ok($name)) {
        cs77_api_json(["ok" => false, "error" => "The username is not correct."], 400);
    }
    $owner = cs77_api_text($body, "owner");
    $active = cs77_api_text($body, "active");
    $posting = cs77_api_text($body, "posting");
    $memo = cs77_api_text($body, "memo");
    try {
        tx_pubkey_bytes($owner);
        tx_pubkey_bytes($active);
        tx_pubkey_bytes($posting);
        tx_pubkey_bytes($memo);
    } catch (HiveUserException $err) {
        cs77_api_json(["ok" => false, "error" => "Could not create the account."], 400);
    }
    if (count(array_unique([$owner, $active, $posting, $memo])) !== 4) {
        cs77_api_json(["ok" => false, "error" => "Could not create the account."], 400);
    }
    $payload = cs77_api_text($body, "powVerify");
    if ($payload === "") {
        cs77_api_json(["ok" => false, "error" => "Verification did not pass. Verify again."], 400);
    }
    try {
        $opened = cs77_api_powVerify_open($payload, $config["powVerify_cost"]);
    } catch (Throwable $err) {
        error_log("[cs77 join] verification could not be checked");
        cs77_api_json(["ok" => false, "error" => "Verification did not pass. Verify again."], 400);
    }
    if ($opened["error"] === "expired") {
        cs77_api_json(["ok" => false, "error" => "Verification expired. Verify again."], 400);
    }
    if ($opened["error"] !== "") {
        cs77_api_json(["ok" => false, "error" => "Verification did not pass. Verify again."], 400);
    }
    $bound = isset($opened["username"]) && is_string($opened["username"]) ? $opened["username"] : "";
    if ($bound === "" || strlen($bound) !== strlen($name) || !hash_equals($bound, $name)) {
        cs77_api_json(["ok" => false, "error" => "Verification did not pass. Verify again."], 400);
    }
    $signature = (string)$opened["signature"];
    $expires = (int)$opened["expires"];
    try {
        cs77_api_powVerify_consume($signature, $expires);
    } catch (HiveUserException $err) {
        cs77_api_json(["ok" => false, "error" => cs77_api_public_error($err->getMessage(), "Verification did not pass. Verify again.")], 400);
    } catch (Throwable $err) {
        error_log("[cs77 join] verification could not be stored");
        cs77_api_json(["ok" => false, "error" => "Could not create the account."], 502);
    }
    $wif = "";
    try {
        try {
            $wif = cs77_api_decrypt_active($config["active_key"]);
        } catch (Throwable $err) {
            error_log("[cs77 join] creator key could not be opened");
            cs77_api_json(["ok" => false, "error" => "Account creation is paused."], 503);
        }
        cs77_api_reserve($config, $name, $signature, $expires);
        $landed = false;
        $uncertain = false;
        $failure = null;
        try {
            tx_create_account($config["creator"], $name, $owner, $active, $posting, $memo, $wif);
            $landed = true;
        } catch (HiveUserException $err) {
            $failure = $err;
            $seen = cs77_api_creation_result($name, $posting);
            if ($seen === "missing" && $err->getMessage() === "The username is already taken.") {
                usleep(400000);
                $seen = cs77_api_creation_result($name, $posting);
            }
            if ($seen === "ours") {
                $landed = true;
            } elseif ($seen === "unknown" || ($seen === "missing" && $err->getMessage() === "The username is already taken.")) {
                $uncertain = true;
            }
        } catch (Throwable $err) {
            $failure = $err;
            $seen = cs77_api_creation_result($name, $posting);
            if ($seen === "ours") {
                $landed = true;
            } elseif ($seen === "other") {
                $failure = new HiveUserException("The username is already taken.");
            } else {
                $uncertain = true;
                error_log("[cs77 join] account creation failed");
            }
        }
        if ($landed) {
            cs77_api_finish($name, $signature, true);
            cs77_api_json(["ok" => true]);
        }
        if (!$uncertain) {
            cs77_api_finish($name, $signature, false);
        }
        if ($uncertain) {
            cs77_api_json(["ok" => false, "error" => "Verification did not pass. Verify again."], 400);
        }
        $message = $failure instanceof HiveUserException
            ? cs77_api_public_error($failure->getMessage())
            : "Could not create the account.";
        cs77_api_json(["ok" => false, "error" => $message], $failure instanceof HiveUserException ? 400 : 502);
    } catch (HiveUserException $err) {
        cs77_api_json(["ok" => false, "error" => cs77_api_public_error($err->getMessage())], 400);
    } catch (Throwable $err) {
        error_log("[cs77 join] account creation failed");
        cs77_api_json(["ok" => false, "error" => "Could not create the account."], 502);
    } finally {
        if ($wif !== "") {
            $wif = str_repeat("\0", strlen($wif));
        }
    }
}

function cs77_api_powVerify_consume(string $signature, int $expires): void
{
    cs77_api_with_lock(static function () use ($signature, $expires): void {
        if (cs77_api_powVerify_seen($signature)) {
            throw new HiveUserException("Verification did not pass. Verify again.");
        }
        cs77_api_powVerify_remember($signature, $expires);
        cs77_api_gate_cache_clear();
    });
}

function cs77_api_reserve(array $config, string $name, string $signature, int $expires): void
{
    cs77_api_with_lock(static function () use ($config, $name, $signature, $expires): void {
        cs77_api_rotate($config["log_max_bytes"]);
        $counts = cs77_api_counts(cs77_api_read_log());
        if ($counts["daily"] >= $config["daily_limit"]) {
            throw new HiveUserException("Daily limit for free account creation reached.");
        }
        if (cs77_api_pending_name($name)) {
            throw new HiveUserException("The username is already taken.");
        }
        cs77_api_pending_add($signature, $expires, $name);
    });
}

function cs77_api_finish(string $name, string $signature, bool $created): void
{
    try {
        cs77_api_with_lock(static function () use ($name, $signature, $created): void {
            if ($created) {
                if (!cs77_api_logged_today($name)) {
                    cs77_api_append_log($name);
                }
                cs77_api_pending_release($signature);
                cs77_api_gate_cache_clear();
                return;
            }
            cs77_api_pending_release($signature);
            cs77_api_gate_cache_clear();
        });
    } catch (Throwable $err) {
        error_log($created
            ? "[cs77 join] account created but the log line was not written"
            : "[cs77 join] the reservation could not be released");
    }
}

function cs77_api_creation_result(string $name, string $posting): string
{
    try {
        $account = tx_account($name, false);
    } catch (Throwable $err) {
        return "unknown";
    }
    if (!is_array($account)) {
        return "missing";
    }
    $created = strtotime((string)($account["created"] ?? "") . " UTC");
    $now = time();
    $fresh = $created !== false && $created >= $now - 600 && $created <= $now + 180;
    $auths = $account["posting"]["key_auths"] ?? null;
    if ($fresh && is_array($auths)) {
        foreach ($auths as $auth) {
            if (is_array($auth) && isset($auth[0]) && (string)$auth[0] === $posting) {
                return "ours";
            }
        }
    }
    return "other";
}
