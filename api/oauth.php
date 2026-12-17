<?php
/**
 * Starts and finishes X, Google, and Microsoft sign-in for /join.
 * The session cookie is the only proof the browser later sends.
 */

declare(strict_types=1);

ini_set("display_errors", "0");

require_once __DIR__ . "/common.php";

header("Cache-Control: no-store");
header("X-Content-Type-Options: nosniff");

$provider = (string)($_GET["provider"] ?? "");
if (!in_array($provider, CS77_API_METHODS, true)) {
    cs77_api_oauth_fail("failed");
}
if (cs77_api_provider($provider) === null) {
    cs77_api_oauth_fail("unconfigured");
}

cs77_api_session();
$code = (string)($_GET["code"] ?? "");
if ($code === "") {
    if (isset($_GET["error"])) {
        cs77_api_oauth_fail("failed");
    }
    cs77_api_oauth_start($provider);
}
cs77_api_oauth_finish($provider, $code);

function cs77_api_oauth_fail(string $reason): void
{
    if (session_status() === PHP_SESSION_ACTIVE) {
        unset($_SESSION["oauth"]);
    }
    header("Location: /join?auth=" . rawurlencode($reason), true, 302);
    exit;
}

function cs77_api_redirect_uri(string $provider): string
{
    return cs77_api_origin() . "/api/oauth.php?provider=" . rawurlencode($provider);
}

function cs77_api_oauth_start(string $provider): void
{
    $client = cs77_api_provider($provider);
    if ($client === null) {
        cs77_api_oauth_fail("unconfigured");
    }
    $state = bin2hex(random_bytes(16));
    $verifier = "";
    if ($provider === "x") {
        $verifier = rtrim(strtr(base64_encode(random_bytes(32)), "+/", "-_"), "=");
    }
    $_SESSION["oauth"] = [
        "provider" => $provider,
        "state" => $state,
        "verifier" => $verifier,
        "at" => time(),
    ];
    $redirect = cs77_api_redirect_uri($provider);
    if ($provider === "google") {
        $url = "https://accounts.google.com/o/oauth2/v2/auth?" . http_build_query([
            "client_id" => $client["id"],
            "redirect_uri" => $redirect,
            "response_type" => "code",
            "scope" => "openid email",
            "state" => $state,
            "prompt" => "select_account",
        ], "", "&", PHP_QUERY_RFC3986);
    } elseif ($provider === "microsoft") {
        $url = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize?" . http_build_query([
            "client_id" => $client["id"],
            "redirect_uri" => $redirect,
            "response_type" => "code",
            "scope" => "openid email profile",
            "state" => $state,
            "prompt" => "select_account",
        ], "", "&", PHP_QUERY_RFC3986);
    } else {
        $challenge = rtrim(strtr(base64_encode(hash("sha256", $verifier, true)), "+/", "-_"), "=");
        $url = "https://twitter.com/i/oauth2/authorize?" . http_build_query([
            "response_type" => "code",
            "client_id" => $client["id"],
            "redirect_uri" => $redirect,
            "scope" => "tweet.read users.read",
            "state" => $state,
            "code_challenge" => $challenge,
            "code_challenge_method" => "S256",
        ], "", "&", PHP_QUERY_RFC3986);
    }
    header("Location: " . $url, true, 302);
    exit;
}

function cs77_api_oauth_pending(string $provider): array
{
    $pending = $_SESSION["oauth"] ?? null;
    $state = (string)($_GET["state"] ?? "");
    if (!is_array($pending) || (string)($pending["provider"] ?? "") !== $provider) {
        cs77_api_oauth_fail("failed");
    }
    $saved = (string)($pending["state"] ?? "");
    $at = (int)($pending["at"] ?? 0);
    if ($saved === "" || $state === "" || !hash_equals($saved, $state) || $at < time() - 600) {
        cs77_api_oauth_fail("failed");
    }
    return $pending;
}

function cs77_api_token(string $url, string $body, array $headers): string
{
    try {
        $response = cs77_api_http($url, "POST", $body, $headers);
    } catch (Throwable $err) {
        error_log("[cs77 join] sign-in token request failed");
        cs77_api_oauth_fail("failed");
    }
    $data = json_decode($response["body"], true);
    $token = is_array($data) ? (string)($data["access_token"] ?? "") : "";
    if ($response["status"] !== 200 || !preg_match("/^[A-Za-z0-9._~+\\/=-]{20,4096}$/", $token)) {
        error_log("[cs77 join] sign-in did not return a token");
        cs77_api_oauth_fail("failed");
    }
    return $token;
}

function cs77_api_userinfo(string $url, string $token): array
{
    try {
        $response = cs77_api_http($url, "GET", null, [
            "Authorization: Bearer " . $token,
            "Accept: application/json",
        ]);
    } catch (Throwable $err) {
        error_log("[cs77 join] sign-in profile request failed");
        cs77_api_oauth_fail("failed");
    }
    $data = json_decode($response["body"], true);
    if ($response["status"] !== 200 || !is_array($data)) {
        error_log("[cs77 join] sign-in profile was refused");
        cs77_api_oauth_fail("failed");
    }
    return $data;
}

function cs77_api_oauth_finish(string $provider, string $code): void
{
    if (strlen($code) < 8 || strlen($code) > 2048 || preg_match("/[\\r\\n\\s]/", $code)) {
        cs77_api_oauth_fail("failed");
    }
    $pending = cs77_api_oauth_pending($provider);
    $client = cs77_api_provider($provider);
    if ($client === null) {
        cs77_api_oauth_fail("unconfigured");
    }
    $redirect = cs77_api_redirect_uri($provider);
    $form = [
        "grant_type" => "authorization_code",
        "code" => $code,
        "redirect_uri" => $redirect,
    ];
    $headers = ["Content-Type: application/x-www-form-urlencoded", "Accept: application/json"];
    if ($provider === "x") {
        $form["code_verifier"] = (string)($pending["verifier"] ?? "");
        $form["client_id"] = $client["id"];
        $basic = base64_encode(rawurlencode($client["id"]) . ":" . rawurlencode($client["secret"]));
        $headers[] = "Authorization: Basic " . $basic;
    } else {
        $form["client_id"] = $client["id"];
        $form["client_secret"] = $client["secret"];
    }
    $body = http_build_query($form, "", "&", PHP_QUERY_RFC3986);
    if ($provider === "google") {
        $token = cs77_api_token("https://oauth2.googleapis.com/token", $body, $headers);
        $info = cs77_api_userinfo("https://openidconnect.googleapis.com/v1/userinfo", $token);
        $subject = (string)($info["sub"] ?? "");
        $email = "-";
        if (!empty($info["email_verified"]) && is_string($info["email"] ?? null)) {
            $email = cs77_api_email($info["email"]);
        }
    } elseif ($provider === "microsoft") {
        $token = cs77_api_token("https://login.microsoftonline.com/common/oauth2/v2.0/token", $body, $headers);
        $info = cs77_api_userinfo("https://graph.microsoft.com/oidc/userinfo", $token);
        $subject = (string)($info["sub"] ?? "");
        $email = "-";
        foreach (["email", "preferred_username"] as $field) {
            if (is_string($info[$field] ?? null)) {
                $email = cs77_api_email($info[$field]);
                if ($email !== "-") {
                    break;
                }
            }
        }
    } else {
        $token = cs77_api_token("https://api.twitter.com/2/oauth2/token", $body, $headers);
        $info = cs77_api_userinfo("https://api.twitter.com/2/users/me", $token);
        $data = is_array($info["data"] ?? null) ? $info["data"] : [];
        $subject = (string)($data["id"] ?? "");
        $email = is_string($data["confirmed_email"] ?? null) ? cs77_api_email($data["confirmed_email"]) : "-";
    }
    if (!cs77_api_subject_ok($subject)) {
        error_log("[cs77 join] sign-in subject was not usable");
        cs77_api_oauth_fail("failed");
    }
    cs77_api_login($provider, $subject, $email);
    header("Location: /join", true, 302);
    exit;
}
