/* Embed document for /embed/@author/permlink. Paints one post or comment card.
   The host widget that creates the iframe is /js/embed.js. This file does not
   load app.js. */
(function () {
  "use strict";

  var CS77_ENABLE_CONTENT_MODERATION = true;
  var SHOW_NSFW_KEY = "cs77_show_nsfw";
  var ACCOUNT_BAG_PREFIX = "cs77_account:";
  var SESSION_KEY = "cs77_user";
  var AVATAR_DEFAULT_LARGE = "/assets/satoshi.png";
  var AVATAR_DEFAULT_SMALL = "/assets/satoshi-small.png";
  var DOWNVOTE_SHOW_HBD = 0.02;
  var DOWNVOTE_RSHARE_FLOOR = 320000000000;

  var Avatars = (function () {
    var BATCH = 20;
    var cache = new Map();
    var pending = new Map();

    function normalize(name) {
      return HiveApi.accountNameOrEmpty(name);
    }

    function isProfile(value) {
      return Boolean(value && typeof value === "object" && !Array.isArray(value));
    }

    function profileImageOf(account) {
      if (!account || !window.HiveMd) return "";
      var posting = HiveMd.parseJsonMetadata(account.posting_json_metadata);
      var legacy = HiveMd.parseJsonMetadata(account.json_metadata);
      var postingProfile = isProfile(posting && posting.profile) ? posting.profile : null;
      var legacyProfile = isProfile(legacy && legacy.profile) ? legacy.profile : null;
      var image = "";
      if (postingProfile) {
        if (Object.prototype.hasOwnProperty.call(postingProfile, "profile_image")) {
          image = String(postingProfile.profile_image || "").trim();
        }
      } else if (legacyProfile) {
        image = String(legacyProfile.profile_image || "").trim();
      }
      return /^https?:\/\//i.test(image) ? image : "";
    }

    function sizeName(size) {
      if (size === "large") return "large";
      if (size === "medium") return "medium";
      return "small";
    }

    function fallback(size) {
      return sizeName(size) === "small" ? AVATAR_DEFAULT_SMALL : AVATAR_DEFAULT_LARGE;
    }

    function src(name, size) {
      var key = normalize(name);
      var dim = sizeName(size);
      if (!key || !cache.has(key)) {
        return window.HiveMd && HiveMd.avatarBlank ? HiveMd.avatarBlank : fallback(dim);
      }
      var image = profileImageOf(cache.get(key));
      if (image && window.HiveMd) {
        var direct = HiveMd.directAvatarUrl(image, dim);
        if (direct) return direct;
      }
      return fallback(dim);
    }

    function html(name, size, className) {
      var dim = sizeName(size);
      var url = src(name, dim);
      if (!window.HiveMd) return "";
      return HiveMd.lazyAvatarHtml(url, className || "avatar", fallback(dim));
    }

    async function fetchChunk(chunk) {
      var rows = await HiveApi.getAccounts(chunk);
      var got = new Set();
      var list = Array.isArray(rows) ? rows : [];
      var i;
      for (i = 0; i < list.length; i++) {
        var row = list[i];
        var name = normalize(row && row.name);
        if (!name) continue;
        cache.set(name, row);
        got.add(name);
      }
      for (i = 0; i < chunk.length; i++) {
        if (!got.has(chunk[i])) cache.set(chunk[i], null);
      }
    }

    async function fetchNames(names) {
      var i;
      for (i = 0; i < names.length; i += BATCH) {
        var chunk = names.slice(i, i + BATCH);
        try {
          await fetchChunk(chunk);
        } catch (err) {
          /* Leave the chunk uncached so a later prepare can retry. */
        }
      }
    }

    async function prepare(names) {
      var list = Array.isArray(names) ? names : [names];
      var need = [];
      var waits = [];
      var seen = new Set();
      var i;
      for (i = 0; i < list.length; i++) {
        var name = normalize(list[i]);
        if (!name || seen.has(name)) continue;
        seen.add(name);
        if (cache.has(name)) {
          var row = cache.get(name);
          if (!row || !row._avatarOnly) continue;
        }
        if (pending.has(name)) {
          waits.push(pending.get(name));
          continue;
        }
        need.push(name);
      }
      var job = null;
      if (need.length) {
        job = fetchNames(need);
        for (i = 0; i < need.length; i++) pending.set(need[i], job);
        waits.push(job);
      }
      try {
        await Promise.all(waits);
      } finally {
        if (job) {
          for (i = 0; i < need.length; i++) {
            if (pending.get(need[i]) === job) pending.delete(need[i]);
          }
        }
      }
    }

    return { prepare: prepare, html: html };
  })();

  document.addEventListener(
    "error",
    function (event) {
      var el = event.target;
      if (!el || el.tagName !== "IMG") return;
      var fallback = el.getAttribute("data-img-fallback") || el.getAttribute("data-avatar-fallback");
      if (fallback) {
        var current = "";
        var next = "";
        try {
          current = new URL(el.src, location.href).href;
          next = new URL(fallback, location.href).href;
        } catch (err) {
          current = "";
        }
        if (current && next && current !== next) {
          el.src = fallback;
          return;
        }
      }
      if (el.getAttribute("data-img-error") === "remove") el.remove();
    },
    true
  );

  function sessionUser() {
    try {
      return HiveApi.accountNameOrEmpty(sessionStorage.getItem(SESSION_KEY) || "");
    } catch (err) {
      return "";
    }
  }

  function showNsfwContent() {
    try {
      var user = sessionUser();
      if (user) {
        var raw = localStorage.getItem(ACCOUNT_BAG_PREFIX + user);
        if (!raw) return false;
        var data = JSON.parse(raw);
        if (!data || typeof data !== "object" || Array.isArray(data)) return false;
        if (!Object.prototype.hasOwnProperty.call(data, SHOW_NSFW_KEY)) return false;
        return String(data[SHOW_NSFW_KEY]) === "1";
      }
      return localStorage.getItem(SHOW_NSFW_KEY) === "1";
    } catch (err) {
      return false;
    }
  }

  function parseCreatedTs(created) {
    return HiveApi.hiveTimeMs(created);
  }

  function timeAgo(created) {
    var ts = parseCreatedTs(created);
    if (!Number.isFinite(ts)) return "";
    var sec = Math.round((Date.now() - ts) / 1000);
    var abs = Math.abs(sec);
    var rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
    var steps = [
      [60, "second"],
      [60, "minute"],
      [24, "hour"],
      [7, "day"],
      [4.345, "week"],
      [12, "month"],
      [Infinity, "year"],
    ];
    var value = abs;
    var unit = "second";
    var cursor = sec < 0 ? -1 : 1;
    var i;
    for (i = 0; i < steps.length; i++) {
      if (value < steps[i][0]) {
        unit = steps[i][1];
        break;
      }
      value = value / steps[i][0];
    }
    return rtf.format(-cursor * Math.round(value), unit);
  }

  function formatCreated(created) {
    var ts = parseCreatedTs(created);
    if (!Number.isFinite(ts)) return "";
    try {
      return new Intl.DateTimeFormat(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      }).format(new Date(ts));
    } catch (err) {
      return new Date(ts).toLocaleString();
    }
  }

  function metaTimeHtml(created) {
    var rel = timeAgo(created);
    if (!rel) return "";
    var abs = formatCreated(created);
    var pop = abs
      ? '<span class="meta-time-pop" role="tooltip">' + HiveMd.escapeHtml(abs) + "</span>"
      : "";
    return '<span class="meta-time">' + HiveMd.escapeHtml(rel) + pop + "</span>";
  }

  function commentAnchorId(author, permlink) {
    return "@" + String(author || "") + "/" + String(permlink || "");
  }

  function decodeHashFragment(hash) {
    var raw = String(hash == null ? "" : hash);
    if (!raw) return "";
    if (raw.charAt(0) === "#") raw = raw.slice(1);
    if (!raw || raw.charAt(0) === "/") return "";
    try {
      raw = decodeURIComponent(raw);
    } catch (err) {
      /* keep raw */
    }
    return raw;
  }

  function parseCommentFragment(hash) {
    var raw = decodeHashFragment(hash);
    if (!raw) return null;
    var m = raw.match(/^@([a-z0-9.\-]{3,16})\/([^#?\s]+)/i);
    if (!m) return null;
    var author = m[1].toLowerCase();
    var permlink = m[2];
    return { author: author, permlink: permlink, id: commentAnchorId(author, permlink) };
  }

  function isRootPost(post) {
    if (!post || typeof post !== "object") return false;
    var parent = post.parent_author;
    if (parent != null && String(parent).length > 0) return false;
    if (typeof post.depth === "number" && post.depth > 0) return false;
    return Boolean(post.author && post.permlink);
  }

  function postPath(post) {
    return "/@" + post.author + "/" + post.permlink;
  }

  function contentPageUrl(author, permlink) {
    var raw = "/@" + String(author || "").replace(/^@/, "") + "/" + String(permlink || "");
    try {
      return new URL(raw, location.href).href;
    } catch (err) {
      return raw;
    }
  }

  function commentOnRootHref(post) {
    if (!post || isRootPost(post)) return "";
    var author = String(post.author || "")
      .replace(/^@/, "")
      .trim();
    var permlink = String(post.permlink || "").trim();
    if (!author || !permlink) return "";
    var raw = String(post.url || "").trim();
    if (!raw) return "";
    raw = raw.replace(/^https?:\/\/(?:www\.)?(?:hive\.blog|peakd\.com|ecency\.com)\//i, "");
    raw = raw.replace(/^\//, "");
    var at = raw.indexOf("@");
    if (at < 0) return "";
    var rest = raw.slice(at);
    var hashIdx = rest.indexOf("#");
    var pathPart = (hashIdx >= 0 ? rest.slice(0, hashIdx) : rest)
      .split("?")[0]
      .replace(/\/+$/, "");
    if (!pathPart) return "";
    var self = "@" + author.toLowerCase() + "/" + permlink.toLowerCase();
    if (pathPart.toLowerCase() === self) return "";
    var parsed = parseCommentFragment(hashIdx >= 0 ? rest.slice(hashIdx) : "");
    var same =
      parsed &&
      parsed.author === author.toLowerCase() &&
      String(parsed.permlink).toLowerCase() === permlink.toLowerCase();
    var hash = "#" + (same ? parsed.id : commentAnchorId(author, permlink));
    return "/" + pathPart + hash;
  }

  function embedOpenUrl(post) {
    var threaded = commentOnRootHref(post);
    var raw = threaded || postPath(post);
    try {
      return new URL(raw, location.href).href;
    } catch (err) {
      return raw;
    }
  }

  function parsePayoutAmount(value) {
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (!value) return NaN;
    var m = String(value).match(/-?[\d.]+/);
    return m ? Number(m[0]) : NaN;
  }

  function payoutAmount(post) {
    var n = parsePayoutAmount(post && post.payout);
    if (Number.isFinite(n)) return n;
    var pending = parsePayoutAmount(post && post.pending_payout_value);
    if (Number.isFinite(pending)) return pending;
    var total = parsePayoutAmount(post && post.total_payout_value);
    var curator = parsePayoutAmount(post && post.curator_payout_value);
    return (Number.isFinite(total) ? total : 0) + (Number.isFinite(curator) ? curator : 0);
  }

  function roundHbd(value) {
    var n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.round(n * 100) / 100;
  }

  function payoutBeneficiaryList(post) {
    var list = post && post.beneficiaries;
    if (!Array.isArray(list)) return [];
    var out = [];
    var i;
    for (i = 0; i < list.length; i++) {
      var row = list[i];
      var account = String((row && row.account) || "")
        .replace(/^@/, "")
        .trim()
        .toLowerCase();
      var weight = Number(row && row.weight);
      if (!account || !Number.isFinite(weight) || weight <= 0) continue;
      out.push({ account: account, weight: weight });
    }
    return out;
  }

  function payoutDeclined(post) {
    if (!post || post.max_accepted_payout == null || post.max_accepted_payout === "") return false;
    var max = parsePayoutAmount(post.max_accepted_payout);
    return Number.isFinite(max) && max <= 0;
  }

  function payoutBurned(post) {
    var list = payoutBeneficiaryList(post);
    var i;
    for (i = 0; i < list.length; i++) {
      if (list[i].account === "null" && list[i].weight >= 10000) return true;
    }
    return false;
  }

  function payoutFigures(post) {
    var declined = payoutDeclined(post);
    return {
      declined: declined,
      burned: !declined && payoutBurned(post),
      total: roundHbd(payoutAmount(post)),
    };
  }

  function payoutTotalHtml(figures) {
    var n = figures.total.toFixed(2);
    if (figures.burned) {
      return '<span class="payout-mark" aria-hidden="true">🔥</span><span class="payout-amount">' + n + "</span>";
    }
    return '<span class="payout-amount">H ' + n + "</span>";
  }

  function votePolarity(vote) {
    if (!vote || typeof vote !== "object") return 0;
    if (vote.percent != null && vote.percent !== "") {
      var p = Number(vote.percent);
      if (Number.isFinite(p) && p !== 0) return p < 0 ? -1 : 1;
    }
    var r = Number(vote.rshares);
    if (Number.isFinite(r) && r !== 0) return r < 0 ? -1 : 1;
    return 0;
  }

  function downvoteCountOf(post) {
    var votes = post && post.active_votes;
    if (!Array.isArray(votes)) return 0;
    var n = 0;
    var i;
    for (i = 0; i < votes.length; i++) {
      if (votePolarity(votes[i]) === -1) n += 1;
    }
    return n;
  }

  function upvoteCountOf(post) {
    var down = downvoteCountOf(post);
    if (post && post.stats && post.stats.total_votes != null) {
      return Math.max(0, (Number(post.stats.total_votes) || 0) - down);
    }
    var votes = post && post.active_votes;
    if (Array.isArray(votes)) {
      var n = 0;
      var i;
      for (i = 0; i < votes.length; i++) {
        if (votePolarity(votes[i]) === 1) n += 1;
      }
      return n;
    }
    var total = post && post.stats && post.stats.total_votes != null ? Number(post.stats.total_votes) || 0 : 0;
    return total;
  }

  function sessionVoteSign(post) {
    var user = sessionUser();
    if (!user || !post || !Array.isArray(post.active_votes)) return 0;
    var i;
    for (i = 0; i < post.active_votes.length; i++) {
      var vote = post.active_votes[i];
      if (HiveApi.accountName(vote && vote.voter) === user) return votePolarity(vote);
    }
    return 0;
  }

  function voteRshares(vote) {
    var r = Number(vote && vote.rshares);
    return Number.isFinite(r) ? r : 0;
  }

  function totalVoteRshares(votes) {
    var sum = 0;
    var list = Array.isArray(votes) ? votes : [];
    var i;
    for (i = 0; i < list.length; i++) sum += voteRshares(list[i]);
    return sum;
  }

  function downvoteRsharesAbs(post) {
    var votes = post && post.active_votes;
    if (!Array.isArray(votes)) return 0;
    var neg = 0;
    var i;
    for (i = 0; i < votes.length; i++) {
      var rs = Number(votes[i] && votes[i].rshares);
      if (Number.isFinite(rs) && rs < 0) neg -= rs;
    }
    return neg;
  }

  var hbdPerRshare = 0;

  function downvoteValueNotable(post) {
    var neg = downvoteRsharesAbs(post);
    if (neg <= 0) return false;
    var payout = payoutAmount(post);
    var net = Number(post && post.net_rshares);
    if ((!Number.isFinite(net) || net <= 0) && payout > 0) {
      var summed = totalVoteRshares(post.active_votes);
      if (summed > 0) net = summed;
    }
    if (Number.isFinite(net) && net > 0 && payout > 0) {
      hbdPerRshare = payout / net;
      return (payout * neg) / net > DOWNVOTE_SHOW_HBD;
    }
    if (hbdPerRshare > 0) return neg * hbdPerRshare > DOWNVOTE_SHOW_HBD;
    return neg >= DOWNVOTE_RSHARE_FLOOR;
  }

  function downvoteCountLabel(n) {
    return "▼ " + n;
  }

  function accessPlain(value) {
    return String(value || "").replace(/\s+/g, " ").trim();
  }

  function accessCount(n, one, many, target) {
    var count = Math.max(0, Number(n) || 0);
    var text = accessPlain(target);
    return count + " " + (count === 1 ? one : many) + (text ? " on " + text : "");
  }

  function reputationHtml(rep) {
    var n = Math.floor(Number(rep) || 0);
    return '<span class="meta-rep"><span class="sr-only">reputation </span>' + n + "</span>";
  }

  function normalizeRouteTag(raw) {
    var tag = String(raw || "")
      .replace(/^#/, "")
      .trim()
      .toLowerCase();
    if (!tag || tag.length > 24) return "";
    if (!/^[a-z0-9][a-z0-9-]*$/.test(tag)) return "";
    return tag;
  }

  function isCommunityName(raw) {
    if (window.HiveApi && typeof HiveApi.isCommunityName === "function") {
      return HiveApi.isCommunityName(raw);
    }
    return /^hive-\d+$/i.test(String(raw || "").trim());
  }

  function normalizeCommunityName(raw) {
    var name = String(raw || "")
      .trim()
      .replace(/^@/, "")
      .replace(/^c\//i, "")
      .toLowerCase();
    return isCommunityName(name) ? name : "";
  }

  function communityNameOf(post) {
    var community = normalizeCommunityName(post && post.community);
    if (community) return community;
    return normalizeCommunityName(post && post.category);
  }

  function tagsOf(post) {
    var meta = HiveMd.parseJsonMetadata(post.json_metadata);
    var tags = meta.tags;
    if (typeof tags === "string") tags = tags.split(/[\s,]+/);
    if (!Array.isArray(tags)) tags = [];
    var cat = post.category || post.community;
    if (cat && tags.indexOf(cat) === -1) tags = [cat].concat(tags);
    return tags
      .map(function (t) {
        return String(t).replace(/^#/, "").trim();
      })
      .filter(function (t, i, arr) {
        return t && arr.indexOf(t) === i;
      })
      .slice(0, 10);
  }

  function postHasNsfw(post) {
    if (!post) return false;
    var tags = tagsOf(post);
    var i;
    for (i = 0; i < tags.length; i++) {
      if (String(tags[i]).toLowerCase() === "nsfw") return true;
    }
    var meta = HiveMd.parseJsonMetadata(post.json_metadata);
    var raw = meta && meta.tags;
    var list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[\s,]+/) : [];
    for (i = 0; i < list.length; i++) {
      if (String(list[i]).replace(/^#/, "").trim().toLowerCase() === "nsfw") return true;
    }
    return false;
  }

  function cardThumbWidth() {
    var retina = false;
    try {
      retina = window.devicePixelRatio > 1;
      if (!retina && window.matchMedia) {
        retina = window.matchMedia("(min-resolution: 1.5dppx)").matches;
      }
    } catch (err) {
      retina = false;
    }
    return retina ? 1280 : 640;
  }

  function cardThumbSrc(url) {
    var raw = String(url || "").trim();
    if (!raw) return "";
    if (/\.gif(?:$|[?#])/i.test(raw)) return HiveMd.directImageUrl(raw, 0);
    return HiveMd.directImageUrl(raw, cardThumbWidth());
  }

  function feedPlayerKind(html) {
    var s = String(html || "");
    if (/<video\b/i.test(s)) return "file";
    if (/youtube(?:-nocookie)?\.com\/embed\//i.test(s)) return "youtube";
    if (/play\.3speak\.tv\//i.test(s)) return "3speak";
    if (/player\.vimeo\.com\/video\//i.test(s)) return "vimeo";
    if (/rumble\.com\/embed\//i.test(s)) return "rumble";
    if (/peertube\.tv\/videos\/embed\/|blurt\.media\/videos\/embed\//i.test(s)) return "peertube";
    if (/play\.d\.tube\//i.test(s)) return "dtube";
    if (/odysee\.com\/\$\/embed\//i.test(s)) return "odysee";
    if (/skatehype\.com\/ifplay\.php/i.test(s)) return "skatehype";
    if (/tiktok\.com\/player\//i.test(s)) return "tiktok";
    if (/player\.twitch\.tv\/|clips\.twitch\.tv\/embed/i.test(s)) return "twitch";
    if (/class="imgur-embed"/.test(s)) return "";
    if (/<iframe\b/i.test(s)) return "iframe";
    return "";
  }

  function embedMarkHtml() {
    return '<span class="embed-mark" aria-hidden="true"><svg class="embed-mark-logo" viewBox="0 0 128 128" width="36" height="36"><polygon points="108,64 86,102.11 42,102.11 20,64 42,25.89 86,25.89" fill="none" stroke="currentColor" stroke-width="5.5" stroke-linejoin="miter"></polygon></svg></span>';
  }

  function embedCommunityHtml(post) {
    var name = communityNameOf(post);
    if (name) {
      var text = (post && post.community_title) || name;
      return '<span class="community">' + HiveMd.escapeHtml(text) + "</span>";
    }
    if (!isRootPost(post)) return "";
    var tag = normalizeRouteTag(post && post.category) || normalizeRouteTag(post && post.community);
    if (tag && !isCommunityName(tag)) {
      return '<span class="community">' + HiveMd.escapeHtml(tag) + "</span>";
    }
    return "";
  }

  function embedTitleText(post) {
    if (isRootPost(post)) return String((post && post.title) || "").trim() || "(untitled)";
    var own = String((post && post.title) || "").trim();
    if (own) return own;
    var rootTitle = String((post && post.root_title) || "").trim();
    if (rootTitle) return "RE: " + rootTitle;
    return "Comment";
  }

  function embedExcerptText(post) {
    var root = isRootPost(post);
    var result = HiveMd.excerpt(post, root ? 220 : 360, {
      preserveLineBreaks: false,
      maxLines: root ? 3 : 6,
    });
    var holder = document.createElement("div");
    holder.innerHTML = result.html || "";
    return (holder.textContent || "").replace(/\s+/g, " ").trim();
  }

  function embedImageHtml(post) {
    if (!showNsfwContent() && postHasNsfw(post)) return "";
    var img = HiveMd.extractImage(post);
    if (!img) return "";
    return '<img class="card-thumb" src="' + HiveMd.escapeHtml(cardThumbSrc(img)) + '" alt="" data-img-error="remove">';
  }

  function embedImgurHtml(post) {
    if (!showNsfwContent() && postHasNsfw(post)) return "";
    var html = HiveMd.previewVideo(post);
    if (!html || html.indexOf("imgur-embed") === -1) return "";
    return html;
  }

  function embedSpeakSrc(src) {
    var next = String(src || "").replace(/([?&])autoplay=[^&]*/gi, "$1autoplay=0");
    if (/[?&]autoplay=0(?:&|$)/.test(next)) return next;
    return next + (next.indexOf("?") === -1 ? "?" : "&") + "autoplay=0";
  }

  function embedSpeakHtml(post) {
    if (!showNsfwContent() && postHasNsfw(post)) return "";
    var html = HiveMd.previewVideo(post);
    if (!html || feedPlayerKind(html) !== "3speak") return "";
    var paused = String(html).replace(/\bsrc="([^"]*)"/i, function (_full, src) {
      return 'src="' + embedSpeakSrc(src) + '"';
    });
    return '<div class="card-video embed-speak">' + paused + "</div>";
  }

  function embedFileVideoHtml(post) {
    if (!showNsfwContent() && postHasNsfw(post)) return "";
    var html = HiveMd.previewVideo(post);
    if (!html || feedPlayerKind(html) !== "file") return "";
    return '<div class="card-video embed-file">' + html + "</div>";
  }

  function embedMetaHtml(post, opts) {
    var name = String(post.author || "").replace(/^@/, "");
    var rep = Math.floor(HiveMd.displayReputation(post.author_reputation));
    var avatar = opts && opts.avatar === false ? "" : Avatars.html(name, "small");
    var community = opts && opts.community === false ? "" : embedCommunityHtml(post);
    return (
      '<div class="card-meta"><span class="embed-meta"><span class="author-link">' +
      avatar +
      '<span class="author-name">@' +
      HiveMd.escapeHtml(name) +
      '</span></span><span class="meta-sep">·</span>' +
      reputationHtml(rep) +
      community +
      metaTimeHtml(post.created) +
      "</span>" +
      embedMarkHtml() +
      "</div>"
    );
  }

  function reblogCountOf(post) {
    var n = Number(post && post.reblogs);
    if (Number.isFinite(n) && n >= 0) return n;
    var list = post && post.reblogged_by;
    if (Array.isArray(list)) return list.length;
    return 0;
  }

  function reblogIconHtml() {
    return (
      '<svg class="reblog-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><g fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="miter" stroke-linecap="square">' +
      '<polyline points="5,12 5,4.4 18.2,4.4"/>' +
      '<polyline points="14.6,1.2 18.2,4.4 14.6,7.6"/>' +
      '<polyline points="19,12 19,19.6 5.8,19.6"/>' +
      '<polyline points="9.4,22.8 5.8,19.6 9.4,16.4"/>' +
      "</g></svg>"
    );
  }

  function zapMarkSvg() {
    return (
      '<svg class="zap-mark" viewBox="0 0 32 32" aria-hidden="true" focusable="false">' +
      '<path fill="currentColor" d="M18.6 2 9 16.4h5.6L12.4 29.6 23.4 15.2h-5.6L18.6 2z"/>' +
      "</svg>"
    );
  }

  function embedStatsHtml(post) {
    var upCount = upvoteCountOf(post);
    var downCount = downvoteCountOf(post);
    var sign = sessionVoteSign(post);
    var showDown = downvoteValueNotable(post);
    var downHidden = showDown ? "" : " hidden";
    var upVoted = sign === 1 ? " is-voted" : "";
    var downVoted = sign === -1 ? " is-voted" : "";
    var comments = Number(post.children) || 0;
    var bits = [
      '<span class="vote-wrap vote-pills"><span class="vote-pair"><span class="vote-btn stat-pill' +
        upVoted +
        '">▲</span><span class="vote-count-btn stat-pill"><span class="vote-n">' +
        upCount +
        '</span></span></span><span class="vote-count-btn stat-pill' +
        downVoted +
        '" data-vote-dir="down"' +
        downHidden +
        '><span class="downvote-n">' +
        downvoteCountLabel(downCount) +
        "</span></span></span>",
      '<span class="zap-stat-btn stat-pill">' + zapMarkSvg() + "</span>",
      '<span class="comment-n comment-count-link"><span class="sr-only">' +
        HiveMd.escapeHtml(accessCount(comments, "comment", "comments", "")) +
        '</span><span aria-hidden="true">C ' +
        comments +
        "</span></span>",
    ];
    if (isRootPost(post)) {
      bits.push(
        '<span class="reblog-wrap"><span class="reblog-btn stat-pill">' +
          reblogIconHtml() +
          '<span class="reblog-n">' +
          reblogCountOf(post) +
          "</span></span></span>"
      );
    }
    var figures = payoutFigures(post);
    var mode = figures.burned ? " is-burned" : figures.declined ? " is-declined" : "";
    bits.push(
      '<span class="payout stat-pill' +
        mode +
        '"><span class="payout-value">' +
        payoutTotalHtml(figures) +
        "</span></span>"
    );
    return '<div class="card-stats embed-stats">' + bits.join("") + "</div>";
  }

  function embedCardHtml(post) {
    var href = HiveMd.escapeHtml(embedOpenUrl(post));
    var author = HiveMd.escapeHtml(post.author || "");
    var permlink = HiveMd.escapeHtml(post.permlink || "");
    var excerpt = embedExcerptText(post);
    var excerptHtml = excerpt ? '<p class="card-excerpt">' + HiveMd.escapeHtml(excerpt) + "</p>" : "";
    var speak = embedSpeakHtml(post);
    var file = speak ? "" : embedFileVideoHtml(post);
    var imgur = speak || file ? "" : embedImgurHtml(post);
    var media = speak || file || imgur || embedImageHtml(post);
    var inner =
      embedMetaHtml(post) +
      "<h2>" +
      HiveMd.escapeHtml(embedTitleText(post)) +
      "</h2>" +
      excerptHtml +
      media +
      embedStatsHtml(post);
    if (!speak && !file && !imgur) {
      return (
        '<a class="post-card embed-card" href="' +
        href +
        '" target="_blank" rel="noopener noreferrer" data-author="' +
        author +
        '" data-permlink="' +
        permlink +
        '">' +
        inner +
        "</a>"
      );
    }
    var label = HiveMd.escapeHtml(embedTitleText(post));
    return (
      '<article class="post-card embed-card" data-author="' +
      author +
      '" data-permlink="' +
      permlink +
      '"><a class="embed-hit" href="' +
      href +
      '" target="_blank" rel="noopener noreferrer" aria-label="' +
      label +
      '"></a>' +
      inner +
      "</article>"
    );
  }

  function embedMessageHtml(author, permlink, message) {
    var name = String(author || "").replace(/^@/, "");
    var link = String(permlink || "");
    var href = HiveMd.escapeHtml(name && link ? contentPageUrl(name, link) : "/");
    return (
      '<a class="post-card embed-card" href="' +
      href +
      '" target="_blank" rel="noopener noreferrer"><div class="card-meta">' +
      embedMarkHtml() +
      '</div><p class="embed-status">' +
      HiveMd.escapeHtml(message) +
      "</p></a>"
    );
  }

  function isBlacklistedPost(post) {
    if (!CS77_ENABLE_CONTENT_MODERATION) return false;
    if (typeof Cs77Blacklist === "undefined") return false;
    if (post && typeof post === "object") return Cs77Blacklist.post(post.author, post.permlink);
    return false;
  }

  function blacklistCollapse(post) {
    if (!CS77_ENABLE_CONTENT_MODERATION) return null;
    if (!post || typeof Cs77Blacklist === "undefined" || typeof Cs77Blacklist.postCollapse !== "function") {
      return null;
    }
    return Cs77Blacklist.postCollapse(post.author, post.permlink);
  }

  function embedCollapsedHtml(post, message) {
    var href = HiveMd.escapeHtml(embedOpenUrl(post));
    var author = HiveMd.escapeHtml(post.author || "");
    var permlink = HiveMd.escapeHtml(post.permlink || "");
    return (
      '<a class="post-card embed-card is-muted" href="' +
      href +
      '" target="_blank" rel="noopener noreferrer" data-author="' +
      author +
      '" data-permlink="' +
      permlink +
      '">' +
      embedMetaHtml(post, { avatar: false, community: false }) +
      '<p class="muted-notice"><span>' +
      HiveMd.escapeHtml(message || "content hidden due to moderation") +
      "</span></p></a>"
    );
  }

  var embedGen = 0;
  var embedSizeObserver = null;
  var embedSizeLast = 0;
  var embedLoaded = null;

  function postEmbedSize() {
    if (!document.documentElement.classList.contains("is-embed") || window.parent === window) return;
    var app = document.querySelector(".app");
    if (!app) return;
    var height = Math.ceil(app.getBoundingClientRect().height);
    if (height < 1 || height === embedSizeLast) return;
    embedSizeLast = height;
    window.parent.postMessage({ type: "cs77-embed-size", height: height }, "*");
  }

  function watchEmbedSize() {
    if (!document.documentElement.classList.contains("is-embed")) return;
    var app = document.querySelector(".app");
    if (app && typeof ResizeObserver === "function") {
      if (!embedSizeObserver) {
        embedSizeObserver = new ResizeObserver(function () {
          postEmbedSize();
        });
      }
      embedSizeObserver.observe(app);
    }
    postEmbedSize();
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(postEmbedSize);
  }

  function setTitle(title) {
    document.title = title || "CyberSpace77";
  }

  function paint(html) {
    var view = document.getElementById("view");
    if (!view) return;
    view.innerHTML = html;
    watchEmbedSize();
  }

  function parseEmbedRoute() {
    var path = location.pathname || "/";
    try {
      path = decodeURIComponent(path);
    } catch (err) {
      /* keep raw */
    }
    var parts = path.split("/").filter(Boolean);
    if (parts[0] === "embed.html") parts.shift();
    if (!parts.length || parts[0].toLowerCase() !== "embed") return null;
    if (parts.length === 3 && parts[1].charAt(0) === "@") {
      var author = parts[1].slice(1).toLowerCase();
      var permlink = parts[2];
      if (/^[a-z0-9.\-]{3,16}$/.test(author) && permlink && permlink.indexOf("..") === -1) {
        return { author: author, permlink: permlink };
      }
    }
    return null;
  }

  async function renderEmbed(author, permlink) {
    var gen = ++embedGen;
    var name = String(author || "")
      .replace(/^@/, "")
      .toLowerCase();
    var link = String(permlink || "");
    setTitle("CyberSpace77");
    paint(embedMessageHtml(name, link, "Loading…"));
    var post = null;
    var failed = false;
    try {
      post = await HiveApi.getPost(name, link);
    } catch (err) {
      failed = true;
    }
    if (gen !== embedGen) return;
    var here = parseEmbedRoute();
    if (!here || here.author !== name || here.permlink !== link) return;
    if (failed) {
      setTitle("CyberSpace77");
      paint(embedMessageHtml(name, link, "Could not load this post."));
      return;
    }
    if (!post || !post.author || !post.permlink || isBlacklistedPost(post)) {
      embedLoaded = post && post.author ? post : null;
      setTitle("Not found — CyberSpace77");
      paint(
        embedMessageHtml(
          name,
          link,
          post && isBlacklistedPost(post) ? "This post is not available." : "This post could not be found."
        )
      );
      return;
    }
    embedLoaded = post;
    var collapse = blacklistCollapse(post);
    if (collapse) {
      setTitle("CyberSpace77");
      paint(embedCollapsedHtml(post, collapse.message));
      return;
    }
    setTitle(embedTitleText(post) + " — CyberSpace77");
    await Avatars.prepare([post.author]);
    if (gen !== embedGen) return;
    if (isBlacklistedPost(post)) {
      setTitle("Not found — CyberSpace77");
      paint(embedMessageHtml(name, link, "This post is not available."));
      return;
    }
    collapse = blacklistCollapse(post);
    if (collapse) {
      setTitle("CyberSpace77");
      paint(embedCollapsedHtml(post, collapse.message));
      return;
    }
    paint(embedCardHtml(post));
  }

  function applyEmbedBlacklist() {
    var post = embedLoaded;
    var route = parseEmbedRoute();
    if (!post || !route || post.author !== route.author || post.permlink !== route.permlink) return;
    var view = document.getElementById("view");
    if (isBlacklistedPost(post)) {
      var unavailable = view && view.querySelector(".embed-status");
      if (unavailable && unavailable.textContent === "This post is not available.") return;
      setTitle("Not found — CyberSpace77");
      paint(embedMessageHtml(post.author, post.permlink, "This post is not available."));
      return;
    }
    var collapse = blacklistCollapse(post);
    if (!collapse) return;
    var card = view && view.querySelector(".post-card");
    if (card && card.classList.contains("is-muted")) return;
    setTitle("CyberSpace77");
    paint(embedCollapsedHtml(post, collapse.message));
  }

  function startEmbedBlacklist() {
    if (!CS77_ENABLE_CONTENT_MODERATION) return;
    if (typeof Cs77Blacklist === "undefined" || typeof Cs77Blacklist.refreshHiveio !== "function") return;
    Cs77Blacklist.refreshHiveio(true).then(function (applied) {
      if (applied) applyEmbedBlacklist();
    }, function () {});
  }

  function prefersReducedMotion() {
    return Boolean(
      window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
  }

  // Same hex as the header logo, at about a third of that speed.
  // Horizontal pointer movement turns it while the pointer is over the card.
  // Leaving snaps it back through the CSS transition.
  function bindEmbedLogoSpin() {
    var card = null;
    var angle = 0;
    var spin = 1 / 3;

    function logoOf(root) {
      return root ? root.querySelector(".embed-mark-logo") : null;
    }

    document.addEventListener("pointerover", function (e) {
      var next = e.target.closest ? e.target.closest(".embed-card") : null;
      if (!next || next === card) return;
      card = next;
      angle = 0;
      var logo = logoOf(card);
      if (logo && !prefersReducedMotion()) logo.classList.add("is-spinning");
    });

    document.addEventListener("pointermove", function (e) {
      if (!card || prefersReducedMotion()) return;
      if (!card.contains(e.target)) return;
      var logo = logoOf(card);
      if (!logo) return;
      angle += e.movementX * spin;
      logo.style.transform = "rotate(" + angle + "deg)";
    });

    document.addEventListener("pointerout", function (e) {
      if (!card) return;
      var next = e.relatedTarget && e.relatedTarget.closest ? e.relatedTarget.closest(".embed-card") : null;
      if (next === card) return;
      var logo = logoOf(card);
      card = null;
      angle = 0;
      if (!logo) return;
      logo.classList.remove("is-spinning");
      logo.style.transform = "rotate(0deg)";
    });
  }

  function boot() {
    if (!window.HiveApi || !window.HiveMd) {
      setTitle("CyberSpace77");
      paint('<p class="embed-status">Could not load this post.</p>');
      return;
    }
    var route = parseEmbedRoute();
    if (!route) {
      setTitle("Not found — CyberSpace77");
      paint(embedMessageHtml("", "", "This post could not be found."));
      return;
    }
    startEmbedBlacklist();
    renderEmbed(route.author, route.permlink);
  }

  bindEmbedLogoSpin();

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
