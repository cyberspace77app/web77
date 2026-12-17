<?php
/**
 * /join status and account creation.
 * The browser sends public keys. The master password never arrives here.
 */

declare(strict_types=1);

ini_set("display_errors", "0");

require_once __DIR__ . "/common.php";
require_once __DIR__ . "/hive.php";

header("Cache-Control: no-store");
header("X-Content-Type-Options: nosniff");

$method = strtoupper((string)($_SERVER["REQUEST_METHOD"] ?? "GET"));
if ($method === "GET") {
    cs77_api_status();
}
if ($method === "POST") {
    cs77_api_post();
}
cs77_api_json(["ok" => false, "error" => "Could not create the account."], 405);

function cs77_api_status(): void
{
    $config = cs77_api_creator();
    $providers = cs77_api_providers();
    $auth = cs77_api_auth();
    $paused = $config === null;
    $message = $paused ? "Account creation is paused." : "";
    $dailyLimit = $config["daily_limit"] ?? 10;
    $identityLimit = $config["identity_limit"] ?? 3;
    try {
        $counts = cs77_api_with_lock(false, static function () use ($auth): array {
            return cs77_api_counts(cs77_api_read_log(), $auth);
        });
    } catch (Throwable $err) {
        error_log("[cs77 join] could not read the account log");
        $counts = ["daily" => 0, "identity" => 0];
    }
    if (!$paused && $config !== null) {
        try {
            $choice = hive_creator_choice($config["creator"]);
            if (empty($choice["ready"])) {
                $paused = true;
                $message = "Account creation is paused.";
            }
        } catch (Throwable $err) {
            error_log("[cs77 join] could not read the creator account");
        }
    }
    $session = null;
    if ($auth) {
        $session = [
            "method" => $auth["method"],
            "email" => $auth["email"] === "-" ? "" : $auth["email"],
            "subject" => $auth["subject"],
            "remaining" => max(0, $identityLimit - $counts["identity"]),
        ];
    }
    cs77_api_json([
        "ok" => true,
        "providers" => $providers,
        "session" => $session,
        "daily_remaining" => max(0, $dailyLimit - $counts["daily"]),
        "paused" => $paused,
        "message" => $message,
    ]);
}

function cs77_api_post(): void
{
    $body = cs77_api_body();
    if (($body["action"] ?? "") === "clear") {
        cs77_api_session();
        unset($_SESSION["auth"], $_SESSION["oauth"]);
        cs77_api_json(["ok" => true]);
    }
    $company = trim((string)($body["company"] ?? ""));
    if ($company !== "") {
        cs77_api_json(["ok" => true]);
    }
    $config = cs77_api_creator();
    if ($config === null) {
        cs77_api_json(["ok" => false, "error" => "Account creation is paused."], 503);
    }
    $auth = cs77_api_auth();
    if ($auth === null) {
        cs77_api_json(["ok" => false, "error" => "Sign in is missing. Use X, Google, or Microsoft."], 401);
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
        hive_pubkey_bytes($owner);
        hive_pubkey_bytes($active);
        hive_pubkey_bytes($posting);
        hive_pubkey_bytes($memo);
    } catch (HiveUserException $err) {
        cs77_api_json(["ok" => false, "error" => "Could not create the account."], 400);
    }
    try {
        $wif = cs77_api_decrypt_active($config["active_key"]);
    } catch (Throwable $err) {
        error_log("[cs77 join] creator key could not be opened");
        cs77_api_json(["ok" => false, "error" => "Account creation is paused."], 503);
    }
    try {
        cs77_api_with_lock(true, static function () use ($config, $auth, $name, $owner, $active, $posting, $memo, $wif): void {
            cs77_api_rotate($config["log_max_bytes"]);
            $counts = cs77_api_counts(cs77_api_read_log(), $auth);
            if ($counts["daily"] >= $config["daily_limit"]) {
                throw new HiveUserException("Account creation is full for today.");
            }
            if ($counts["identity"] >= $config["identity_limit"]) {
                throw new HiveUserException("This sign-in has already created 3 accounts.");
            }
            hive_create_account($config["creator"], $name, $owner, $active, $posting, $memo, $wif);
            try {
                cs77_api_append_log($auth, $name);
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
