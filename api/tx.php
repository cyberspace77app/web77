<?php
/**
 * Creates one Hive account with @cyberspace77's active key.
 * Bytes match js/tx.js: HIVE is serialized as STEEM, and the digest is
 * SHA-256 of the chain id plus the transaction without signatures.
 * Needs PHP 8, ext-hash, curl, openssl, and gmp or bcmath.
 */

declare(strict_types=1);

if (PHP_SAPI !== "cli") {
    $txSelf = realpath(__FILE__);
    $txScript = realpath((string)($_SERVER["SCRIPT_FILENAME"] ?? ""));
    if ($txSelf !== false && $txSelf === $txScript) {
        http_response_code(403);
        exit;
    }
}

require_once __DIR__ . "/vendor/autoload.php";
require_once __DIR__ . "/common.php";

const HIVE_CHAIN_ID = "beeab0de00000000000000000000000000000000000000000000000000000000";
const HIVE_TX_EXPIRATION_SEC = 300;
const HIVE_NODES = [
    "https://api.hive.blog",
    "https://api.openhive.network",
    "https://api.c0ff33a.uk",
    "https://api.deathwing.me",
    "https://rpc.mahdiyari.info",
    "https://api.syncad.com",
    "https://techcoderx.com",
];

final class HiveUserException extends RuntimeException
{
}

final class HiveTransportException extends RuntimeException
{
}

final class HiveDuplicateException extends RuntimeException
{
}

function tx_u16(int $n): string
{
    return pack("v", $n & 0xffff);
}

function tx_u32(int $n): string
{
    return pack("V", $n & 0xffffffff);
}

function tx_i64(int $n): string
{
    if ($n < 0) {
        throw new InvalidArgumentException("amount");
    }
    $lo = $n & 0xffffffff;
    $hi = ($n >> 32) & 0xffffffff;
    return pack("V2", $lo, $hi);
}

function tx_varint(int $n): string
{
    if ($n < 0) {
        throw new InvalidArgumentException("varint");
    }
    $out = "";
    while ($n >= 0x80) {
        $out .= chr(($n & 0x7f) | 0x80);
        $n >>= 7;
    }
    return $out . chr($n);
}

function tx_str(string $value): string
{
    return tx_varint(strlen($value)) . $value;
}

function tx_b58_decode(string $text): string
{
    $alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    if ($text === "" || strspn($text, $alphabet) !== strlen($text)) {
        throw new InvalidArgumentException("b58");
    }
    $zeros = strspn($text, "1");
    if (function_exists("gmp_init")) {
        $n = gmp_init(0);
        $length = strlen($text);
        for ($i = 0; $i < $length; $i++) {
            $n = gmp_add(gmp_mul($n, 58), strpos($alphabet, $text[$i]));
        }
        $bin = "";
        while (gmp_cmp($n, 0) > 0) {
            $bin = chr((int)gmp_strval(gmp_mod($n, 256))) . $bin;
            $n = gmp_div_q($n, 256);
        }
        return str_repeat("\0", $zeros) . $bin;
    }
    if (!function_exists("bcmul")) {
        throw new RuntimeException("math");
    }
    $n = "0";
    $length = strlen($text);
    for ($i = 0; $i < $length; $i++) {
        $n = bcadd(bcmul($n, "58", 0), (string)strpos($alphabet, $text[$i]), 0);
    }
    $bin = "";
    while (bccomp($n, "0") > 0) {
        $bin = chr((int)bcmod($n, "256")) . $bin;
        $n = bcdiv($n, "256", 0);
    }
    return str_repeat("\0", $zeros) . $bin;
}

function tx_curve()
{
    static $curve = null;
    if ($curve === null) {
        $curve = (new Elliptic\EC("secp256k1"))->curve;
    }
    return $curve;
}

function tx_pubkey_on_curve(string $key): bool
{
    if (strlen($key) !== 33) {
        return false;
    }
    $prime = hex2bin("fffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2f");
    if (!is_string($prime) || substr($key, 1) >= $prime) {
        return false;
    }
    try {
        $point = tx_curve()->decodePoint(bin2hex($key), "hex");
        return $point->validate() && !$point->isInfinity();
    } catch (Throwable $err) {
        return false;
    }
}

function tx_pubkey_bytes(string $encoded): string
{
    if (!preg_match("/^STM[1-9A-HJ-NP-Za-km-z]{40,60}$/D", $encoded)) {
        throw new HiveUserException("Could not create the account.");
    }
    try {
        $raw = tx_b58_decode(substr($encoded, 3));
    } catch (InvalidArgumentException $err) {
        throw new HiveUserException("Could not create the account.");
    }
    if (strlen($raw) !== 37) {
        throw new HiveUserException("Could not create the account.");
    }
    $key = substr($raw, 0, 33);
    $check = substr($raw, 33, 4);
    $expect = substr(hash("ripemd160", $key, true), 0, 4);
    $prefix = ord($key[0]);
    if (!hash_equals($expect, $check) || ($prefix !== 2 && $prefix !== 3) || !tx_pubkey_on_curve($key)) {
        throw new HiveUserException("Could not create the account.");
    }
    return $key;
}

function tx_authority(string $encoded): string
{
    return tx_u32(1) . tx_varint(0) . tx_varint(1) . tx_pubkey_bytes($encoded) . tx_u16(1);
}

function tx_fee_string($fee): string
{
    if (is_string($fee) && preg_match("/^(\\d+)\\.(\\d{3}) HIVE$/D", trim($fee), $match)) {
        return $match[1] . "." . $match[2] . " HIVE";
    }
    if (!is_array($fee) || !isset($fee["amount"]) || !preg_match("/^\\d+$/D", (string)$fee["amount"])) {
        return "";
    }
    $precision = isset($fee["precision"]) ? (int)$fee["precision"] : 3;
    if ($precision !== 3) {
        return "";
    }
    $amount = (string)$fee["amount"];
    $whole = strlen($amount) > 3 ? substr($amount, 0, -3) : "0";
    $fraction = substr(str_pad($amount, 3, "0", STR_PAD_LEFT), -3);
    return $whole . "." . $fraction . " HIVE";
}

function tx_milli(string $asset): ?int
{
    if (!preg_match("/^(\\d+)\\.(\\d{3}) HIVE$/D", $asset, $match)) {
        return null;
    }
    if (strlen($match[1]) > 15) {
        return null;
    }
    return ((int)$match[1]) * 1000 + (int)$match[2];
}

function tx_asset(string $fee): string
{
    $milli = tx_milli($fee);
    if ($milli === null) {
        throw new HiveUserException("Could not create the account.");
    }
    return tx_i64($milli) . chr(3) . "STEEM" . "\0\0";
}

function tx_wif_secret(string $wif): string
{
    try {
        $decoded = tx_b58_decode(trim($wif));
    } catch (InvalidArgumentException $err) {
        throw new RuntimeException("key");
    }
    if (strlen($decoded) < 37 || $decoded[0] !== "\x80") {
        throw new RuntimeException("key");
    }
    $payload = substr($decoded, 0, -4);
    $check = substr($decoded, -4);
    $expect = substr(hash("sha256", hash("sha256", $payload, true), true), 0, 4);
    if (!hash_equals($expect, $check) || strlen($payload) !== 33) {
        throw new RuntimeException("key");
    }
    return substr($payload, 1);
}

function tx_chain_message($error): string
{
    if (is_string($error)) {
        return $error;
    }
    if (is_array($error)) {
        $message = $error["message"] ?? "";
        if (is_string($message) && $message !== "") {
            return $message;
        }
    }
    return "chain";
}

function tx_public_chain_error(string $message): string
{
    $lower = strtolower($message);
    if (
        str_contains($lower, "already exist")
        || str_contains($lower, "already been taken")
        || (str_contains($lower, "account") && str_contains($lower, "exist"))
    ) {
        return "The username is already taken.";
    }
    return "Could not create the account.";
}

function tx_rpc_once(string $node, string $method, array $params, int $timeout = 8, int $connect = 3)
{
    $payload = json_encode([
        "jsonrpc" => "2.0",
        "method" => $method,
        "params" => $params,
        "id" => 1,
    ]);
    if (!is_string($payload)) {
        throw new HiveTransportException("rpc");
    }
    try {
        $response = cs77_api_http($node, "POST", $payload, [
            "Content-Type: application/json",
            "Accept: application/json",
        ], $timeout, $connect);
    } catch (RuntimeException $err) {
        throw new HiveTransportException("rpc");
    }
    $data = json_decode($response["body"], true);
    if (!is_array($data)) {
        throw new HiveTransportException("rpc");
    }
    if (array_key_exists("error", $data)) {
        $message = tx_chain_message($data["error"]);
        if (stripos($message, "Duplicate transaction") !== false) {
            throw new HiveDuplicateException("duplicate");
        }
        $safe = preg_replace("/\\s+/", " ", $message) ?? "";
        error_log("[cs77 join] chain: " . substr($safe, 0, 300));
        throw new HiveUserException(tx_public_chain_error($message));
    }
    if ($response["status"] >= 400 || $response["status"] === 0) {
        throw new HiveTransportException("rpc");
    }
    return $data["result"] ?? null;
}

function tx_rpc(string $method, array $params, bool $broadcast = false, bool $fast = false)
{
    $last = null;
    $nodes = $fast ? array_slice(HIVE_NODES, 0, 2) : array_slice(HIVE_NODES, 0, 3);
    $timeout = $fast ? 4 : 8;
    $connect = $fast ? 2 : 3;
    foreach ($nodes as $node) {
        try {
            return tx_rpc_once($node, $method, $params, $timeout, $connect);
        } catch (HiveDuplicateException $err) {
            throw $err;
        } catch (HiveUserException $err) {
            if ($broadcast) {
                throw $err;
            }
            $last = $err;
        } catch (HiveTransportException $err) {
            $last = $err;
        }
    }
    if ($last instanceof HiveUserException) {
        throw $last;
    }
    throw $last ?? new HiveTransportException("rpc");
}

function tx_account(string $name, bool $fast = false): ?array
{
    $rows = tx_rpc("condenser_api.get_accounts", [[$name]], false, $fast);
    if (!is_array($rows)) {
        return null;
    }
    foreach ($rows as $row) {
        if (is_array($row) && strtolower((string)($row["name"] ?? "")) === $name) {
            return $row;
        }
    }
    return null;
}

function tx_creator_choice(string $creator, bool $fast = false): array
{
    $account = tx_account($creator, $fast);
    if ($account === null) {
        return ["ready" => false];
    }
    $tokens = (int)($account["pending_claimed_accounts"] ?? 0);
    if ($tokens >= 1) {
        return ["ready" => true, "mode" => "token", "fee" => ""];
    }
    $props = tx_rpc("condenser_api.get_chain_properties", [], false, $fast);
    $fee = tx_fee_string(is_array($props) ? ($props["account_creation_fee"] ?? "") : "");
    $balance = tx_fee_string((string)($account["balance"] ?? ""));
    $feeMilli = tx_milli($fee);
    $balanceMilli = tx_milli($balance);
    if ($feeMilli === null || $feeMilli < 1 || $balanceMilli === null || $balanceMilli < $feeMilli) {
        return ["ready" => false];
    }
    return ["ready" => true, "mode" => "fee", "fee" => $fee];
}

function tx_sign(string $digest, string $secret): string
{
    $hex = bin2hex($secret);
    try {
        $ec = new Elliptic\EC("secp256k1");
        $pair = $ec->keyFromPrivate($hex, "hex");
        for ($attempt = 0; $attempt < 8; $attempt++) {
            $pers = $attempt === 0 ? "" : chr($attempt);
            $signature = $pair->sign($digest, ["canonical" => true, "pers" => $pers]);
            $recovery = $signature->recoveryParam;
            if (is_numeric($recovery)) {
                $recovery = (int)$recovery;
            }
            if (!is_int($recovery) || $recovery < 0 || $recovery > 3) {
                continue;
            }
            $r = strtolower(str_pad($signature->r->toString(16), 64, "0", STR_PAD_LEFT));
            $s = strtolower(str_pad($signature->s->toString(16), 64, "0", STR_PAD_LEFT));
            if (strlen($r) !== 64 || strlen($s) !== 64) {
                continue;
            }
            $rbin = hex2bin($r);
            $sbin = hex2bin($s);
            if (!is_string($rbin) || !is_string($sbin)) {
                continue;
            }
            if ((ord($rbin[0]) & 0x80) !== 0 || (ord($sbin[0]) & 0x80) !== 0) {
                continue;
            }
            if ($rbin[0] === "\0" || $sbin[0] === "\0") {
                continue;
            }
            return bin2hex(chr($recovery + 31) . $rbin . $sbin);
        }
    } finally {
        $hex = str_repeat("0", strlen($hex));
        unset($pair, $ec);
    }
    error_log("[cs77 join] signature was not canonical");
    throw new HiveUserException("Could not create the account.");
}

function tx_operation_bytes(string $mode, string $creator, string $name, string $owner, string $active, string $posting, string $memo, string $fee): string
{
    $keys = tx_authority($owner) . tx_authority($active) . tx_authority($posting) . tx_pubkey_bytes($memo) . tx_str("");
    if ($mode === "token") {
        return tx_varint(23) . tx_str($creator) . tx_str($name) . $keys . tx_varint(0);
    }
    return tx_varint(9) . tx_asset($fee) . tx_str($creator) . tx_str($name) . $keys;
}

function tx_operation_json(string $mode, string $creator, string $name, string $owner, string $active, string $posting, string $memo, string $fee): array
{
    $body = [
        "creator" => $creator,
        "new_account_name" => $name,
        "owner" => ["weight_threshold" => 1, "account_auths" => [], "key_auths" => [[$owner, 1]]],
        "active" => ["weight_threshold" => 1, "account_auths" => [], "key_auths" => [[$active, 1]]],
        "posting" => ["weight_threshold" => 1, "account_auths" => [], "key_auths" => [[$posting, 1]]],
        "memo_key" => $memo,
        "json_metadata" => "",
    ];
    if ($mode === "token") {
        $body["extensions"] = [];
        return ["create_claimed_account", $body];
    }
    return ["account_create", ["fee" => $fee] + $body];
}

function tx_ref_prefix(string $blockId): int
{
    $raw = hex2bin(substr($blockId, 8, 8));
    if (!is_string($raw) || strlen($raw) !== 4) {
        throw new HiveTransportException("rpc");
    }
    $unpacked = unpack("V", $raw);
    if (!is_array($unpacked) || !isset($unpacked[1])) {
        throw new HiveTransportException("rpc");
    }
    $prefix = (int)$unpacked[1];
    if ($prefix < 0) {
        $prefix += 4294967296;
    }
    return $prefix;
}

function tx_expiration(array $props): array
{
    $stamp = (string)($props["time"] ?? "");
    if (!preg_match("/^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}$/D", $stamp)) {
        throw new HiveTransportException("rpc");
    }
    $head = strtotime($stamp . " UTC");
    if ($head === false) {
        throw new HiveTransportException("rpc");
    }
    $expiration = $head + HIVE_TX_EXPIRATION_SEC;
    return [$expiration, gmdate("Y-m-d\\TH:i:s", $expiration)];
}

function tx_create_account(string $creator, string $name, string $owner, string $active, string $posting, string $memo, string $wif): void
{
    if (!cs77_api_join_name_ok($name)) {
        throw new HiveUserException("The username is not correct.");
    }
    if (tx_account($name) !== null) {
        throw new HiveUserException("The username is already taken.");
    }
    $choice = tx_creator_choice($creator);
    if (empty($choice["ready"])) {
        throw new HiveUserException("Account creation is paused.");
    }
    $props = tx_rpc("condenser_api.get_dynamic_global_properties", []);
    if (!is_array($props)) {
        throw new HiveTransportException("rpc");
    }
    $blockId = strtolower((string)($props["head_block_id"] ?? ""));
    $blockNum = (int)($props["head_block_number"] ?? 0);
    if (!preg_match("/^[0-9a-f]{40}$/D", $blockId) || $blockNum < 1) {
        throw new HiveTransportException("rpc");
    }
    $refNum = $blockNum & 0xffff;
    $prefix = tx_ref_prefix($blockId);
    [$expiration, $expirationText] = tx_expiration($props);
    $mode = (string)$choice["mode"];
    $fee = (string)$choice["fee"];
    $operation = tx_operation_bytes($mode, $creator, $name, $owner, $active, $posting, $memo, $fee);
    $txBytes = tx_u16($refNum) . tx_u32($prefix) . tx_u32($expiration) . tx_varint(1) . $operation . tx_varint(0);
    $chain = hex2bin(HIVE_CHAIN_ID);
    if (!is_string($chain)) {
        throw new RuntimeException("chain");
    }
    $digest = bin2hex(hash("sha256", $chain . $txBytes, true));
    try {
        $secret = tx_wif_secret($wif);
    } catch (RuntimeException $err) {
        $wif = str_repeat("\0", strlen($wif));
        error_log("[cs77 join] creator key was not a Hive active key");
        throw new HiveUserException("Account creation is paused.");
    }
    try {
        $signature = tx_sign($digest, $secret);
    } finally {
        $secret = str_repeat("\0", strlen($secret));
        $wif = str_repeat("\0", strlen($wif));
    }
    $transaction = [
        "ref_block_num" => $refNum,
        "ref_block_prefix" => $prefix,
        "expiration" => $expirationText,
        "operations" => [tx_operation_json($mode, $creator, $name, $owner, $active, $posting, $memo, $fee)],
        "extensions" => [],
        "signatures" => [$signature],
    ];
    try {
        tx_rpc("condenser_api.broadcast_transaction", [$transaction], true);
    } catch (HiveDuplicateException $err) {
        return;
    }
}
