<?php
/**
 * /join status, PoWVerify challenge, and account creation.
 * The browser sends public keys. The master password never arrives here.
 * The account log stores the UTC time and the username.
 */

declare(strict_types=1);

ini_set("display_errors", "0");

require_once __DIR__ . "/common.php";
require_once __DIR__ . "/tx.php";

header("Cache-Control: no-store");
header("X-Content-Type-Options: nosniff");

$method = strtoupper((string)($_SERVER["REQUEST_METHOD"] ?? "GET"));
if ($method === "GET" && array_key_exists("challenge", $_GET)) {
    cs77_api_challenge();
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
    try {
        $counts = cs77_api_with_lock(false, static function (): array {
            return cs77_api_counts(cs77_api_read_log());
        });
    } catch (Throwable $err) {
        error_log("[cs77 join] could not read the account log");
        $counts = ["daily" => 0];
    }
    if (!$paused && $config !== null) {
        try {
            $choice = tx_creator_choice($config["creator"]);
            if (empty($choice["ready"])) {
                $paused = true;
                $message = "Account creation is paused.";
            }
        } catch (Throwable $err) {
            error_log("[cs77 join] could not read the creator account");
        }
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
    $gate = cs77_api_gate();
    if ($gate["paused"] || $gate["config"] === null) {
        cs77_api_json(["ok" => false, "error" => $gate["message"] ?: "Account creation is paused."], 503);
    }
    if ($gate["daily_remaining"] <= 0) {
        cs77_api_json(["ok" => false, "error" => "Account creation is full for today."], 429);
    }
    $stamp = strtolower(trim((string)($_GET["stamp"] ?? "")));
    if (!cs77_api_powVerify_hex($stamp, 32) || !hash_equals(cs77_api_powVerify_passing_stamp(), $stamp)) {
        cs77_api_json(["ok" => false, "error" => "This browser could not run the check."], 400);
    }
    try {
        $challenge = cs77_api_powVerify_issue(
            $gate["config"]["powVerify_cost"],
            $gate["config"]["powVerify_counter_min"],
            $gate["config"]["powVerify_counter_max"],
            $stamp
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
    $body = cs77_api_body();
    $company = trim((string)($body["company"] ?? ""));
    if ($company !== "") {
        cs77_api_json(["ok" => true]);
    }
    $config = cs77_api_creator();
    if ($config === null) {
        cs77_api_json(["ok" => false, "error" => "Account creation is paused."], 503);
    }
    $name = strtolower(trim((string)($body["username"] ?? "")));
    if (!cs77_api_name_ok($name)) {
        cs77_api_json(["ok" => false, "error" => "The username is not correct."], 400);
    }
    $owner = (string)($body["owner"] ?? "");
    $active = (string)($body["active"] ?? "");
    $posting = (string)($body["posting"] ?? "");
    $memo = (string)($body["memo"] ?? "");
    try {
        tx_pubkey_bytes($owner);
        tx_pubkey_bytes($active);
        tx_pubkey_bytes($posting);
        tx_pubkey_bytes($memo);
    } catch (HiveUserException $err) {
        cs77_api_json(["ok" => false, "error" => "Could not create the account."], 400);
    }
    $payload = $body["powVerify"] ?? "";
    if (!is_string($payload)) {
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
    try {
        $wif = cs77_api_decrypt_active($config["active_key"]);
    } catch (Throwable $err) {
        error_log("[cs77 join] creator key could not be opened");
        cs77_api_json(["ok" => false, "error" => "Account creation is paused."], 503);
    }
    try {
        cs77_api_with_lock(true, static function () use ($config, $opened, $name, $owner, $active, $posting, $memo, $wif): void {
            cs77_api_rotate($config["log_max_bytes"]);
            $counts = cs77_api_counts(cs77_api_read_log());
            if ($counts["daily"] >= $config["daily_limit"]) {
                throw new HiveUserException("Account creation is full for today.");
            }
            if (cs77_api_powVerify_seen($opened["signature"])) {
                throw new HiveUserException("Verification did not pass. Verify again.");
            }
            tx_create_account($config["creator"], $name, $owner, $active, $posting, $memo, $wif);
            try {
                cs77_api_powVerify_remember($opened["signature"], $opened["expires"]);
            } catch (Throwable $err) {
                error_log("[cs77 join] account created but the verification could not be stored");
            }
            try {
                cs77_api_append_log($name);
            } catch (Throwable $err) {
                error_log("[cs77 join] account created but the log line was not written");
            }
        });
    } catch (HiveUserException $err) {
        cs77_api_json(["ok" => false, "error" => $err->getMessage()], 400);
    } catch (Throwable $err) {
        error_log("[cs77 join] account creation failed");
        cs77_api_json(["ok" => false, "error" => "Could not create the account."], 502);
    } finally {
        $wif = str_repeat("\0", strlen($wif));
    }
    cs77_api_json(["ok" => true]);
}
