/**
 * Hive Bridge JSON-RPC client with public-node failover.
 */
(function (global) {
  "use strict";

  const RPC_TIMEOUT_MS = 45000;
  const NODE_TEST_TIMEOUT_MS = 12000;
  const PAGE_SIZE = 20;
  const NODE_STORAGE_KEY = "cs77_hive_node";
  const AUTO_SWITCH_KEY = "cs77_hive_auto_switch";
  const CUSTOM_NODES_KEY = "cs77_hive_custom_nodes";
  const CUSTOM_NODE_LIMIT = 8;
  // First visit with no stored node picks one public node and saves it.
  // Later loads keep that node. About one reload in 21 moves to another public node.
  const NODE_SWITCH_ROLL = 21;

  // Hive public nodes
  const HIVE_NODES = [
    "https://api.hive.blog",
    "https://api.openhive.network",
    "https://api.c0ff33a.uk",
    "https://api.deathwing.me",
    "https://rpc.mahdiyari.info",
    "https://api.syncad.com",
    "https://techcoderx.com",
  ];
  
  function parseNodeInput(input) {
    const raw = String(input || "").trim();
    if (!raw) return { url: "", error: "Enter a Hive API server." };
    let withScheme = raw;
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(withScheme)) withScheme = "https://" + withScheme;
    let parsed;
    try {
      parsed = new URL(withScheme);
    } catch {
      return { url: "", error: "Enter a Hive API address, like https://api.hive.blog." };
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return { url: "", error: "Use an http or https address." };
    }
    if (parsed.username || parsed.password) {
      return { url: "", error: "Leave the username and password off the address." };
    }
    if (!parsed.hostname) {
      return { url: "", error: "Enter a Hive API address, like https://api.hive.blog." };
    }
    parsed.hash = "";
    parsed.search = "";
    return { url: parsed.toString().replace(/\/+$/, ""), error: "" };
  }

  function readCustomNodes() {
    try {
      const raw = localStorage.getItem(CUSTOM_NODES_KEY);
      const list = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(list)) return [];
      const seen = new Set(HIVE_NODES);
      const out = [];
      for (let i = 0; i < list.length; i++) {
        const parsed = parseNodeInput(list[i]);
        if (!parsed.url || seen.has(parsed.url)) continue;
        seen.add(parsed.url);
        out.push(parsed.url);
      }
      return out;
    } catch {
      return [];
    }
  }

  function writeCustomNodes(list) {
    try {
      localStorage.setItem(CUSTOM_NODES_KEY, JSON.stringify(list));
    } catch {
      /* private mode / quota */
    }
  }

  function readStoredNode() {
    let raw = "";
    try {
      raw = localStorage.getItem(NODE_STORAGE_KEY) || "";
    } catch {
      return "";
    }
    const parsed = parseNodeInput(raw);
    if (!parsed.url) return "";
    if (HIVE_NODES.includes(parsed.url)) return parsed.url;
    const customs = readCustomNodes();
    if (!customs.includes(parsed.url)) {
      customs.push(parsed.url);
      writeCustomNodes(customs.slice(-CUSTOM_NODE_LIMIT));
    }
    return parsed.url;
  }

  function writeStoredNode(url) {
    try {
      localStorage.setItem(NODE_STORAGE_KEY, url);
    } catch {
      /* private mode / quota */
    }
  }

  function readAutoSwitch() {
    try {
      return localStorage.getItem(AUTO_SWITCH_KEY) !== "0";
    } catch {
      return true;
    }
  }

  function setAutoSwitch(on) {
    try {
      localStorage.setItem(AUTO_SWITCH_KEY, on ? "1" : "0");
    } catch {
      /* private mode / quota */
    }
  }

  function pickPublicNode(except) {
    const pool = [];
    for (let i = 0; i < HIVE_NODES.length; i++) {
      if (HIVE_NODES[i] !== except) pool.push(HIVE_NODES[i]);
    }
    if (!pool.length) return HIVE_NODES[0] || "";
    return pool[Math.floor(Math.random() * pool.length)];
  }

  let activeNode = readStoredNode();

  // Dice once per full load when a node is already saved.
  // A hit leaves the current node for another public one.
  function rollAnotherNode() {
    if (!readAutoSwitch()) return;
    if (!(Math.random() < 1 / NODE_SWITCH_ROLL)) return;
    const next = pickPublicNode(activeNode);
    if (!next || next === activeNode) return;
    activeNode = next;
    writeStoredNode(activeNode);
  }

  if (!activeNode) {
    activeNode = pickPublicNode();
    writeStoredNode(activeNode);
  } else {
    rollAnotherNode();
  }

  function getKnownNodes() {
    return HIVE_NODES.concat(readCustomNodes());
  }

  function setActiveNode(url) {
    const parsed = parseNodeInput(url);
    if (!parsed.url) return false;
    if (!HIVE_NODES.includes(parsed.url) && !readCustomNodes().includes(parsed.url)) {
      return false;
    }
    activeNode = parsed.url;
    writeStoredNode(parsed.url);
    return true;
  }

  function saveCustomNode(url) {
    const parsed = parseNodeInput(url);
    if (!parsed.url) return false;
    if (!HIVE_NODES.includes(parsed.url)) {
      const customs = readCustomNodes().filter((item) => item !== parsed.url);
      customs.push(parsed.url);
      writeCustomNodes(customs.slice(-CUSTOM_NODE_LIMIT));
    }
    return setActiveNode(parsed.url);
  }

  function getCustomNodes() {
    return readCustomNodes();
  }

  function addCustomNode(url) {
    const parsed = parseNodeInput(url);
    if (!parsed.url || HIVE_NODES.includes(parsed.url)) return false;
    const customs = readCustomNodes();
    if (customs.includes(parsed.url) || customs.length >= CUSTOM_NODE_LIMIT) return false;
    customs.push(parsed.url);
    writeCustomNodes(customs);
    return true;
  }

  function removeCustomNode(url) {
    const parsed = parseNodeInput(url);
    if (!parsed.url) return false;
    const customs = readCustomNodes();
    if (!customs.includes(parsed.url)) return false;
    writeCustomNodes(customs.filter((item) => item !== parsed.url));
    if (activeNode === parsed.url) {
      activeNode = HIVE_NODES[0];
      writeStoredNode(activeNode);
    }
    return true;
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  function nodeList() {
    if (!readAutoSwitch()) return [activeNode];
    return [...new Set([activeNode, ...HIVE_NODES])];
  }

  function rememberNode(url) {
    if (!url || url === activeNode) return;
    activeNode = url;
    writeStoredNode(url);
    try {
      window.dispatchEvent(new CustomEvent("cs77-node-change"));
    } catch {
      /* no window */
    }
  }

  function isNetworkError(err) {
    const msg = (err && err.message) || String(err);
    return (
      err instanceof TypeError ||
      /failed to fetch|networkerror|load failed|network request failed/i.test(msg)
    );
  }

  function isRetryableRpcError(err) {
    const msg = (err && err.message) || String(err);
    return (
      isNetworkError(err) ||
      /timed out|HTTP 5\d\d|HTTP 429|HTTP 408|HTTP 400|ECONN|ENOTFOUND|fetch/i.test(msg)
    );
  }

  function hostname(url) {
    try {
      return new URL(url).hostname;
    } catch {
      return url;
    }
  }

  // JSON.stringify cannot carry a uint64. Wallet history sets bit 63.
  function rpcBody(value) {
    return JSON.stringify(value, function (_key, item) {
      if (typeof item === "bigint") return "UINT64:" + item.toString();
      return item;
    }).replace(/"UINT64:(-?\d+)"/g, "$1");
  }

  // JSON.parse rounds integers past 2^53. RC mana and curve coefficients need the exact digits.
  function parseHiveJson(text) {
    const quoted = String(text).replace(/([:\[,]\s*)(-?\d{16,})(?=\s*[,}\]])/g, '$1"$2"');
    return JSON.parse(quoted);
  }

  async function hiveRpcOnce(node, method, params, timeoutMs, preserveBig) {
    const timeout = Math.max(1000, timeoutMs || RPC_TIMEOUT_MS);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    const payload = { jsonrpc: "2.0", method, params, id: 1 };

    try {
      const res = await fetch(node, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: rpcBody(payload),
        signal: controller.signal,
        mode: "cors",
        cache: "no-store",
      });

      const text = await res.text();
      let data = null;
      try {
        data = text ? (preserveBig ? parseHiveJson(text) : JSON.parse(text)) : null;
      } catch {
        /* non-JSON */
      }

      if (!res.ok) {
        const detail =
          (data && data.error && (data.error.message || JSON.stringify(data.error))) ||
          text.slice(0, 200) ||
          res.statusText ||
          "Bad Request";
        throw new Error(`Node HTTP ${res.status}: ${detail}`);
      }
      if (!data) throw new Error("Empty or invalid JSON from node");
      if (data.error) {
        throw new Error(data.error.message || JSON.stringify(data.error));
      }
      return data.result;
    } catch (err) {
      if (err && err.name === "AbortError") {
        throw new Error(`Request timed out after ${Math.round(timeout / 1000)}s`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  function friendlyNodeError(err) {
    const msg = (err && err.message) || String(err);
    if (/failed to fetch|networkerror|load failed|network request failed/i.test(msg)) {
      return "The browser could not reach that server. It may be offline, or it may be blocking this site.";
    }
    if (/timed out/i.test(msg)) return "That server did not answer in time.";
    return msg;
  }

  async function testNode(url) {
    const parsed = parseNodeInput(url);
    if (!parsed.url) throw new Error(parsed.error);
    let props;
    try {
      props = await hiveRpcOnce(
        parsed.url,
        "condenser_api.get_dynamic_global_properties",
        [],
        NODE_TEST_TIMEOUT_MS
      );
    } catch (err) {
      throw new Error(friendlyNodeError(err));
    }
    const head = Number(props && props.head_block_number);
    if (!Number.isFinite(head) || head < 1) {
      throw new Error("That server did not answer as a Hive API.");
    }
    try {
      const posts = await hiveRpcOnce(
        parsed.url,
        "bridge.get_ranked_posts",
        { sort: "created", tag: "", limit: 1, observer: "" },
        NODE_TEST_TIMEOUT_MS
      );
      if (!Array.isArray(posts)) {
        throw new Error("That server does not support the Hive bridge API.");
      }
    } catch (err) {
      if (err && err.message === "That server does not support the Hive bridge API.") throw err;
      throw new Error("That server does not support the Hive bridge API.");
    }
    return parsed.url;
  }

  async function hiveRpc(method, params, preserveBig) {
    const nodes = nodeList();
    const started = activeNode;
    let lastErr;

    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      try {
        const result = await hiveRpcOnce(node, method, params, undefined, preserveBig);
        // An older call must not pull the app back onto a node it already left.
        if (node !== started && activeNode === started) rememberNode(node);
        return result;
      } catch (err) {
        lastErr = err;
        if (!isRetryableRpcError(err) || i === nodes.length - 1) {
          if (isNetworkError(err)) {
            throw new Error(
              `Failed to reach ${hostname(node)}. ` +
                (location.protocol === "file:"
                  ? "This browser blocked the Hive API from a local file page."
                  : "A Hive API node is unreachable.")
            );
          }
          throw err;
        }
        await sleep(120);
      }
    }

    throw lastErr || new Error("All Hive API nodes failed.");
  }

  function getActiveNode() {
    return activeNode;
  }

  async function getRankedPosts({ sort, tag, limit, startAuthor, startPermlink, observer }) {
    if (sort == "latest") sort="created";
    const params = {
      sort: sort || "created",
      tag: tag || "",
      limit: Math.min(Math.max(limit || PAGE_SIZE, 1), PAGE_SIZE),
      observer: observer || "",
    };
    if (startAuthor && startPermlink) {
      params.start_author = startAuthor;
      params.start_permlink = startPermlink;
    }
    const result = await hiveRpc("bridge.get_ranked_posts", params);
    return Array.isArray(result) ? result : [];
  }

  async function getDiscussion(author, permlink, observer) {
    const result = await hiveRpc("bridge.get_discussion", {
      author,
      permlink,
      observer: observer || "",
    });
    return result && typeof result === "object" ? result : {};
  }

  async function getPost(author, permlink) {
    const a = accountName(author);
    const p = String(permlink || "").trim();
    if (!a || !p) return null;
    const result = await hiveRpc("bridge.get_post", {
      author: a,
      permlink: p,
      observer: "",
    });
    return result && typeof result === "object" ? result : null;
  }

  async function getAccountPosts({ account, sort, limit, startAuthor, startPermlink, observer }) {
    const params = {
      account,
      sort: sort || "posts",
      limit: Math.min(Math.max(limit || PAGE_SIZE, 1), PAGE_SIZE),
      observer: observer || "",
    };
    if (startAuthor && startPermlink) {
      params.start_author = startAuthor;
      params.start_permlink = startPermlink;
    }
    const result = await hiveRpc("bridge.get_account_posts", params);
    return Array.isArray(result) ? result : [];
  }

  async function getProfile(account, observer) {
    return hiveRpc("bridge.get_profile", {
      account,
      observer: observer || "",
    });
  }

  // Blog follows, alphabetical by account name. `start` is the last name already
  // shown. Current Hivemind starts after that name.
  async function getFollowPage(method, account, start, limit) {
    const name = accountName(account);
    if (!name) return [];
    const lim = Math.min(Math.max(Number(limit) || 100, 1), 1000);
    const from = accountName(start);
    const result = await hiveRpc(method, [name, from, "blog", lim]);
    return Array.isArray(result) ? result : [];
  }

  function getFollowers(account, start, limit) {
    return getFollowPage("condenser_api.get_followers", account, start, limit);
  }

  function getFollowing(account, start, limit) {
    return getFollowPage("condenser_api.get_following", account, start, limit);
  }

  function normalizeSubscription(row) {
    if (Array.isArray(row)) {
      return {
        name: String(row[0] || ""),
        title: String(row[1] || row[0] || ""),
        role: String(row[2] || ""),
      };
    }
    if (row && typeof row === "object") {
      return {
        name: String(row.name || row.id || ""),
        title: String(row.title || row.name || ""),
        role: String(row.role || ""),
      };
    }
    return { name: "", title: "", role: "" };
  }

  async function listAllSubscriptions(account) {
    const name = accountName(account);
    if (!name) return [];
    const result = await hiveRpc("bridge.list_all_subscriptions", { account: name });
    const list = Array.isArray(result) ? result : [];
    return list
      .map(normalizeSubscription)
      .filter((row) => /^hive-\d+$/i.test(row.name));
  }

  function isCommunityName(raw) {
    return /^hive-\d+$/i.test(String(raw || "").trim());
  }

  function normalizeCommunityAccount(raw) {
    const name = accountName(raw);
    return isCommunityName(name) ? name : "";
  }

  function normalizeSubscriber(row) {
    if (Array.isArray(row)) {
      return {
        name: String(row[0] || ""),
        role: String(row[1] || ""),
        title: String(row[2] || ""),
        created: String(row[3] || ""),
      };
    }
    if (row && typeof row === "object") {
      return {
        name: String(row.name || row.account || ""),
        role: String(row.role || ""),
        title: String(row.title || ""),
        created: String(row.created_at || row.created || ""),
      };
    }
    return { name: "", role: "", title: "", created: "" };
  }

  async function getCommunity(name, observer) {
    const id = normalizeCommunityAccount(name);
    if (!id) return null;
    const result = await hiveRpc("bridge.get_community", {
      name: id,
      observer: observer || "",
    });
    return result && typeof result === "object" ? result : null;
  }

  async function listSubscribers(community, last, limit) {
    const id = normalizeCommunityAccount(community);
    if (!id) return [];
    const params = {
      community: id,
      limit: Math.min(Math.max(limit || PAGE_SIZE, 1), 100),
    };
    if (last) params.last = last;
    const result = await hiveRpc("bridge.list_subscribers", params);
    const list = Array.isArray(result) ? result : [];
    return list.map(normalizeSubscriber).filter((row) => row.name);
  }

  // hive_roles rows, including members and muted accounts who never subscribed.
  // Guest (role_id 0) is omitted by Hivemind. A subscription cannot be created for someone else.
  async function listCommunityRoles(community, last, limit) {
    const id = normalizeCommunityAccount(community);
    if (!id) return [];
    const params = {
      community: id,
      limit: Math.min(Math.max(limit || PAGE_SIZE, 1), 100),
    };
    if (last) params.last = last;
    const result = await hiveRpc("bridge.list_community_roles", params);
    const list = Array.isArray(result) ? result : [];
    return list.map(normalizeSubscriber).filter((row) => row.name);
  }

  async function listCommunities({ last, limit, query, sort, observer } = {}) {
    const params = {
      limit: Math.min(Math.max(limit || PAGE_SIZE, 1), 100),
      sort: sort || "rank",
      observer: observer || "",
    };
    const q = String(query || "").trim();
    if (q) params.query = q;
    const lastName = String(last || "").trim();
    if (lastName) params.last = lastName;
    const result = await hiveRpc("bridge.list_communities", params);
    return Array.isArray(result) ? result : [];
  }

  function parseAsset(val) {
    if (typeof val === "number") return val;
    if (!val) return 0;
    const m = String(val).match(/-?[\d.]+/);
    return m ? Number(m[0]) : 0;
  }

  async function getAccounts(names) {
    const list = Array.isArray(names) ? names : [names];
    const result = await hiveRpc("condenser_api.get_accounts", [list]);
    return Array.isArray(result) ? result : [];
  }

  async function lookupAccounts(lowerBound, limit) {
    const name = accountName(lowerBound);
    if (!name) return [];
    const lim = Math.min(Math.max(limit || 20, 1), 100);
    const result = await hiveRpc("condenser_api.lookup_accounts", [name, lim]);
    return Array.isArray(result) ? result : [];
  }

  // Same alphabetical page as lookup_accounts, with the raw reputation score.
  async function listAccountReputations(lowerBound, limit) {
    const name = accountName(lowerBound);
    if (!name) return [];
    const lim = Math.min(Math.max(limit || 20, 1), 100);
    const result = await hiveRpc("condenser_api.get_account_reputations", [name, lim]);
    return Array.isArray(result) ? result : [];
  }

  async function getTrendingTags(startTag, limit) {
    const start = String(startTag || "");
    const lim = Math.min(Math.max(limit || 50, 1), 250);
    const result = await hiveRpc("condenser_api.get_trending_tags", [start, lim]);
    return Array.isArray(result) ? result : [];
  }

  async function getDynamicGlobalProperties() {
    return hiveRpc("condenser_api.get_dynamic_global_properties", []);
  }

  async function unreadNotifications(account, minScore) {
    const name = accountName(account);
    if (!name) return { unread: 0, lastread: "" };
    const result = await hiveRpc("bridge.unread_notifications", {
      account: name,
      min_score: minScore == null ? 0 : minScore,
    });
    if (!result || typeof result !== "object") return { unread: 0, lastread: "" };
    return {
      unread: Number(result.unread) || 0,
      lastread: result.lastread || "",
    };
  }

  async function accountNotifications(account, opts) {
    const name = accountName(account);
    if (!name) return [];
    const options = opts || {};
    const params = {
      account: name,
      limit: Math.min(Math.max(options.limit || 20, 1), 100),
      min_score: options.minScore == null ? 0 : options.minScore,
    };
    if (options.lastId) params.last_id = String(options.lastId);
    const result = await hiveRpc("bridge.account_notifications", params);
    return Array.isArray(result) ? result : [];
  }

  async function getActiveVotes(author, permlink) {
    const a = accountName(author);
    const p = String(permlink || "").trim();
    if (!a || !p) return [];
    const result = await hiveRpc("condenser_api.get_active_votes", [a, p]);
    return Array.isArray(result) ? result : [];
  }

  // Hivemind serves this list (same backend as bridge). bridge.get_reblogged_by is not registered.
  async function getRebloggedBy(author, permlink) {
    const a = accountName(author);
    const p = String(permlink || "").trim();
    if (!a || !p) return [];
    const result = await hiveRpc("condenser_api.get_reblogged_by", [a, p]);
    if (!Array.isArray(result)) return [];
    const out = [];
    const seen = new Set();
    for (let i = 0; i < result.length; i++) {
      const name = accountName(result[i]);
      if (!name || seen.has(name)) continue;
      seen.add(name);
      out.push(name);
    }
    return out;
  }

  async function getContent(author, permlink) {
    const a = accountName(author);
    const p = String(permlink || "").trim();
    if (!a || !p) return null;
    const result = await hiveRpc("condenser_api.get_content", [a, p]);
    return result && typeof result === "object" ? result : null;
  }

  async function getRewardFund() {
    return hiveRpc("condenser_api.get_reward_fund", ["post"]);
  }

  async function getMedianHistoryPrice() {
    return hiveRpc("condenser_api.get_current_median_history_price", []);
  }

  async function getFeedHistory() {
    const result = await hiveRpc("condenser_api.get_feed_history", []);
    return result && typeof result === "object" ? result : null;
  }

  // Smallest units. A number is a whole asset (3 decimals). An NAI amount is already sats.
  function assetSats(val, places) {
    const p = places == null ? 3 : places;
    if (typeof val === "bigint") return val;
    if (typeof val === "number") {
      if (!Number.isFinite(val)) return 0n;
      return assetSats(val.toFixed(p), p);
    }
    if (val && typeof val === "object" && val.amount != null && val.nai) {
      const raw = String(val.amount).trim();
      if (!/^-?\d+$/.test(raw)) return 0n;
      return BigInt(raw);
    }
    const s = String(val == null ? "" : val).trim();
    const m = s.match(/-?\d+(?:\.\d+)?/);
    if (!m) return 0n;
    const neg = m[0].charAt(0) === "-";
    const body = neg ? m[0].slice(1) : m[0];
    const parts = body.split(".");
    const whole = parts[0] || "0";
    if (!/^\d+$/.test(whole) || whole.length > 15) return 0n;
    let frac = parts[1] || "";
    if (!/^\d*$/.test(frac)) return 0n;
    if (frac.length > p) frac = frac.slice(0, p);
    while (frac.length < p) frac += "0";
    const n = BigInt(whole + frac);
    return neg ? -n : n;
  }

  function priceAssetSymbol(val) {
    if (val && typeof val === "object" && val.nai) {
      const nai = String(val.nai);
      if (nai === "@@000000013") return "HBD";
      if (nai === "@@000000021") return "HIVE";
      return "";
    }
    return assetSymbol(val);
  }

  // collateralized_convert pays HBD in the same block the HIVE is locked.
  // Half the HIVE, at current_min_history, with the 5% fee on the HIVE side:
  //   half = hive_sats * 10000 / 20000
  //   hbd  = half * hbd_sats * 10000 / (hive_quote_sats * 10500)
  // Matches hive::protocol::multiply_with_fee for the published 4000 HIVE
  // example (424 HBD / 1000 HIVE → 807.619 HBD).
  const COLLATERAL_PERCENT = 10000n;
  const COLLATERAL_RATIO = 20000n;
  const COLLATERAL_FEE = 500n;

  function collateralizedHbdPayout(hiveAmount, price) {
    if (!price) return 0;
    const hiveSats = assetSats(hiveAmount, 3);
    const baseSym = priceAssetSymbol(price.base);
    const quoteSym = priceAssetSymbol(price.quote);
    let hbdSats = 0n;
    let quoteSats = 0n;
    if (baseSym === "HBD" && quoteSym === "HIVE") {
      hbdSats = assetSats(price.base, 3);
      quoteSats = assetSats(price.quote, 3);
    } else if (baseSym === "HIVE" && quoteSym === "HBD") {
      hbdSats = assetSats(price.quote, 3);
      quoteSats = assetSats(price.base, 3);
    } else {
      return 0;
    }
    if (hiveSats <= 0n || hbdSats <= 0n || quoteSats <= 0n) return 0;
    const half = (hiveSats * COLLATERAL_PERCENT) / COLLATERAL_RATIO;
    if (half <= 0n) return 0;
    const out =
      (half * hbdSats * COLLATERAL_PERCENT) / (quoteSats * (COLLATERAL_PERCENT + COLLATERAL_FEE));
    if (out <= 0n) return 0;
    return Number(out) / 1000;
  }

  const VOTE_MANA_REGEN_SECONDS = 5 * 24 * 60 * 60;
  const VOTE_DUST_RSHARES = 50000000n;

  function vestMicrosBig(value) {
    if (typeof value === "bigint") return value;
    const s = String(value == null ? "" : value).trim();
    const m = s.match(/-?\d+(?:\.\d+)?/);
    if (!m) return 0n;
    const neg = m[0].startsWith("-");
    const body = neg ? m[0].slice(1) : m[0];
    const parts = body.split(".");
    const whole = parts[0] || "0";
    let frac = parts[1] || "";
    if (frac.length > 6) frac = frac.slice(0, 6);
    while (frac.length < 6) frac += "0";
    const n = BigInt(whole + frac);
    return neg ? -n : n;
  }

  function estimateVoteRshares(account, props, weight) {
    const w = Math.round(Number(weight) || 0);
    if (!w || !account || !props) return 0;
    let vests =
      vestMicrosBig(account.vesting_shares) +
      vestMicrosBig(account.received_vesting_shares) -
      vestMicrosBig(account.delegated_vesting_shares);
    if (vests < 0n) vests = 0n;
    if (vests === 0n) return 0;
    const absWeight = BigInt(Math.min(10000, Math.abs(w)));
    const reserve = BigInt(Math.round(Number(props.vote_power_reserve_rate) || 10));
    const maxVoteDenom = reserve * BigInt(VOTE_MANA_REGEN_SECONDS);
    if (maxVoteDenom <= 0n) return 0;
    const raw = (vests * absWeight * 86400n) / 10000n;
    let used = (raw + maxVoteDenom - 1n) / maxVoteDenom;
    if (used > VOTE_DUST_RSHARES) used -= VOTE_DUST_RSHARES;
    else used = 0n;
    const n = Number(used);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return w < 0 ? -n : n;
  }

  function hbdPerHivePrice(price) {
    const base = parseAsset(price && price.base);
    const quote = parseAsset(price && price.quote);
    if (!base || !quote) return 0;
    return base / quote;
  }

  function rsharesToHbd(rshares, fund, price) {
    const recent = Number(fund && fund.recent_claims);
    const reward = parseAsset(fund && fund.reward_balance);
    const rate = hbdPerHivePrice(price);
    const rs = Number(rshares);
    if (!recent || !reward || !rate || !rs) return 0;
    return (rs * reward * rate) / recent;
  }

  function intBig(value) {
    if (typeof value === "bigint") return value;
    if (typeof value === "number") {
      if (!Number.isFinite(value)) return 0n;
      return BigInt(Math.trunc(value));
    }
    const s = String(value == null ? "" : value).trim();
    if (!s) return 0n;
    if (/e/i.test(s)) {
      const n = Number(s);
      if (!Number.isFinite(n)) return 0n;
      return BigInt(Math.trunc(n));
    }
    const m = s.match(/-?\d+/);
    if (!m) return 0n;
    try {
      return BigInt(m[0]);
    } catch {
      return 0n;
    }
  }

  function effectiveVestMicros(account) {
    if (!account) return 0n;
    let vests =
      vestMicrosBig(account.vesting_shares) +
      vestMicrosBig(account.received_vesting_shares) -
      vestMicrosBig(account.delegated_vesting_shares);
    if (vests < 0n) vests = 0n;
    return vests;
  }

  function manabarPercent(bar, maxMana, nowSec) {
    if (maxMana <= 0n) return 0;
    let current = intBig(bar && bar.current_mana);
    const last = Number(bar && bar.last_update_time) || 0;
    const now = Number(nowSec) || 0;
    const elapsed = now > last ? now - last : 0;
    const regen = BigInt(VOTE_MANA_REGEN_SECONDS);
    if (elapsed > 0) current += (BigInt(elapsed) * maxMana) / regen;
    if (current < 0n) current = 0n;
    if (current > maxMana) current = maxMana;
    const pct = Number((current * 100n + maxMana / 2n) / maxMana);
    if (!Number.isFinite(pct) || pct <= 0) return 0;
    if (pct >= 100) return 100;
    return pct;
  }

  // Downvote mana fills its own pool: voting max times downvote_pool_percent / 10000.
  function downvoteManaPercent(account, props, nowSec) {
    const pool = Math.round(Number(props && props.downvote_pool_percent));
    if (!Number.isFinite(pool) || pool <= 0) return null;
    const maxVote = effectiveVestMicros(account);
    const maxDown = (maxVote * BigInt(Math.min(10000, pool))) / 10000n;
    return manabarPercent(account && account.downvote_manabar, maxDown, nowSec);
  }

  function accountName(username) {
    return String(username || "")
      .trim()
      .replace(/^@+/, "")
      .toLowerCase();
  }

  function validAccountName(name) {
    return /^[a-z0-9.\-]{3,16}$/.test(name);
  }

  function accountNameOrEmpty(raw) {
    const name = accountName(raw);
    return validAccountName(name) ? name : "";
  }

  async function findRcAccount(username) {
    const name = accountName(username);
    if (!name) return null;
    const result = await hiveRpc("rc_api.find_rc_accounts", { accounts: [name] });
    const list = result && result.rc_accounts;
    return Array.isArray(list) && list.length ? list[0] : null;
  }

  // Same rounded percent as the header. preserveBig keeps mana above 2^53 exact.
  async function accountRcPercent(username) {
    const name = accountName(username);
    if (!name) return null;
    const now = Math.floor(Date.now() / 1000);
    const result = await hiveRpc("rc_api.find_rc_accounts", { accounts: [name] }, true);
    const list = result && result.rc_accounts;
    const rcAccount = Array.isArray(list) && list.length ? list[0] : null;
    if (!rcAccount) return null;
    return manabarPercent(rcAccount.rc_manabar, intBig(rcAccount.max_rc), now);
  }

  async function getAccountReputation(username) {
    const name = accountName(username);
    if (!name) return null;
    // get_accounts leaves reputation at 0. This returns accounts from the
    // lower bound, so the row has to be the requested account.
    const result = await hiveRpc("condenser_api.get_account_reputations", [name, 1]);
    const row = Array.isArray(result) ? result[0] : null;
    if (!row || accountName(row.account) !== name) return null;
    if (row.reputation == null || row.reputation === "") return null;
    return row.reputation;
  }

  async function getAccountResources(username) {
    const name = accountName(username);
    if (!name) return null;
    const now = Math.floor(Date.now() / 1000);
    const [accounts, props, fund, price, rcAccount, reputation] = await Promise.all([
      getAccounts([name]),
      getDynamicGlobalProperties(),
      getRewardFund(),
      getMedianHistoryPrice(),
      findRcAccount(name).catch(() => null),
      getAccountReputation(name).catch(() => null),
    ]);
    const account = accounts && accounts[0];
    if (!account || !props) return null;
    if (reputation != null) account.reputation = reputation;
    // A full upvote. HF28 prices rshares from vesting shares, not leftover mana.
    const rshares = estimateVoteRshares(account, props, 10000);
    const rcMax = rcAccount ? intBig(rcAccount.max_rc) : 0n;
    return {
      account,
      props,
      votingMana: manabarPercent(account.voting_manabar, effectiveVestMicros(account), now),
      downvoteMana: downvoteManaPercent(account, props, now),
      voteValue: rsharesToHbd(rshares, fund, price),
      rc: rcAccount ? manabarPercent(rcAccount.rc_manabar, rcMax, now) : null,
    };
  }

  function fundHive(props) {
    if (!props) return 0;
    return (
      parseAsset(props.total_vesting_fund_hive) ||
      parseAsset(props.total_vesting_fund)
    );
  }

  function vestsToHive(vests, props) {
    const totalVests = parseAsset(props && props.total_vesting_shares);
    const totalHive = fundHive(props);
    if (!totalVests || !totalHive) return 0;
    return (parseAsset(vests) * totalHive) / totalVests;
  }

  function hiveToVests(hive, props) {
    const totalVests = parseAsset(props && props.total_vesting_shares);
    const totalHive = fundHive(props);
    if (!totalVests || !totalHive) return 0;
    return (parseAsset(hive) * totalVests) / totalHive;
  }

  function parseVestUnits(val) {
    if (val == null || val === "") return 0;
    if (typeof val === "number") {
      if (!Number.isFinite(val)) return 0;
      if (Number.isInteger(val) && Math.abs(val) >= 1e6) return val / 1e6;
      return val;
    }
    const s = String(val).trim();
    if (!s) return 0;
    if (/vests/i.test(s)) return parseAsset(s);
    const n = Number(s);
    if (!Number.isFinite(n)) return 0;
    if (Number.isInteger(n) && Math.abs(n) >= 1e6) return n / 1e6;
    return n;
  }

  // process_funds inflation. 978 is 9.78% at block 0, minus 0.01% each
  // 250,000 blocks, with a 0.95% floor. HF28 mints from HIVE supply plus
  // non-treasury HBD at the median feed. PeakD still uses virtual_supply
  // and adds a flat 10 points for curation.
  const HIVE_INFLATION_START_BP = 978;
  const HIVE_INFLATION_FLOOR_BP = 95;
  const HIVE_INFLATION_NARROWING_BLOCKS = 250000;
  const HIVE_PERCENT_SCALE = 10000;
  const HIVE_TREASURY = "hive.fund";

  function assetSymbol(val) {
    const m = String(val || "").match(/[A-Za-z]+/);
    return m ? m[0].toUpperCase() : "";
  }

  function hivePerHbd(price) {
    const baseAmt = parseAsset(price && price.base);
    const quoteAmt = parseAsset(price && price.quote);
    if (!(baseAmt > 0) || !(quoteAmt > 0)) return 0;
    const baseSym = assetSymbol(price && price.base);
    const quoteSym = assetSymbol(price && price.quote);
    if (baseSym === "HBD" && quoteSym === "HIVE") return quoteAmt / baseAmt;
    if (baseSym === "HIVE" && quoteSym === "HBD") return baseAmt / quoteAmt;
    return quoteAmt / baseAmt;
  }

  function stakeAprFromChain(props, price, fund, treasuryAccount) {
    if (!props) return null;
    const head = Number(props.head_block_number);
    const supply = parseAsset(props.current_supply);
    const virtualSupply = parseAsset(props.virtual_supply);
    const hbdSupply = parseAsset(props.current_hbd_supply);
    const vestingFund = parseAsset(props.total_vesting_fund_hive);
    const vestingPercent = Number(props.vesting_reward_percent);
    const contentPercent = Number(props.content_reward_percent);
    const hbdInterest = Number(props.hbd_interest_rate);
    const hbdApr =
      Number.isFinite(hbdInterest) && hbdInterest >= 0 && hbdInterest <= HIVE_PERCENT_SCALE
        ? hbdInterest / 100
        : null;

    let hiveAprLow = null;
    let hiveAprHigh = null;
    if (Number.isFinite(head) && head >= 0 && vestingFund > 0 && Number.isFinite(vestingPercent)) {
      const inflationBp = Math.max(
        HIVE_INFLATION_START_BP - Math.floor(head / HIVE_INFLATION_NARROWING_BLOCKS),
        HIVE_INFLATION_FLOOR_BP
      );
      const perHbd = hivePerHbd(price);
      const treasuryHbd = treasuryAccount ? parseAsset(treasuryAccount.hbd_balance) : NaN;
      let inflationBase = 0;
      if (supply > 0 && Number.isFinite(hbdSupply) && perHbd > 0 && Number.isFinite(treasuryHbd)) {
        inflationBase = supply + Math.max(0, hbdSupply - treasuryHbd) * perHbd;
      } else if (virtualSupply > 0) {
        inflationBase = virtualSupply;
      }
      if (inflationBase > 0 && inflationBp > 0) {
        const scale = (inflationBase / vestingFund) * (inflationBp / 100);
        const low = scale * (vestingPercent / HIVE_PERCENT_SCALE);
        let curationFraction = 0.5;
        if (fund && Number.isFinite(Number(fund.percent_curation_rewards))) {
          curationFraction = Number(fund.percent_curation_rewards) / HIVE_PERCENT_SCALE;
        }
        if (curationFraction < 0) curationFraction = 0;
        if (curationFraction > 1) curationFraction = 1;
        const content = Number.isFinite(contentPercent) ? contentPercent : 0;
        let high = low + scale * (content / HIVE_PERCENT_SCALE) * curationFraction;
        if (high < low) high = low;
        if (low >= 0 && low <= 100 && high <= 100) {
          hiveAprLow = low;
          hiveAprHigh = high;
        }
      }
    }

    if (hbdApr == null && hiveAprLow == null) return null;
    return {
      hbdApr: hbdApr,
      hiveAprLow: hiveAprLow,
      hiveAprHigh: hiveAprHigh,
    };
  }

  async function getStakeApr(props) {
    const [globalProps, price, fund, accounts] = await Promise.all([
      props ? Promise.resolve(props) : getDynamicGlobalProperties(),
      getMedianHistoryPrice().catch(function () {
        return null;
      }),
      getRewardFund().catch(function () {
        return null;
      }),
      getAccounts([HIVE_TREASURY]).catch(function () {
        return [];
      }),
    ]);
    const treasury = accounts && accounts[0];
    return stakeAprFromChain(globalProps, price, fund, treasury);
  }

  function walletFromAccount(account, props) {
    if (!account || !props) return null;
    const name = accountName(account.name);
    if (!name) return null;
    const vestingShares = parseAsset(account.vesting_shares);
    const delegatedVests = parseAsset(account.delegated_vesting_shares);
    const receivedVests = parseAsset(account.received_vesting_shares);
    const rewardVests = parseAsset(account.reward_vesting_balance);
    return {
      name,
      account,
      props,
      hive: parseAsset(account.balance),
      hbd: parseAsset(account.hbd_balance),
      stakedHive: vestsToHive(vestingShares, props),
      delegatedHive: vestsToHive(delegatedVests, props),
      receivedHive: vestsToHive(receivedVests, props),
      stakedHbd: parseAsset(account.savings_hbd_balance),
      savingsHive: parseAsset(account.savings_balance),
      rewardHive: parseAsset(account.reward_hive_balance),
      rewardHbd: parseAsset(account.reward_hbd_balance),
      rewardVests,
      rewardVestingHive:
        parseAsset(account.reward_vesting_hive) || vestsToHive(rewardVests, props),
      vestingShares,
      delegatedVests,
      receivedVests,
      availableVests: Math.max(0, vestingShares - delegatedVests),
      toWithdrawVests: parseVestUnits(account.to_withdraw),
      withdrawnVests: parseVestUnits(account.withdrawn),
      withdrawRate: parseAsset(account.vesting_withdraw_rate),
      nextWithdrawal: account.next_vesting_withdrawal || "",
      rewardHiveStr: account.reward_hive_balance || "0.000 HIVE",
      rewardHbdStr: account.reward_hbd_balance || "0.000 HBD",
      rewardVestsStr: account.reward_vesting_balance || "0.000000 VESTS",
      hiveStr: account.balance || "0.000 HIVE",
      hbdStr: account.hbd_balance || "0.000 HBD",
    };
  }

  async function getWallet(username) {
    const name = accountName(username);
    if (!name) return null;
    const [accounts, props] = await Promise.all([
      getAccounts([name]),
      getDynamicGlobalProperties(),
    ]);
    const account = accounts && accounts[0];
    if (!account || !props) return null;
    return walletFromAccount(account, props);
  }

  // One page covers a real post. Any later page is followed and kept.
  const HAF_HISTORY_PAGE = 400;
  const HAF_HISTORY_MAX_PAGES = 5;
  const HAF_HISTORY_TIMEOUT_MS = 12000;

  function hafNodeUrl(node) {
    return String(node || "").replace(/\/+$/, "");
  }

  async function hafJson(node, path) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), HAF_HISTORY_TIMEOUT_MS);
    try {
      const res = await fetch(hafNodeUrl(node) + path, {
        method: "GET",
        headers: { Accept: "application/json" },
        mode: "cors",
        cache: "no-store",
        signal: controller.signal,
      });
      if (!res.ok) throw new Error("HAF HTTP " + res.status);
      const data = await res.json();
      if (!data || !Array.isArray(data.operations_result)) throw new Error("HAF response");
      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  // The active node first, then every built-in public node. A chosen node
  // such as api.deathwing.me does not serve this API. Another public node does.
  function hafNodes() {
    const nodes = [];
    if (activeNode) nodes.push(activeNode);
    for (let i = 0; i < HIVE_NODES.length; i++) {
      if (nodes.indexOf(HIVE_NODES[i]) < 0) nodes.push(HIVE_NODES[i]);
    }
    return nodes;
  }

  // Every comment operation for one author and permlink, oldest first.
  // Null means no node served the list. An empty array means a node answered
  // and that permlink has no comment operations.
  async function getCommentRevisions(account, permlink) {
    const name = accountName(account);
    const link = String(permlink || "");
    if (!name || !link) return null;
    const path =
      "/hafbe-api/accounts/" +
      encodeURIComponent(name) +
      "/operations/comments/" +
      encodeURIComponent(link) +
      "?operation-types=1&direction=asc&page-size=" +
      HAF_HISTORY_PAGE +
      "&data-size-limit=2147483647&page=";
    const nodes = hafNodes();
    let sawEmpty = false;
    for (let n = 0; n < nodes.length; n++) {
      try {
        const ops = [];
        let pages = 1;
        for (let page = 1; page <= pages && page <= HAF_HISTORY_MAX_PAGES; page++) {
          const data = await hafJson(nodes[n], path + page);
          const total = Number(data.total_pages);
          if (page === 1 && Number.isFinite(total) && total > 1) pages = total;
          const result = data.operations_result;
          for (let i = 0; i < result.length; i++) ops.push(result[i]);
          if (!result.length || result.length < HAF_HISTORY_PAGE) break;
        }
        if (ops.length) return ops;
        sawEmpty = true;
      } catch (err) {
        /* This node has no block-explorer history. Try the next one. */
      }
    }
    return sawEmpty ? [] : null;
  }

  // Bit index is the operation's place in hive/protocol/operations.hpp.
  // Same set as WALLET_TX_TYPES in app.js. author_reward and curation_reward stay out.
  // account_update and account_update2 also carry profile edits. The wallet
  // drops those after the call, and keeps a row only when a key changed.
  const WALLET_HISTORY_OP_IDS = [
    2, // transfer
    3, // transfer_to_vesting
    4, // withdraw_vesting
    5, // limit_order_create
    6, // limit_order_cancel
    8, // convert
    10, // account_update
    21, // limit_order_create2
    24, // request_account_recovery
    25, // recover_account
    26, // change_recovery_account
    32, // transfer_to_savings
    33, // transfer_from_savings
    34, // cancel_transfer_from_savings
    39, // claim_reward_balance
    40, // delegate_vesting_shares
    43, // account_update2
    48, // collateralized_convert
    49, // recurrent_transfer
    50, // fill_convert_request
    55, // interest
    56, // fill_vesting_withdraw
    57, // fill_order
    59, // fill_transfer_from_savings
    63, // comment_benefactor_reward
    76, // changed_recovery_account
    81, // fill_collateralized_convert_request
    83, // fill_recurrent_transfer
    84, // failed_recurrent_transfer
    85, // limit_order_cancelled
    88, // collateralized_convert_immediate_conversion
  ];

  const ASSET_NAI = {
    "@@000000013": "HBD",
    "@@000000021": "HIVE",
    "@@000000037": "VESTS",
  };

  function historyOpMask(ids) {
    const list = ids && ids.length ? ids : WALLET_HISTORY_OP_IDS;
    let low = 0n;
    let high = 0n;
    for (let i = 0; i < list.length; i++) {
      const id = list[i];
      if (id < 64) low |= 1n << BigInt(id);
      else high |= 1n << BigInt(id - 64);
    }
    return { low: low, high: high };
  }

  function walletHistoryMask() {
    return historyOpMask(WALLET_HISTORY_OP_IDS);
  }

  function legacyAsset(val) {
    if (!val || typeof val !== "object" || typeof val.nai !== "string" || val.amount == null) return null;
    const sym = ASSET_NAI[val.nai];
    if (!sym) return null;
    const precision = Number(val.precision);
    const places = Number.isFinite(precision) && precision >= 0 ? precision : 3;
    const raw = String(val.amount);
    const neg = raw.charAt(0) === "-";
    const digits = neg ? raw.slice(1) : raw;
    if (!/^\d+$/.test(digits)) return null;
    const padded = places > 0 ? digits.padStart(places + 1, "0") : digits;
    const whole = places > 0 ? padded.slice(0, -places) : padded;
    const frac = places > 0 ? padded.slice(-places) : "";
    return (neg ? "-" : "") + whole + (frac ? "." + frac : "") + " " + sym;
  }

  function legacyValue(value) {
    if (Array.isArray(value)) return value.map(legacyValue);
    const asset = legacyAsset(value);
    if (asset) return asset;
    if (!value || typeof value !== "object") return value;
    const out = {};
    const keys = Object.keys(value);
    for (let i = 0; i < keys.length; i++) out[keys[i]] = legacyValue(value[keys[i]]);
    return out;
  }

  function normalizeHistoryEntry(row) {
    if (!Array.isArray(row) || !row[1] || typeof row[1] !== "object") return null;
    const rec = row[1];
    const op = rec.op;
    let type = "";
    let payload = {};
    if (Array.isArray(op)) {
      type = String(op[0] || "");
      payload = op[1] && typeof op[1] === "object" ? op[1] : {};
    } else if (op && typeof op.type === "string") {
      type = op.type.replace(/_operation$/, "");
      payload = op.value && typeof op.value === "object" ? op.value : {};
    } else {
      return null;
    }
    const idx = Number(row[0]);
    if (!Number.isFinite(idx)) return null;
    return [
      idx,
      {
        trx_id: rec.trx_id || "",
        block: rec.block,
        trx_in_block: rec.trx_in_block,
        op_in_trx: rec.op_in_trx,
        virtual_op: rec.virtual_op,
        timestamp: rec.timestamp || "",
        op: [type, legacyValue(payload)],
      },
    ];
  }

  function historyRows(result) {
    let rows = [];
    if (Array.isArray(result)) rows = result;
    else if (result && Array.isArray(result.history)) rows = result.history;
    else if (result && result.history && typeof result.history === "object") {
      rows = Object.keys(result.history).map(function (key) {
        return [Number(key), result.history[key]];
      });
    }
    const out = [];
    for (let i = 0; i < rows.length; i++) {
      const entry = normalizeHistoryEntry(rows[i]);
      if (entry) out.push(entry);
    }
    out.sort(function (a, b) {
      return a[0] - b[0];
    });
    return out;
  }

  async function getAccountHistory(account, start, limit, opIds) {
    const name = accountName(account);
    if (!name) return [];
    const from = start == null ? -1 : start;
    let lim = Math.min(Math.max(limit || 100, 1), 1000);
    // start is a 0-based index. The node rejects start < limit - 1, which
    // is the last page of a short history such as @test77. Ask for the
    // rows that remain, including index 0.
    if (from >= 0) lim = Math.min(lim, from + 1);
    const mask = historyOpMask(opIds);
    const result = await hiveRpc("account_history_api.get_account_history", {
      account: name,
      start: from,
      limit: lim,
      operation_filter_low: mask.low,
      operation_filter_high: mask.high,
    });
    return historyRows(result);
  }

  async function getWalletHistory(account, start, limit) {
    return getAccountHistory(account, start, limit, WALLET_HISTORY_OP_IDS);
  }

  async function getSavingsWithdrawFrom(account) {
    const name = accountName(account);
    if (!name) return [];
    const result = await hiveRpc("condenser_api.get_savings_withdraw_from", [name]);
    return Array.isArray(result) ? result : [];
  }

  async function getConversionRequests(account) {
    const name = accountName(account);
    if (!name) return [];
    const result = await hiveRpc("condenser_api.get_conversion_requests", [name]);
    return Array.isArray(result) ? result : [];
  }

  async function getCollateralizedConversionRequests(account) {
    const name = accountName(account);
    if (!name) return [];
    const result = await hiveRpc("condenser_api.get_collateralized_conversion_requests", [name]);
    return Array.isArray(result) ? result : [];
  }

  // Outgoing only. The account field open_recurrent_transfers can lag, so the
  // wallet asks even when that count is zero. pair_id is on this object.
  async function findRecurrentTransfers(account) {
    const name = accountName(account);
    if (!name) return [];
    const result = await hiveRpc("database_api.find_recurrent_transfers", { from: name });
    if (result && Array.isArray(result.recurrent_transfers)) return result.recurrent_transfers;
    if (Array.isArray(result)) return result;
    return [];
  }

  // get_vesting_delegations is inclusive on the start delegatee. A full page
  // is continued from its last name, and that name is skipped once.
  const DELEGATION_PAGE = 1000;
  const DELEGATION_MAX_PAGES = 30;
  const BALANCE_API_TIMEOUT_MS = 15000;

  async function getOutgoingVestingDelegations(username) {
    const name = accountName(username);
    if (!name) return { rows: [], truncated: false };
    const rows = [];
    let start = "";
    let truncated = false;
    for (let page = 0; page < DELEGATION_MAX_PAGES; page++) {
      const result = await hiveRpc("condenser_api.get_vesting_delegations", [name, start, DELEGATION_PAGE]);
      const list = Array.isArray(result) ? result : [];
      for (let i = 0; i < list.length; i++) {
        const row = list[i] || {};
        const delegatee = accountName(row.delegatee);
        if (!delegatee || (start && delegatee === start)) continue;
        const vests = parseAsset(row.vesting_shares);
        if (!(vests > 0)) continue;
        rows.push({ delegator: name, delegatee, vests });
      }
      if (list.length < DELEGATION_PAGE) {
        truncated = false;
        break;
      }
      const last = accountName(list[list.length - 1] && list[list.length - 1].delegatee);
      if (!last || last === start) break;
      start = last;
      truncated = page === DELEGATION_MAX_PAGES - 1;
    }
    return { rows, truncated };
  }

  // list_rc_direct_delegations is indexed by delegator account id, then
  // delegatee account id, not by name. start is [from, to] and inclusive.
  // An empty to lists outgoing delegations from that account. The chain
  // cannot list by recipient alone.
  async function getOutgoingRcDelegations(username) {
    const name = accountName(username);
    if (!name) return { rows: [], truncated: false };
    const rows = [];
    let startTo = "";
    let truncated = false;
    for (let page = 0; page < DELEGATION_MAX_PAGES; page++) {
      const result = await hiveRpc("rc_api.list_rc_direct_delegations", {
        start: [name, startTo],
        limit: DELEGATION_PAGE,
      });
      const list = Array.isArray(result)
        ? result
        : (result && result.rc_direct_delegations) || [];
      if (!Array.isArray(list) || !list.length) break;
      let stopped = false;
      for (let i = 0; i < list.length; i++) {
        const row = list[i] || {};
        const from = accountName(row.from);
        if (from && from !== name) {
          stopped = true;
          break;
        }
        const to = accountName(row.to);
        if (!to || (startTo && to === startTo)) continue;
        const rc = intBig(row.delegated_rc);
        if (rc <= 0n) continue;
        rows.push({ from: name, to, rc: rc.toString() });
      }
      if (stopped || list.length < DELEGATION_PAGE) {
        truncated = false;
        break;
      }
      const last = accountName(list[list.length - 1] && list[list.length - 1].to);
      if (!last || last === startTo) break;
      startTo = last;
      truncated = page === DELEGATION_MAX_PAGES - 1;
    }
    return { rows, truncated };
  }

  // HiveSQL keeps a zero row after a delegation is removed. Those are not active.
  async function incomingHpFromKeychain(name) {
    const res = await fetch(
      "https://api.hive-keychain.com/hive/delegators/" + encodeURIComponent(name),
      { cache: "no-store", mode: "cors" }
    );
    if (!res.ok) throw new Error("Incoming hive power could not be loaded.");
    const data = await res.json();
    const list = Array.isArray(data)
      ? data
      : data && (data.result || data.delegators || data.data);
    if (!Array.isArray(list)) throw new Error("Incoming hive power could not be loaded.");
    const rows = [];
    for (let i = 0; i < list.length; i++) {
      const row = list[i] || {};
      const delegator = accountName(row.delegator);
      const vests = parseAsset(row.vesting_shares);
      if (!delegator || !(vests > 0)) continue;
      rows.push({ delegator, delegatee: name, vests });
    }
    return rows;
  }

  // The delegatee's wallet history records incoming hive-power delegations.
  // The newest operation from each delegator wins, and zero means it was removed.
  async function incomingHpFromHistory(name) {
    const seen = new Set();
    const rows = [];
    let start = -1;
    for (let page = 0; page < 8; page++) {
      const history = await getWalletHistory(name, start, DELEGATION_PAGE);
      if (!history.length) break;
      for (let i = history.length - 1; i >= 0; i--) {
        const op = history[i][1] && history[i][1].op;
        if (!op || op[0] !== "delegate_vesting_shares") continue;
        const payload = op[1] || {};
        if (accountName(payload.delegatee) !== name) continue;
        const delegator = accountName(payload.delegator);
        if (!delegator || seen.has(delegator)) continue;
        seen.add(delegator);
        const vests = parseAsset(payload.vesting_shares);
        if (vests > 0) rows.push({ delegator, delegatee: name, vests });
      }
      if (history.length < DELEGATION_PAGE) break;
      const oldest = Number(history[0][0]);
      if (!Number.isFinite(oldest) || oldest <= 0) break;
      start = oldest - 1;
    }
    return rows;
  }

  async function getIncomingHpDelegations(username) {
    const name = accountName(username);
    if (!name) return [];
    try {
      return await incomingHpFromKeychain(name);
    } catch {
      return incomingHpFromHistory(name);
    }
  }

  // Inbound resource-credit names are not on the chain index. The Hive
  // balance tracker on the API node returns them as incoming_delegations.
  async function getIncomingRcDelegations(username) {
    const name = accountName(username);
    if (!name) return [];
    const nodes = nodeList();
    let lastErr = null;
    for (let i = 0; i < nodes.length; i++) {
      const root = String(nodes[i] || "").replace(/\/+$/, "");
      if (!root) continue;
      const url = root + "/balance-api/accounts/" + encodeURIComponent(name) + "/rc-delegations";
      const controller = new AbortController();
      const timer = setTimeout(function () {
        controller.abort();
      }, BALANCE_API_TIMEOUT_MS);
      try {
        const res = await fetch(url, {
          method: "GET",
          headers: { Accept: "application/json" },
          cache: "no-store",
          mode: "cors",
          signal: controller.signal,
        });
        const text = await res.text();
        if (!res.ok) {
          lastErr = new Error("Incoming resource credit names could not be loaded.");
          continue;
        }
        let data = null;
        try {
          data = text ? JSON.parse(text) : null;
        } catch {
          data = null;
        }
        const list = data && data.incoming_delegations;
        if (!Array.isArray(list)) {
          lastErr = new Error("Incoming resource credit names could not be loaded.");
          continue;
        }
        const rows = [];
        for (let j = 0; j < list.length; j++) {
          const row = list[j] || {};
          const from = accountName(row.delegator);
          const rc = intBig(row.max_rc);
          if (!from || rc <= 0n) continue;
          rows.push({ from: from, to: name, rc: rc.toString() });
        }
        return rows;
      } catch (err) {
        lastErr =
          err && err.name === "AbortError"
            ? new Error("Incoming resource credit names could not be loaded.")
            : err;
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastErr || new Error("Incoming resource credit names could not be loaded.");
  }

  function rcCreationAdjust(rcAccount) {
    const adj = rcAccount && rcAccount.max_rc_creation_adjustment;
    if (adj && typeof adj === "object") return intBig(adj.amount);
    return intBig(adj);
  }

  function rcCurrentMana(rcAccount, nowSec) {
    if (!rcAccount) return 0n;
    const max = intBig(rcAccount.max_rc);
    let current = intBig(rcAccount.rc_manabar && rcAccount.rc_manabar.current_mana);
    const last = Number(rcAccount.rc_manabar && rcAccount.rc_manabar.last_update_time) || 0;
    const now = Number(nowSec) || Math.floor(Date.now() / 1000);
    const elapsed = now > last ? now - last : 0;
    if (elapsed > 0 && max > 0n) {
      current += (BigInt(Math.max(0, elapsed)) * max) / BigInt(VOTE_MANA_REGEN_SECONDS);
    }
    if (current < 0n) current = 0n;
    if (max > 0n && current > max) current = max;
    return current;
  }

  // max_rc from find_rc_accounts is net of outgoing delegations and includes
  // received credits plus the creation adjustment. Delegable RC cannot include
  // received credits, and it cannot exceed regenerated mana. The result is how
  // much more can be delegated, not an absolute amount already delegated.
  function rcDelegable(rcAccount, nowSec) {
    if (!rcAccount) return 0n;
    let room = intBig(rcAccount.max_rc) - intBig(rcAccount.received_delegated_rc) - rcCreationAdjust(rcAccount);
    if (room < 0n) room = 0n;
    const mana = rcCurrentMana(rcAccount, nowSec);
    return mana < room ? mana : room;
  }

  // A zero-fee claim_account spends RC. hive-tx expires in 60s, and the chain
  // rounds that lifetime up to one hour of transaction state. The signed
  // transaction size includes one 65-byte signature. pending_claimed_accounts
  // is a uint16. One subsidized claim needs 10000 of available_account_subsidies.
  const HIVE_RC_REGEN_TIME = VOTE_MANA_REGEN_SECONDS;
  const HIVE_BLOCK_INTERVAL = 3;
  const HIVE_ACCOUNT_SUBSIDY_PRECISION = 10000;
  const HIVE_PENDING_CLAIMED_ACCOUNTS_MAX = 65535;
  const HIVE_MAX_TRANSACTION_SIZE = 65536;
  const CLAIM_ACCOUNT_OP_ID = 22;
  const CLAIM_ASSET_BYTES = 16;
  const CLAIM_SIGNATURE_BYTES = 65;
  const CLAIM_TX_EXPIRATION_HOURS = 1;

  function varintBytes(value) {
    const n = value >>> 0;
    if (n < 128) return 1;
    if (n < 16384) return 2;
    if (n < 2097152) return 3;
    if (n < 268435456) return 4;
    return 5;
  }

  function claimAccountTxBytes(nameLength, count) {
    const name = nameLength > 0 ? nameLength : 0;
    const n = count > 0 ? count : 0;
    const op =
      varintBytes(CLAIM_ACCOUNT_OP_ID) + varintBytes(name) + name + CLAIM_ASSET_BYTES + varintBytes(0);
    return 2 + 4 + 4 + varintBytes(n) + op * n + varintBytes(0) + varintBytes(1) + CLAIM_SIGNATURE_BYTES;
  }

  function maxClaimOpsForSize(nameLength) {
    let lo = 0;
    let hi = HIVE_PENDING_CLAIMED_ACCOUNTS_MAX;
    while (lo < hi) {
      const mid = Math.floor((lo + hi + 1) / 2);
      if (claimAccountTxBytes(nameLength, mid) <= HIVE_MAX_TRANSACTION_SIZE) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  function vestAmountRaw(val) {
    if (val && typeof val === "object" && val.amount != null) return intBig(val.amount);
    const s = String(val == null ? "" : val).trim();
    const m = s.match(/^(-?)(\d+)(?:\.(\d+))?/);
    if (!m) return 0n;
    const frac = (m[3] || "").padEnd(6, "0").slice(0, 6);
    const digits = (m[2] + frac).replace(/^0+(?=\d)/, "");
    try {
      const n = BigInt(digits || "0");
      return m[1] === "-" ? -n : n;
    } catch {
      return 0n;
    }
  }

  function rcCurveCost(curve, pool, count, regen) {
    if (count <= 0n || regen <= 0n || !curve) return 0n;
    const shift = intBig(curve.shift);
    let num = regen * intBig(curve.coeff_a);
    if (shift > 0n) num >>= shift;
    num += 1n;
    num *= count;
    let denom = intBig(curve.coeff_b);
    if (pool > 0n) denom += pool;
    if (denom <= 0n) return num + 1n;
    return num / denom + 1n;
  }

  function claimResourceCounts(opCount, txSize, stateInfo, execInfo) {
    const hours = BigInt(CLAIM_TX_EXPIRATION_HOURS);
    const state = intBig(stateInfo && stateInfo.transaction_base_size) * hours;
    const exec =
      intBig(execInfo && execInfo.claim_account_time) * BigInt(opCount) +
      intBig(execInfo && execInfo.transaction_time) +
      intBig(execInfo && execInfo.verify_authority_time);
    return {
      resource_history_bytes: BigInt(txSize),
      resource_new_accounts: BigInt(opCount),
      resource_market_bytes: 0n,
      resource_state_bytes: state,
      resource_execution_time: exec,
    };
  }

  function claimTxRcCost(opCount, nameLength, params, poolRoot, regen) {
    const names = params && params.resource_names;
    const curves = params && params.resource_params;
    const pools = poolRoot && poolRoot.resource_pool;
    const sizeInfo = params && params.size_info;
    const stateInfo = sizeInfo && sizeInfo.resource_state_bytes;
    const execInfo = sizeInfo && sizeInfo.resource_execution_time;
    if (!Array.isArray(names) || !curves || !pools || !stateInfo || !execInfo) {
      throw new Error("Could not load the resource credit cost.");
    }
    const counts = claimResourceCounts(opCount, claimAccountTxBytes(nameLength, opCount), stateInfo, execInfo);
    let total = 0n;
    for (let i = 0; i < names.length; i++) {
      const key = names[i];
      const row = curves[key];
      const dynamics = row && row.resource_dynamics_params;
      const unit = intBig(dynamics && dynamics.resource_unit);
      if (!row || unit <= 0n) throw new Error("Could not load the resource credit cost.");
      const count = (counts[key] || 0n) * unit;
      const pool = intBig(pools[key] && pools[key].pool);
      total += rcCurveCost(row.price_curve_params, pool, count, regen);
    }
    return total;
  }

  // Same caps as the claim dialog: pending token room, the subsidy pool, and
  // a signed transaction of at most 65536 bytes.
  function claimAccountCap(account, props, nameLength) {
    const pendingRaw = Number(account && account.pending_claimed_accounts);
    const pending = Number.isFinite(pendingRaw) && pendingRaw > 0 ? Math.floor(pendingRaw) : 0;
    const room = Math.max(0, HIVE_PENDING_CLAIMED_ACCOUNTS_MAX - pending);
    const subsidies = intBig(props && props.available_account_subsidies);
    const subsidySlots =
      subsidies > 0n ? Number(subsidies / BigInt(HIVE_ACCOUNT_SUBSIDY_PRECISION)) : 0;
    const sizeCap = maxClaimOpsForSize(nameLength > 0 ? nameLength : 0);
    let cap = room;
    if (subsidySlots < cap) cap = subsidySlots;
    if (sizeCap < cap) cap = sizeCap;
    return { pending: pending, cap: cap };
  }

  // How many zero-fee claims of this creator fit in one transaction.
  function claimAccountsAffordable(mana, cap, nameLength, params, pools, regen) {
    if (!(cap > 0) || mana <= 0n || regen <= 0n) return 0;
    const costOf = function (n) {
      return claimTxRcCost(n, nameLength, params, pools, regen);
    };
    if (costOf(1) > mana) return 0;
    let lo = 1;
    let hi = cap;
    while (lo < hi) {
      const mid = Math.floor((lo + hi + 1) / 2);
      if (costOf(mid) <= mana) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  // How many zero-fee claim_account operations the current RC mana can pay,
  // also limited by the subsidy pool, the uint16 token field, and transaction size.
  async function claimAccountQuote(username) {
    const name = accountName(username);
    if (!name) throw new Error("Could not load the resource credit cost.");
    const now = Math.floor(Date.now() / 1000);
    const [accounts, props, rcResult, params, pools] = await Promise.all([
      hiveRpc("condenser_api.get_accounts", [[name]], true),
      hiveRpc("condenser_api.get_dynamic_global_properties", [], true),
      hiveRpc("rc_api.find_rc_accounts", { accounts: [name] }, true),
      hiveRpc("rc_api.get_resource_params", {}, true),
      hiveRpc("rc_api.get_resource_pool", {}, true),
    ]);
    const account = Array.isArray(accounts) ? accounts[0] : null;
    if (!account || accountName(account.name) !== name || !props) {
      throw new Error("Could not load the resource credit cost.");
    }
    const limit = claimAccountCap(account, props, name.length);
    const rcList = rcResult && rcResult.rc_accounts;
    const rcAccount = Array.isArray(rcList) && rcList.length ? rcList[0] : null;
    const mana = rcCurrentMana(rcAccount, now);
    const regenDiv = BigInt(Math.floor(HIVE_RC_REGEN_TIME / HIVE_BLOCK_INTERVAL));
    const regen = regenDiv > 0n ? vestAmountRaw(props.total_vesting_shares) / regenDiv : 0n;
    if (regen <= 0n) throw new Error("Could not load the resource credit cost.");
    const max = claimAccountsAffordable(mana, limit.cap, name.length, params, pools, regen);
    return { pending: limit.pending, max: max };
  }

  // Signed sizes for one operation and one signature. Vote and transfer sizes
  // are the chain's latest single-op daily averages. A post is a normal root
  // article (median of the newest bridge page: about 2.9 KB, 35-character
  // permlink). A comment is a short reply (about 400 bytes, 32-character
  // permlink). State and execution still come from live size_info.
  const RC_VOTE_HISTORY_BYTES = 141;
  const RC_POST_HISTORY_BYTES = 2911;
  const RC_POST_PERMLINK_CHARS = 35;
  const RC_COMMENT_HISTORY_BYTES = 403;
  const RC_COMMENT_PERMLINK_CHARS = 32;
  const RC_TRANSFER_HISTORY_BYTES = 190;
  const RC_CUSTOM_JSON_OP_ID = 18;
  const RC_BATTLE_ACCOUNT_CHARS = 12;
  // A ranked Splinterlands battle broadcasts these two posting custom_json
  // operations. The JSON is a representative payload. A few extra bytes barely
  // move the price. Each broadcast is priced on its own.
  const RC_FIND_MATCH_ID = "sm_find_match";
  const RC_FIND_MATCH_JSON = JSON.stringify({
    match_type: "Ranked",
    app: "splinterlands/0.7.60",
    n: "abcdefghij",
  });
  const RC_SUBMIT_TEAM_ID = "sm_submit_team";
  const RC_SUBMIT_TEAM_JSON = JSON.stringify({
    trx_id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    team_hash: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    app: "splinterlands/0.7.60",
    n: "abcdefghij",
  });

  function utf8ByteLength(text) {
    const s = String(text == null ? "" : text);
    if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(s).length;
    return unescape(encodeURIComponent(s)).length;
  }

  function packedStringBytes(text) {
    const n = utf8ByteLength(text);
    return varintBytes(n) + n;
  }

  function signedSingleOpTxBytes(opBytes) {
    return 2 + 4 + 4 + varintBytes(1) + opBytes + varintBytes(0) + varintBytes(1) + CLAIM_SIGNATURE_BYTES;
  }

  function customJsonTxBytes(id, json, accountChars) {
    const nameLen = accountChars > 0 ? accountChars : 0;
    const op =
      varintBytes(RC_CUSTOM_JSON_OP_ID) +
      varintBytes(0) +
      varintBytes(1) +
      varintBytes(nameLen) +
      nameLen +
      packedStringBytes(id) +
      packedStringBytes(json);
    return signedSingleOpTxBytes(op);
  }

  // resource_weights are not in get_resource_pool. get_rc_stats.share is the
  // popularity split in basis points at the start of the archived day, in
  // resource_names order. The chain prices resource i with
  // regen * share[i] / 10000. new_accounts is always another full share and
  // these operations do not use it. Pools and regen are live.
  function rcShareByName(statsWrap, names) {
    const stats = statsWrap && (statsWrap.rc_stats || statsWrap);
    const share = stats && stats.share;
    if (!Array.isArray(names) || !Array.isArray(share) || share.length !== names.length) {
      throw new Error("Could not load the resource credit cost.");
    }
    const out = {};
    for (let i = 0; i < names.length; i++) {
      const bp = Number(share[i]);
      if (!Number.isFinite(bp) || bp < 0) throw new Error("Could not load the resource credit cost.");
      out[names[i]] = BigInt(Math.floor(bp));
    }
    return out;
  }

  function rcSizeNumber(info, key) {
    if (!info || info[key] == null || info[key] === "") {
      throw new Error("Could not load the resource credit cost.");
    }
    return intBig(info[key]);
  }

  function operationResourceCounts(sizeInfo, spec) {
    const stateInfo = sizeInfo && sizeInfo.resource_state_bytes;
    const execInfo = sizeInfo && sizeInfo.resource_execution_time;
    const hours = BigInt(CLAIM_TX_EXPIRATION_HOURS);
    let state = rcSizeNumber(stateInfo, "transaction_base_size") * hours;
    if (spec.state === "vote") state += rcSizeNumber(stateInfo, "vote_size");
    else if (spec.state === "comment") {
      state += rcSizeNumber(stateInfo, "comment_base_size");
      state += rcSizeNumber(stateInfo, "comment_permlink_char_size") * BigInt(spec.permlink || 0);
    }
    const exec =
      rcSizeNumber(execInfo, spec.exec) +
      rcSizeNumber(execInfo, "transaction_time") +
      rcSizeNumber(execInfo, "verify_authority_time");
    return {
      resource_history_bytes: BigInt(spec.history),
      resource_new_accounts: 0n,
      resource_market_bytes: BigInt(spec.market || 0),
      resource_state_bytes: state,
      resource_execution_time: exec,
    };
  }

  function pricedOperationRc(params, poolRoot, regen, shareByName, counts) {
    const names = params && params.resource_names;
    const curves = params && params.resource_params;
    const pools = poolRoot && poolRoot.resource_pool;
    if (!Array.isArray(names) || !curves || !pools) {
      throw new Error("Could not load the resource credit cost.");
    }
    let total = 0n;
    for (let i = 0; i < names.length; i++) {
      const key = names[i];
      const row = curves[key];
      const dynamics = row && row.resource_dynamics_params;
      const unit = intBig(dynamics && dynamics.resource_unit);
      if (!row || unit <= 0n) throw new Error("Could not load the resource credit cost.");
      const count = (counts[key] || 0n) * unit;
      const pool = intBig(pools[key] && pools[key].pool);
      const share = shareByName[key] || 0n;
      const slice = (regen * share) / 10000n;
      total += rcCurveCost(row.price_curve_params, pool, count, slice);
    }
    return total;
  }

  function rcManaSnapshot(rcResult, nowSec) {
    const list = rcResult && rcResult.rc_accounts;
    const rcAccount = Array.isArray(list) && list.length ? list[0] : null;
    if (!rcAccount) return { current: null, max: null, percent: null };
    const max = intBig(rcAccount.max_rc);
    const current = rcCurrentMana(rcAccount, nowSec);
    let percent = 0;
    let rechargeSeconds = null;
    if (max > 0n) {
      percent = Number((current * 100n + max / 2n) / max);
      if (!Number.isFinite(percent) || percent <= 0) percent = 0;
      else if (percent >= 100) percent = 100;
      if (current >= max) rechargeSeconds = 0;
      else {
        const regen = BigInt(HIVE_RC_REGEN_TIME);
        const missing = max - current;
        const seconds = (missing * regen + max - 1n) / max;
        rechargeSeconds =
          seconds > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(seconds);
      }
    }
    return {
      current: current.toString(),
      max: max.toString(),
      percent: percent,
      rechargeSeconds: rechargeSeconds,
    };
  }

  function rcPropsReady(props) {
    return Boolean(
      props &&
        props.total_vesting_shares != null &&
        props.available_account_subsidies != null &&
        vestAmountRaw(props.total_vesting_shares) > 0n
    );
  }

  function rcAccountReady(account, name) {
    return Boolean(
      account && name && accountName(account.name) === name && account.pending_claimed_accounts != null
    );
  }

  // Current resource credits, when a name is given, and the RC price of a
  // typical upvote, post, comment, transfer, account creation, and Splinterlands battle.
  // known.account and known.props are the open wallet. Those two calls are skipped
  // when that snapshot is already loaded. Curves, pools, the share split, and the
  // raw mana bar are not stored on the page.
  async function operationRcOverview(username, known) {
    const name = accountName(username);
    const now = Math.floor(Date.now() / 1000);
    const supplied = known && typeof known === "object" ? known : null;
    const accountReady = rcAccountReady(supplied && supplied.account, name);
    const propsReady = rcPropsReady(supplied && supplied.props);
    const rcCall = name
      ? hiveRpc("rc_api.find_rc_accounts", { accounts: [name] }, true).catch(() => null)
      : Promise.resolve(null);
    const accountCall =
      !name || accountReady
        ? Promise.resolve(accountReady ? [supplied.account] : null)
        : hiveRpc("condenser_api.get_accounts", [[name]], true).catch(() => null);
    const propsCall = propsReady
      ? Promise.resolve(supplied.props)
      : hiveRpc("condenser_api.get_dynamic_global_properties", [], true);
    const [params, pools, props, statsWrap, rcResult, accounts] = await Promise.all([
      hiveRpc("rc_api.get_resource_params", {}, true),
      hiveRpc("rc_api.get_resource_pool", {}, true),
      propsCall,
      hiveRpc("rc_api.get_rc_stats", {}, true),
      rcCall,
      accountCall,
    ]);
    if (!props) throw new Error("Could not load the resource credit cost.");
    const names = params && params.resource_names;
    const shareByName = rcShareByName(statsWrap, names);
    const regenDiv = BigInt(Math.floor(HIVE_RC_REGEN_TIME / HIVE_BLOCK_INTERVAL));
    const regen = regenDiv > 0n ? vestAmountRaw(props.total_vesting_shares) / regenDiv : 0n;
    if (regen <= 0n) throw new Error("Could not load the resource credit cost.");
    const sizeInfo = params && params.size_info;
    const costOf = function (spec) {
      return pricedOperationRc(params, pools, regen, shareByName, operationResourceCounts(sizeInfo, spec));
    };
    const findBytes = customJsonTxBytes(RC_FIND_MATCH_ID, RC_FIND_MATCH_JSON, RC_BATTLE_ACCOUNT_CHARS);
    const submitBytes = customJsonTxBytes(RC_SUBMIT_TEAM_ID, RC_SUBMIT_TEAM_JSON, RC_BATTLE_ACCOUNT_CHARS);
    const battle =
      costOf({ history: findBytes, state: "tx", exec: "custom_json_time" }) +
      costOf({ history: submitBytes, state: "tx", exec: "custom_json_time" });
    // One zero-fee claim_account. Full regen, same as the claim dialog.
    // The other rows use the share split and do not create accounts.
    const creatorChars = name ? name.length : RC_BATTLE_ACCOUNT_CHARS;
    const accountCost = claimTxRcCost(1, creatorChars, params, pools, regen);
    const accountList = Array.isArray(accounts) ? accounts[0] : null;
    const creator = accountList && name && accountName(accountList.name) === name ? accountList : null;
    const accountCap = claimAccountCap(creator, props, creatorChars);
    const mana = rcManaSnapshot(rcResult, now);
    const accountLeft =
      mana.current == null
        ? null
        : claimAccountsAffordable(
            BigInt(mana.current),
            accountCap.cap,
            creatorChars,
            params,
            pools,
            regen
          );
    return {
      current: mana.current,
      max: mana.max,
      percent: mana.percent,
      rechargeSeconds: mana.rechargeSeconds,
      rows: [
        {
          id: "upvote",
          label: "Upvote",
          cost: costOf({ history: RC_VOTE_HISTORY_BYTES, state: "vote", exec: "vote_time" }).toString(),
        },
        {
          id: "post",
          label: "Post",
          cost: costOf({
            history: RC_POST_HISTORY_BYTES,
            state: "comment",
            permlink: RC_POST_PERMLINK_CHARS,
            exec: "comment_time",
          }).toString(),
        },
        {
          id: "comment",
          label: "Comment",
          cost: costOf({
            history: RC_COMMENT_HISTORY_BYTES,
            state: "comment",
            permlink: RC_COMMENT_PERMLINK_CHARS,
            exec: "comment_time",
          }).toString(),
        },
        {
          id: "transfer",
          label: "Transfer",
          cost: costOf({
            history: RC_TRANSFER_HISTORY_BYTES,
            market: RC_TRANSFER_HISTORY_BYTES,
            state: "tx",
            exec: "transfer_time",
          }).toString(),
        },
        {
          id: "account",
          label: "Account creation",
          cost: accountCost.toString(),
          left: accountLeft,
        },
        { id: "battle", label: "Splinterlands battle", cost: battle.toString() },
      ],
    };
  }

  const POLLS_API = "https://polls.hivehub.dev";

  function pollsQueryValue(value) {
    return encodeURIComponent(String(value || ""));
  }

  async function pollsFetch(path) {
    let response;
    try {
      response = await fetch(POLLS_API + path, {
        headers: { Accept: "application/json" },
      });
    } catch (err) {
      throw new Error("Poll results are unavailable.");
    }
    if (!response.ok) throw new Error("Poll results are unavailable.");
    return response.json();
  }

  async function getPollRecord(author, permlink) {
    const rows = await pollsFetch(
      "/polls?author=eq." +
        pollsQueryValue(author) +
        "&permlink=eq." +
        pollsQueryValue(permlink) +
        "&select=id,question,preferred_interpretation,token,end_time,max_choices_voted,allow_vote_changes,trx_id,filter_account_age_days,created&limit=1"
    );
    return Array.isArray(rows) && rows[0] ? rows[0] : null;
  }

  async function getPollChoices(pollId) {
    const rows = await pollsFetch(
      "/poll_choices?poll_id=eq." +
        encodeURIComponent(String(pollId)) +
        "&select=choice_num,choice_text&order=choice_num.asc"
    );
    return Array.isArray(rows) ? rows : [];
  }

  // Account counts and Hive Power are separate indexed calls. They do not
  // download the voter list.
  async function getPollTallies(author, permlink, mode) {
    const fn = mode === "hp" ? "top_choices_by_hp" : "top_choices_by_num_votes";
    const rows = await pollsFetch(
      "/rpc/" +
        fn +
        "?v_author=" +
        pollsQueryValue(author) +
        "&v_permlink=" +
        pollsQueryValue(permlink) +
        "&v_limit=50"
    );
    return Array.isArray(rows) ? rows : [];
  }

  async function getPollAccountVote(pollId, account) {
    const rows = await pollsFetch(
      "/poll_votes?poll_id=eq." +
        encodeURIComponent(String(pollId)) +
        "&account=eq." +
        pollsQueryValue(account) +
        "&select=choices&limit=1"
    );
    if (!Array.isArray(rows) || !rows[0] || !Array.isArray(rows[0].choices)) return [];
    return rows[0].choices.map(Number).filter((n) => n > 0);
  }

  // choices plus the index time of this account's current vote. Null when they have no row.
  async function getPollVoteStamp(pollId, account) {
    const rows = await pollsFetch(
      "/poll_votes?poll_id=eq." +
        encodeURIComponent(String(pollId)) +
        "&account=eq." +
        pollsQueryValue(account) +
        "&select=choices,voted_at&limit=1"
    );
    if (!Array.isArray(rows) || !rows[0]) return null;
    const row = rows[0];
    const choices = Array.isArray(row.choices)
      ? row.choices.map(Number).filter((n) => n > 0)
      : [];
    return { choices, votedAt: hiveTimeMs(row.voted_at) };
  }

  // One page of accounts that included this choice. A short page is the end.
  async function getPollChoiceVotes(pollId, choiceNum, offset) {
    const choice = Math.floor(Number(choiceNum));
    const start = Math.max(0, Math.floor(Number(offset) || 0));
    if (!Number.isFinite(choice) || choice <= 0) return [];
    const rows = await pollsFetch(
      "/poll_votes?poll_id=eq." +
        encodeURIComponent(String(pollId)) +
        "&choices=cs.{" +
        choice +
        "}&select=account&order=account.asc&limit=48&offset=" +
        start
    );
    return Array.isArray(rows) ? rows : [];
  }

  function hiveTimeMs(value) {
    const raw = String(value || "").trim();
    if (!raw) return NaN;
    if (/Z$/i.test(raw) || /[+-]\d{2}:\d{2}$/.test(raw)) return Date.parse(raw);
    return Date.parse(raw + "Z");
  }

  // Returns the 40-character chain id of the comment that created the poll.
  // polls.hivehub.dev stores that id with the first byte removed, and a vote
  // has to send the shortened id. Missed blocks make wall time run ahead of
  // block_number * 3s, so the estimate can land hours early. The window
  // doubles until the headers bracket the comment time, then the matching
  // op is read from that block.
  async function getCommentTrxId(author, permlink, created) {
    const createdMs = hiveTimeMs(created);
    const name = accountName(author);
    const link = String(permlink || "").trim();
    if (!name || !link || !Number.isFinite(createdMs)) return "";
    try {
      const recent = await hiveRpc("account_history_api.get_account_history", {
        account: name,
        start: -1,
        limit: 300,
        operation_filter_low: 2,
        operation_filter_high: 0,
      });
      const history = recent && Array.isArray(recent.history) ? recent.history : [];
      for (let i = 0; i < history.length; i += 1) {
        const row = Array.isArray(history[i]) ? history[i][1] : history[i];
        if (!row) continue;
        const op = row.op;
        const body = op && !Array.isArray(op) ? op.value : Array.isArray(op) ? op[1] : null;
        if (!body) continue;
        if (String(body.author || "").toLowerCase() !== name) continue;
        if (body.permlink !== link) continue;
        const trx = String(row.trx_id || "");
        if (/^[0-9a-fA-F]{40}$/.test(trx)) return trx;
      }
    } catch (err) {
      /* Older nodes omit this filter. The block search below still finds the id. */
    }
    const props = await hiveRpc("condenser_api.get_dynamic_global_properties", []);
    const head = Number(props && props.head_block_number);
    const headMs = hiveTimeMs(props && props.time);
    if (!Number.isFinite(head) || head < 1 || !Number.isFinite(headMs)) return "";
    let lo = head - Math.round((headMs - createdMs) / 3000);
    if (!Number.isFinite(lo)) return "";
    if (lo < 1) lo = 1;
    if (lo > head) lo = head;
    const headerMs = async (blockNum) => {
      const header = await hiveRpc("condenser_api.get_block_header", [blockNum]);
      return hiveTimeMs(header && header.timestamp);
    };
    let hi = lo;
    let loMs = await headerMs(lo);
    let hiMs = loMs;
    if (!Number.isFinite(loMs)) return "";
    let step = 32;
    let guard = 0;
    while (loMs > createdMs && lo > 1 && guard < 24) {
      hi = lo;
      hiMs = loMs;
      lo = Math.max(1, lo - step);
      loMs = await headerMs(lo);
      if (!Number.isFinite(loMs)) return "";
      step *= 2;
      guard += 1;
    }
    step = 32;
    guard = 0;
    while (hiMs < createdMs && hi < head && guard < 24) {
      lo = hi;
      loMs = hiMs;
      hi = Math.min(head, hi + step);
      hiMs = await headerMs(hi);
      if (!Number.isFinite(hiMs)) return "";
      step *= 2;
      guard += 1;
    }
    let spins = 0;
    while (lo < hi && spins < 40) {
      const mid = Math.floor((lo + hi) / 2);
      const midMs = await headerMs(mid);
      if (!Number.isFinite(midMs) || midMs < createdMs) lo = mid + 1;
      else hi = mid;
      spins += 1;
    }
    for (let block = lo - 1; block <= lo + 1; block += 1) {
      if (block < 1) continue;
      const ops = await hiveRpc("condenser_api.get_ops_in_block", [block, false]);
      if (!Array.isArray(ops)) continue;
      for (let i = 0; i < ops.length; i += 1) {
        const entry = ops[i] || {};
        const op = entry.op;
        if (!Array.isArray(op) || op[0] !== "comment" || !op[1]) continue;
        const body = op[1];
        if (String(body.author || "").toLowerCase() !== name) continue;
        if (body.permlink !== link) continue;
        const trx = String(entry.trx_id || "");
        if (/^[0-9a-fA-F]{40}$/.test(trx)) return trx;
      }
    }
    return "";
  }

  global.HiveApi = {
    PAGE_SIZE,
    hiveRpc,
    getNodes: nodeList,
    getKnownNodes,
    getCustomNodes,
    CUSTOM_NODE_LIMIT,
    setActiveNode,
    testNode,
    saveCustomNode,
    addCustomNode,
    removeCustomNode,
    getRankedPosts,
    getDiscussion,
    getPost,
    getAccountPosts,
    getProfile,
    getFollowers,
    getFollowing,
    listAllSubscriptions,
    isCommunityName,
    getCommunity,
    listSubscribers,
    listCommunityRoles,
    listCommunities,
    unreadNotifications,
    accountNotifications,
    getAccounts,
    lookupAccounts,
    listAccountReputations,
    getTrendingTags,
    getDynamicGlobalProperties,
    getActiveVotes,
    getRebloggedBy,
    getContent,
    getRewardFund,
    getMedianHistoryPrice,
    getFeedHistory,
    collateralizedHbdPayout,
    estimateVoteRshares,
    rsharesToHbd,
    getAccountResources,
    walletFromAccount,
    getWallet,
    getStakeApr,
    getCommentRevisions,
    getWalletHistory,
    getAccountHistory,
    getSavingsWithdrawFrom,
    getConversionRequests,
    getCollateralizedConversionRequests,
    findRecurrentTransfers,
    getOutgoingVestingDelegations,
    getOutgoingRcDelegations,
    getIncomingHpDelegations,
    getIncomingRcDelegations,
    findRcAccount,
    accountRcPercent,
    rcDelegable,
    claimAccountQuote,
    operationRcOverview,
    parseAsset,
    accountName,
    validAccountName,
    accountNameOrEmpty,
    hiveTimeMs,
    vestsToHive,
    hiveToVests,
    getActiveNode,
    autoSwitch: readAutoSwitch,
    setAutoSwitch,
    getPollRecord,
    getPollChoices,
    getPollTallies,
    getPollAccountVote,
    getPollVoteStamp,
    getPollChoiceVotes,
    getCommentTrxId,
  };
})(window);
