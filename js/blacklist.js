/**
 * Site blacklist.
 *
 * Each entry is [id, hide, reason].
 *   id: a Hive username, or a post permalink (@author/permlink)
 *   hide: true removes that user or post. false leaves the user visible
 *         and collapses their posts and comments.
 *   reason: reason or source
 *
 */
var cs77_blacklist_users = [
  // ["exampleuser", true, ""],
  // ["exampleuser", false, "hiveio"],
];

var cs77_blacklist_posts = [
  // ["@exampleuser/example-post", true, ""],
  // ["@exampleuser/example-post", false, "hiveio"],
];

var Cs77Blacklist = (function () {
  var MODERATION_MESSAGE = "content hidden by the blacklist";
  var HIVEIO_MESSAGE = "content hidden due to spam, phishing, or identity theft";

  function normUser(name) {
    return HiveApi.accountName(name);
  }

  function postKey(author, permlink) {
    var a = normUser(author);
    var p = String(permlink || "")
      .trim()
      .toLowerCase()
      .replace(/^\/+|\/+$/g, "");
    if (!a || !p) return "";
    return a + "/" + p;
  }

  // Accepts @user/permlink or a full URL. Query, hash, and a trailing slash are ignored.
  function parsePostLink(link) {
    var s = String(link || "").trim().replace(/\\/g, "/");
    var hash = s.indexOf("#");
    if (hash >= 0) s = s.slice(0, hash);
    var query = s.indexOf("?");
    if (query >= 0) s = s.slice(0, query);
    try {
      s = decodeURIComponent(s);
    } catch (err) {}
    s = s.toLowerCase().replace(/^\/+|\/+$/g, "");
    var at = s.lastIndexOf("@");
    if (at >= 0) s = s.slice(at + 1);
    s = s.replace(/^\/+|\/+$/g, "");
    var slash = s.indexOf("/");
    if (slash < 1) return "";
    return postKey(s.slice(0, slash), s.slice(slash + 1));
  }

  function readEntry(item) {
    if (!Array.isArray(item) || !item.length) return null;
    var id = item[0];
    if (id == null || String(id).trim() === "") return null;
    return {
      id: id,
      hide: item.length < 2 || item[1] !== false,
      reason: item.length > 2 && item[2] != null ? item[2] : "",
    };
  }

  function reasonMessage(reason) {
    var text = String(reason == null ? "" : reason).trim();
    if (text.toLowerCase() === "hiveio") return HIVEIO_MESSAGE;
    if (text) return text;
    return MODERATION_MESSAGE;
  }

  function findIn(list, match) {
    var rows = list || [];
    for (var i = 0; i < rows.length; i++) {
      var entry = readEntry(rows[i]);
      if (entry && match(entry)) return entry;
    }
    return null;
  }

  function findUser(name) {
    var n = normUser(name);
    if (!n) return null;
    return findIn(cs77_blacklist_users, function (entry) {
      return normUser(entry.id) === n;
    });
  }

  function findPost(author, permlink) {
    var key = postKey(author, permlink);
    if (!key) return null;
    return findIn(cs77_blacklist_posts, function (entry) {
      return parsePostLink(entry.id) === key;
    });
  }

  // A hard hide wins. A listed post's own reason wins when both are collapsed.
  function postRecord(author, permlink) {
    var user = findUser(author);
    var post = findPost(author, permlink);
    if (user && user.hide) return user;
    if (post) return post;
    return user;
  }

  function collapseOf(entry) {
    if (!entry || entry.hide) return null;
    return {
      reason: String(entry.reason == null ? "" : entry.reason).trim(),
      message: reasonMessage(entry.reason),
    };
  }

  var HIVEIO_STORAGE_KEY = "cs77_hiveio_blacklist";
  var HIVEIO_MAX_AGE_MS = 10 * 60 * 1000;
  var hiveioJob = null;

  function hiveioReason(reason) {
    return String(reason == null ? "" : reason).trim().toLowerCase() === "hiveio";
  }

  function validHiveName(name) {
    if (typeof HiveApi !== "undefined" && typeof HiveApi.accountNameOrEmpty === "function") {
      return HiveApi.accountNameOrEmpty(name);
    }
    var n = normUser(name);
    return /^[a-z][a-z0-9.-]{2,15}$/.test(n) ? n : "";
  }

  function moderationOn() {
    try {
      return typeof CS77_ENABLE_CONTENT_MODERATION !== "undefined" && !!CS77_ENABLE_CONTENT_MODERATION;
    } catch (err) {
      return false;
    }
  }

  function readHiveioCache() {
    try {
      if (typeof localStorage === "undefined") return null;
      var raw = localStorage.getItem(HIVEIO_STORAGE_KEY);
      if (!raw) return null;
      var data = JSON.parse(raw);
      if (!data || !Array.isArray(data.accounts) || typeof data.updatedAt !== "number" || !isFinite(data.updatedAt)) {
        return null;
      }
      var accounts = [];
      var seen = Object.create(null);
      for (var i = 0; i < data.accounts.length; i++) {
        if (typeof data.accounts[i] !== "string") return null;
        var name = validHiveName(data.accounts[i]);
        if (!name || seen[name]) continue;
        seen[name] = true;
        accounts.push(name);
      }
      if (data.accounts.length && !accounts.length) return null;
      return { accounts: accounts, updatedAt: data.updatedAt };
    } catch (err) {
      return null;
    }
  }

  function cacheIsFresh(cache) {
    if (!cache) return false;
    var age = Date.now() - cache.updatedAt;
    return age >= 0 && age < HIVEIO_MAX_AGE_MS;
  }

  function writeHiveioCache(accounts) {
    try {
      localStorage.setItem(
        HIVEIO_STORAGE_KEY,
        JSON.stringify({ accounts: accounts, updatedAt: Date.now() })
      );
    } catch (err) {}
  }

  // A failed or malformed list must not replace the last good names.
  function namesFromFollowList(result) {
    if (!Array.isArray(result)) return null;
    var accounts = [];
    var seen = Object.create(null);
    for (var i = 0; i < result.length; i++) {
      var row = result[i];
      var raw = null;
      if (typeof row === "string") raw = row;
      else if (row && typeof row === "object" && typeof row.name === "string") raw = row.name;
      else return null;
      var name = validHiveName(raw);
      if (!name || seen[name]) continue;
      seen[name] = true;
      accounts.push(name);
    }
    return accounts;
  }

  // Hiveio rows are added, updated, or removed. Any other reason stays put,
  // including its hide flag, and blocks a second hiveio row for that name.
  function syncHiveioUsers(accounts) {
    var wanted = Object.create(null);
    var list = accounts || [];
    for (var i = 0; i < list.length; i++) wanted[list[i]] = true;

    var other = Object.create(null);
    var rows = cs77_blacklist_users;
    for (var j = 0; j < rows.length; j++) {
      var existing = readEntry(rows[j]);
      if (!existing || hiveioReason(existing.reason)) continue;
      var otherName = normUser(existing.id);
      if (otherName) other[otherName] = true;
    }

    var kept = Object.create(null);
    for (var k = rows.length - 1; k >= 0; k--) {
      var entry = readEntry(rows[k]);
      if (!entry || !hiveioReason(entry.reason)) continue;
      var name = normUser(entry.id);
      if (!name || !wanted[name] || kept[name]) {
        rows.splice(k, 1);
        continue;
      }
      kept[name] = true;
      var row = rows[k];
      if (!row || row.length !== 3 || row[0] !== name || row[1] !== false || row[2] !== "hiveio") {
        rows[k] = [name, false, "hiveio"];
      }
    }

    for (var n = 0; n < list.length; n++) {
      var add = list[n];
      if (!add || kept[add] || other[add]) continue;
      rows.push([add, false, "hiveio"]);
      kept[add] = true;
    }
  }

  // A saved list is copied before the request so the first paint can use it.
  // A failed or malformed list leaves that copy in place.
  function refreshHiveioNow() {
    var cached = readHiveioCache();
    if (cached) syncHiveioUsers(cached.accounts);
    if (cacheIsFresh(cached)) return Promise.resolve(true);
    if (typeof HiveApi === "undefined" || typeof HiveApi.hiveRpc !== "function") {
      return Promise.resolve(Boolean(cached));
    }
    return HiveApi.hiveRpc("bridge.get_follow_list", {
      observer: "hiveio",
      follow_type: "blacklisted",
    }).then(
      function (result) {
        var accounts = namesFromFollowList(result);
        if (!accounts) return Boolean(cached);
        writeHiveioCache(accounts);
        syncHiveioUsers(accounts);
        return true;
      },
      function () {
        return Boolean(cached);
      }
    );
  }

  function refreshHiveio(enabled) {
    var on = enabled === true || (enabled !== false && moderationOn());
    if (!on) return Promise.resolve(false);
    if (hiveioJob) return hiveioJob;
    hiveioJob = refreshHiveioNow().then(
      function (applied) {
        hiveioJob = null;
        return applied;
      },
      function () {
        hiveioJob = null;
        return false;
      }
    );
    return hiveioJob;
  }

  return {
    user: function (name) {
      var entry = findUser(name);
      return Boolean(entry && entry.hide);
    },
    post: function (author, permlink) {
      var entry = postRecord(author, permlink);
      return Boolean(entry && entry.hide);
    },
    postCollapse: function (author, permlink) {
      return collapseOf(postRecord(author, permlink));
    },
    refreshHiveio: refreshHiveio,
  };
})();
