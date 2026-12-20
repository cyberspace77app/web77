/**
 * 2026 year recap. /@account/recap and /@account/recap/2026.
 * Counts public Hive posts, comments, votes, and rewards from 2026-01-01
 * through today, or through 2026-12-31 if the page is opened later.
 */
(function (global) {
  "use strict";

  var YEAR = 2026;
  var START = "2026-01-01T00:00:00";
  var END_YEAR = "2026-12-31T23:59:59";
  var HISTORY_PAGE = 1000;
  var HISTORY_PAGES = 250;
  var POST_PAGES = 200;
  var POST_PAGE = 20;
  var AUTHOR_REWARD_OP = 51;
  var CURATION_REWARD_OP = 52;
  var FOLLOWER_TIMEOUT_MS = 20000;
  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  var MONTH_NAMES = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ];
  var HIVE_MARK = "/assets/hive.svg";
  var HIVE_MARK_COLOR = "#4e4e4e";

  var state = {
    gen: 0,
    host: null,
    author: "",
    data: null,
    imageBlob: null,
    busy: false,
  };

  var hiveImg = null;
  var hiveWait = null;
  var hiveMark = null;
  var paintGen = 0;
  var themeWatch = null;
  var FETCH_STEPS = [
    { id: "posts", label: "Posts", fetch: "Reading posts", weight: 0.36 },
    { id: "comments", label: "Comments", fetch: "Reading comments", weight: 0.32 },
    { id: "value", label: "Vote value", fetch: "Reading vote value", weight: 0.06 },
    { id: "rewards", label: "Rewards", fetch: "Reading rewards", weight: 0.16 },
    { id: "followers", label: "Followers", fetch: "Reading followers", weight: 0.06 },
    { id: "subs", label: "Subspaces", fetch: "Reading subspaces", weight: 0.04 },
  ];
  var fetchProg = { step: "posts", page: 0, detail: "", done: {} };

  function $(id) {
    return document.getElementById(id);
  }

  function esc(s) {
    if (global.HiveMd && HiveMd.escapeHtml) return HiveMd.escapeHtml(s);
    return String(s || "");
  }

  function host() {
    return state.host || {};
  }

  function still(gen) {
    var h = host();
    return gen === state.gen && (!h.still || h.still());
  }

  function recapEndStamp() {
    var iso = new Date().toISOString().slice(0, 19);
    return iso < END_YEAR ? iso : END_YEAR;
  }

  function stamp(ts) {
    return String(ts || "").slice(0, 19);
  }

  function inWindow(ts) {
    var t = stamp(ts);
    return t >= START && t <= recapEndStamp();
  }

  function parseMeta(raw) {
    if (global.HiveMd && HiveMd.parseJsonMetadata) return HiveMd.parseJsonMetadata(raw) || {};
    if (!raw) return {};
    if (typeof raw === "object") return raw;
    try {
      return JSON.parse(raw);
    } catch (e) {
      return {};
    }
  }

  function isCommunity(name) {
    if (global.HiveApi && HiveApi.isCommunityName) return HiveApi.isCommunityName(name);
    return /^hive-\d+$/i.test(String(name || ""));
  }

  function accountName(raw) {
    if (global.HiveApi && HiveApi.accountName) return HiveApi.accountName(raw);
    return String(raw || "")
      .replace(/^@+/, "")
      .toLowerCase();
  }

  function wordCount(body) {
    var text = String(body || "")
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/`[^`]*`/g, " ")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
      .replace(/\[[^\]]*\]\([^)]*\)/g, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/https?:\/\/\S+/g, " ")
      .replace(/[#>*_~|]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return text ? text.split(" ").length : 0;
  }

  function formatInt(n) {
    var v = Math.round(Number(n) || 0);
    try {
      return v.toLocaleString("en-US");
    } catch (e) {
      return String(v);
    }
  }

  function formatHp(n) {
    return (Number(n) || 0).toLocaleString("en-US", {
      minimumFractionDigits: 3,
      maximumFractionDigits: 3,
    });
  }

  function parseAsset(val) {
    return global.HiveApi ? HiveApi.parseAsset(val) : 0;
  }

  function payoutOf(post) {
    if (!post) return 0;
    if (post.payout != null && post.payout !== "") return Number(post.payout) || 0;
    return (
      (Number(parseAsset(post.pending_payout_value)) || 0) +
      (Number(parseAsset(post.total_payout_value)) || 0) +
      (Number(parseAsset(post.curator_payout_value)) || 0)
    );
  }

  function opPayload(rec) {
    var op = rec && rec.op;
    if (Array.isArray(op)) return { type: String(op[0] || ""), value: op[1] || {} };
    return { type: "", value: {} };
  }

  function fetchStep(id) {
    for (var i = 0; i < FETCH_STEPS.length; i++) {
      if (FETCH_STEPS[i].id === id) return FETCH_STEPS[i];
    }
    return FETCH_STEPS[0];
  }

  function pagePortion(page) {
    var n = Math.max(0, Number(page) || 0);
    if (!n) return 0.08;
    return 1 - 1 / (n + 1);
  }

  function fetchProgress() {
    var total = 0;
    for (var i = 0; i < FETCH_STEPS.length; i++) {
      var step = FETCH_STEPS[i];
      if (fetchProg.done[step.id]) {
        total += step.weight;
        continue;
      }
      if (step.id === fetchProg.step) total += step.weight * pagePortion(fetchProg.page);
      break;
    }
    return Math.max(0, Math.min(0.99, total));
  }

  function paintFetch() {
    var step = fetchStep(fetchProg.step);
    var now = $("recapFetchNow");
    var detail = $("recapFetchDetail");
    var pctEl = $("recapFetchPct");
    var bar = $("recapFetchBar");
    var row = $("recapFetchRow");
    var list = $("recapFetchSteps");
    var pct = Math.round(fetchProgress() * 100);
    if (now) now.textContent = step.fetch;
    if (detail) detail.textContent = fetchProg.detail || "";
    if (pctEl) pctEl.textContent = pct + "%";
    if (bar) bar.style.transform = "scaleX(" + pct / 100 + ")";
    if (row) row.setAttribute("aria-valuenow", String(pct));
    if (!list) return;
    var items = list.querySelectorAll("[data-step]");
    for (var i = 0; i < items.length; i++) {
      var id = items[i].getAttribute("data-step");
      items[i].classList.toggle("is-done", Boolean(fetchProg.done[id]));
      items[i].classList.toggle("is-current", id === fetchProg.step && !fetchProg.done[id]);
    }
  }

  function setFetch(id, detail, page) {
    fetchProg.step = id;
    fetchProg.detail = detail || "";
    fetchProg.page = page || 0;
    paintFetch();
  }

  function finishFetch(id) {
    fetchProg.done[id] = true;
    if (fetchProg.step === id) fetchProg.detail = "";
    paintFetch();
  }

  function resetFetch() {
    fetchProg = { step: "posts", page: 0, detail: "", done: {} };
  }

  function profileLink(account) {
    var h = host();
    if (h.profileHref) return h.profileHref(account);
    return "/@" + account;
  }

  function recapDateText(stamp) {
    var day = String(stamp || "").slice(0, 10);
    var parts = day.split("-");
    var month = MONTH_NAMES[Number(parts[1]) - 1] || "";
    var date = String(Number(parts[2]) || "");
    if (!parts[0] || !month || !date) return day;
    return date + " " + month + " " + parts[0];
  }

  function recapRangeText(year, end) {
    return "1 January " + year + " to " + recapDateText(end) + " UTC";
  }

  function recapWhoHtml(account, end) {
    var href = esc(profileLink(account));
    var range = end
      ? ' <span class="recap-range">· ' + esc(recapRangeText(YEAR, end)) + "</span>"
      : "";
    return (
      '<p class="recap-who"><a class="recap-who-name" href="' +
      href +
      '">@' +
      esc(account) +
      "</a>" +
      range +
      "</p>"
    );
  }

  function generatingHtml() {
    var steps = FETCH_STEPS.map(function (step, i) {
      return (
        '<li data-step="' +
        step.id +
        '"' +
        (i === 0 ? ' class="is-current"' : "") +
        ">" +
        esc(step.label) +
        "</li>"
      );
    }).join("");
    return (
      '<section class="recap-page recap-page-gen" id="recapPage">' +
      '<div class="recap-gen" id="recapLoading">' +
      '<article class="recap-card recap-gen-card">' +
      "<h3>Generating Recap</h3>" +
      '<p class="recap-gen-now" id="recapFetchNow" role="status">Reading posts</p>' +
      '<p class="recap-gen-detail" id="recapFetchDetail"></p>' +
      '<ol class="recap-gen-steps" id="recapFetchSteps">' +
      steps +
      "</ol>" +
      "</article>" +
      '<div class="recap-gen-row" id="recapFetchRow" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" aria-label="Generating recap">' +
      '<span class="recap-gen-word">Generating</span>' +
      '<span class="recap-gen-pct" id="recapFetchPct">0%</span>' +
      '<span class="recap-gen-bar" id="recapFetchBar"></span>' +
      "</div></div></section>"
    );
  }

  function monthIndex(ts) {
    var m = Number(stamp(ts).slice(5, 7));
    return m >= 1 && m <= 12 ? m - 1 : -1;
  }

  function topN(map, n) {
    var rows = [];
    map.forEach(function (count, key) {
      rows.push({ key: key, count: count });
    });
    rows.sort(function (a, b) {
      return b.count - a.count || String(a.key).localeCompare(String(b.key));
    });
    return rows.slice(0, n);
  }

  function bump(map, key) {
    map.set(key, (map.get(key) || 0) + 1);
  }

  async function scanHistory(account, opIds, onRec, gen, step) {
    var start = -1;
    var pages = 0;
    while (pages < HISTORY_PAGES) {
      if (!still(gen)) return false;
      var rows = await HiveApi.getAccountHistory(account, start, HISTORY_PAGE, opIds);
      if (!still(gen)) return false;
      pages += 1;
      setFetch(step, "page " + pages, pages);
      if (!rows.length) break;
      var before = false;
      for (var i = rows.length - 1; i >= 0; i--) {
        var rec = rows[i][1] || {};
        var ts = String(rec.timestamp || "");
        if (ts < START) {
          before = true;
          continue;
        }
        if (!inWindow(ts)) continue;
        onRec(rec);
      }
      var oldest = rows[0][0];
      if (before || oldest <= 0) break;
      start = oldest - 1;
    }
    return true;
  }

  async function loadBridgeItems(account, sort, gen, step) {
    var items = [];
    var startAuthor = "";
    var startPermlink = "";
    var pageSize = Math.min(POST_PAGE, HiveApi.PAGE_SIZE || POST_PAGE);
    for (var page = 0; page < POST_PAGES; page++) {
      if (!still(gen)) return items;
      setFetch(step, "page " + (page + 1), page + 1);
      var batch = await HiveApi.getAccountPosts({
        account: account,
        sort: sort,
        limit: pageSize,
        startAuthor: startAuthor,
        startPermlink: startPermlink,
        observer: "",
      });
      if (!still(gen)) return items;
      if (!batch.length) break;
      var stop = false;
      for (var i = 0; i < batch.length; i++) {
        var post = batch[i];
        if (startPermlink && post.author === startAuthor && post.permlink === startPermlink) continue;
        var created = String(post.created || "");
        if (created < START) {
          stop = true;
          break;
        }
        if (!inWindow(created)) continue;
        if (sort === "posts" && post.parent_author) continue;
        if (sort === "comments" && !post.parent_author) continue;
        items.push(post);
      }
      var last = batch[batch.length - 1];
      startAuthor = last.author;
      startPermlink = last.permlink;
      if (stop || batch.length < pageSize) break;
    }
    return items;
  }

  async function countFollowersEarned(account, gen) {
    if (!still(gen)) return null;
    setFetch("followers");
    var ctrl = typeof AbortController === "function" ? new AbortController() : null;
    var timer = setTimeout(function () {
      if (ctrl) ctrl.abort();
    }, FOLLOWER_TIMEOUT_MS);
    try {
      var res = await fetch(
        "https://account-stats.hivehub.dev/stats/new_followers/snapshot/" +
          encodeURIComponent(account) +
          "?timestamp=" +
          encodeURIComponent(START + "Z"),
        ctrl ? { signal: ctrl.signal } : {}
      );
      if (!res.ok) throw new Error("Could not read followers earned.");
      var data = await res.json();
      if (!still(gen)) return null;
      var text = String(data && data.new_followers != null ? data.new_followers : "").trim();
      if (!/^\d+$/.test(text)) throw new Error("Could not read followers earned.");
      return Number(text);
    } catch (err) {
      if (!still(gen)) return null;
      throw new Error("Could not read followers earned.");
    } finally {
      clearTimeout(timer);
    }
  }

  async function loadCommunityTitles(ids, gen) {
    var titles = {};
    for (var i = 0; i < ids.length; i++) {
      if (!still(gen)) return titles;
      var id = ids[i];
      setFetch("subs", id, i + 1);
      try {
        var info = await HiveApi.getCommunity(id, "");
        titles[id] = (info && (info.title || info.name)) || id;
      } catch (e) {
        titles[id] = id;
      }
    }
    return titles;
  }

  function postCommunity(post) {
    var community = String((post && post.community) || "").toLowerCase();
    if (isCommunity(community)) return community;
    var category = String((post && post.category) || "").toLowerCase();
    if (isCommunity(category)) return category;
    var meta = parseMeta(post && post.json_metadata);
    if (isCommunity(meta.community)) return String(meta.community).toLowerCase();
    return "";
  }

  function postTags(post) {
    var meta = parseMeta(post && post.json_metadata);
    if (Array.isArray(meta.tags) && meta.tags.length) return meta.tags;
    if (Array.isArray(post && post.tags)) return post.tags;
    return [];
  }

  function addPostTags(spaces, post) {
    var tags = postTags(post);
    var seen = {};
    for (var t = 0; t < tags.length; t++) {
      var tag = String(tags[t] || "")
        .trim()
        .toLowerCase();
      if (!tag || isCommunity(tag) || seen[tag]) continue;
      seen[tag] = true;
      bump(spaces, tag);
    }
  }

  function noteActiveVotes(curatorVotes, account, item) {
    var votes = item && item.active_votes;
    var permlink = String((item && item.permlink) || "");
    if (!Array.isArray(votes) || !permlink) return;
    for (var i = 0; i < votes.length; i++) {
      var vote = votes[i] || {};
      var voter = accountName(vote.voter);
      var rshares = Number(vote.rshares);
      if (!voter || voter === account) continue;
      if (Number.isFinite(rshares) && rshares <= 0) continue;
      var voted = curatorVotes.get(voter);
      if (!voted) {
        voted = {};
        curatorVotes.set(voter, voted);
      }
      var value = Number.isFinite(rshares) && rshares > 0 ? rshares : 0;
      if (!voted[permlink] || value > voted[permlink]) voted[permlink] = value;
    }
  }

  function tallyCurators(account, posts, comments) {
    var curatorVotes = new Map();
    var i;
    for (i = 0; i < posts.length; i++) noteActiveVotes(curatorVotes, account, posts[i]);
    for (i = 0; i < comments.length; i++) noteActiveVotes(curatorVotes, account, comments[i]);
    var byCount = new Map();
    var byValue = [];
    curatorVotes.forEach(function (voted, voter) {
      var keys = Object.keys(voted);
      var count = keys.length;
      var rshares = 0;
      for (var k = 0; k < keys.length; k++) rshares += Number(voted[keys[k]]) || 0;
      byCount.set(voter, count);
      byValue.push({ key: voter, count: count, rshares: rshares });
    });
    byValue.sort(function (a, b) {
      return b.rshares - a.rshares || b.count - a.count || String(a.key).localeCompare(String(b.key));
    });
    return { byCount: byCount, byValue: byValue.slice(0, 3) };
  }

  function formatRshares(n) {
    var v = Number(n) || 0;
    if (v >= 1e12) return (v / 1e12).toFixed(2) + "T rshares";
    if (v >= 1e9) return (v / 1e9).toFixed(2) + "B rshares";
    if (v >= 1e6) return (v / 1e6).toFixed(2) + "M rshares";
    return formatInt(v) + " rshares";
  }

  function curatorValueRows(rows, fund, price) {
    return rows.map(function (row) {
      var hbd = fund && price && global.HiveApi ? HiveApi.rsharesToHbd(row.rshares, fund, price) : 0;
      return {
        key: row.key,
        count: hbd > 0 ? hbd : row.rshares,
        votes: row.count,
        label: hbd > 0 ? formatHp(hbd) + " HBD" : formatRshares(row.rshares),
      };
    });
  }

  function tallyPosts(posts) {
    var words = 0;
    var months = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    var postDays = {};
    var spaces = new Map();
    var subspaces = new Map();
    var i;
    for (i = 0; i < posts.length; i++) {
      var post = posts[i];
      words += wordCount(post.body);
      var month = monthIndex(post.created);
      if (month >= 0) months[month] += 1;
      postDays[String(post.created || "").slice(0, 10)] = true;
      var community = postCommunity(post);
      if (community) bump(subspaces, community);
      addPostTags(spaces, post);
    }
    posts.sort(function (a, b) {
      return payoutOf(b) - payoutOf(a);
    });
    return {
      words: words,
      months: months,
      activeDays: Object.keys(postDays).length,
      spaces: spaces,
      subspaces: subspaces,
      topPosts: posts.slice(0, 3).map(function (item) {
        return {
          author: item.author,
          permlink: item.permlink,
          title: item.title || item.permlink,
          payout: payoutOf(item),
        };
      }),
    };
  }

  function tallyComments(comments, months) {
    var words = 0;
    for (var i = 0; i < comments.length; i++) {
      var comment = comments[i];
      words += wordCount(comment.body);
      var month = monthIndex(comment.created);
      if (month >= 0) months[month] += 1;
    }
    return words;
  }

  async function collectRecap(account, gen) {
    var end = recapEndStamp();
    setFetch("posts", "page 1", 1);
    var posts = await loadBridgeItems(account, "posts", gen, "posts");
    if (!still(gen)) return null;
    finishFetch("posts");
    setFetch("comments", "page 1", 1);
    var comments = await loadBridgeItems(account, "comments", gen, "comments");
    if (!still(gen)) return null;
    finishFetch("comments");

    var postStats = tallyPosts(posts);
    postStats.words += tallyComments(comments, postStats.months);
    var curators = tallyCurators(account, posts, comments);

    setFetch("value");
    var props = await HiveApi.getDynamicGlobalProperties();
    if (!still(gen)) return null;
    var fund = null;
    var price = null;
    try {
      fund = await HiveApi.getRewardFund();
      if (!still(gen)) return null;
      price = await HiveApi.getMedianHistoryPrice();
    } catch (e) {
      fund = null;
      price = null;
    }
    if (!still(gen)) return null;
    finishFetch("value");
    var authorHp = 0;
    var curationHp = 0;
    setFetch("rewards", "page 1", 1);
    var ok = await scanHistory(
      account,
      [AUTHOR_REWARD_OP, CURATION_REWARD_OP],
      function (rec) {
        var parsed = opPayload(rec);
        var payload = parsed.value || {};
        if (parsed.type === "author_reward") {
          if (accountName(payload.author) !== account) return;
          authorHp += HiveApi.vestsToHive(payload.vesting_payout, props) || 0;
        } else if (parsed.type === "curation_reward") {
          if (accountName(payload.curator) !== account) return;
          curationHp += HiveApi.vestsToHive(payload.reward, props) || 0;
        }
      },
      gen,
      "rewards"
    );
    if (!ok) return null;
    finishFetch("rewards");

    var followersEarned = await countFollowersEarned(account, gen);
    if (!still(gen) || followersEarned == null) return null;
    finishFetch("followers");

    var topSpaces = topN(postStats.spaces, 3);
    var topSubs = topN(postStats.subspaces, 3);
    setFetch("subs");
    var titles = await loadCommunityTitles(
      topSubs.map(function (row) {
        return row.key;
      }),
      gen
    );
    if (!still(gen)) return null;
    finishFetch("subs");

    return {
      account: account,
      year: YEAR,
      end: end,
      words: postStats.words,
      posts: posts.length,
      comments: comments.length,
      activeDays: postStats.activeDays,
      months: postStats.months,
      topPosts: postStats.topPosts,
      topSpaces: topSpaces,
      topSubs: topSubs.map(function (row) {
        return { key: row.key, count: row.count, title: titles[row.key] || row.key };
      }),
      topCurators: topN(curators.byCount, 3),
      topCuratorsByValue: curatorValueRows(curators.byValue, fund, price),
      followersEarned: followersEarned,
      authorHp: authorHp,
      curationHp: curationHp,
    };
  }

  function barHtml(count, max) {
    var pct = max > 0 ? Math.max(6, Math.round((count / max) * 100)) : 0;
    return '<span class="recap-bar" style="width:' + pct + '%"></span>';
  }

  function rankHref(kind, key, h) {
    if (kind === "space" && h.spaceHref) return h.spaceHref(key);
    if (kind === "sub" && h.communityHref) return h.communityHref(key);
    if (kind === "user" && h.profileHref) return h.profileHref(key);
    return "";
  }

  function rankListHtml(rows, kind) {
    if (!rows.length) return '<p class="recap-empty">None this year.</p>';
    var max = rows[0].count || 1;
    var h = host();
    return (
      '<ol class="recap-rank">' +
      rows
        .map(function (row, i) {
          var label = row.title || row.key;
          var href = rankHref(kind, row.key, h);
          var name = href
            ? '<a href="' + esc(href) + '">' + esc(kind === "user" ? "@" + row.key : label) + "</a>"
            : esc(label);
          return (
            '<li><span class="recap-rank-n">' +
            (i + 1) +
            '</span><span class="recap-rank-name">' +
            name +
            '</span><span class="recap-rank-count">' +
            esc(row.label || formatInt(row.count)) +
            "</span>" +
            barHtml(row.count, max) +
            "</li>"
          );
        })
        .join("") +
      "</ol>"
    );
  }

  function curatorListsHtml(data) {
    if (!data.topCurators.length && !data.topCuratorsByValue.length) {
      return '<p class="recap-empty">None this year.</p>';
    }
    return (
      '<div class="recap-curators">' +
      '<p class="recap-curator-label">By count</p>' +
      rankListHtml(data.topCurators, "user") +
      '<p class="recap-curator-label">By upvote value</p>' +
      rankListHtml(data.topCuratorsByValue, "user") +
      "</div>"
    );
  }

  function yearMarkHtml(year) {
    return '<p class="recap-year">' + year + "</p>";
  }

  function monthChartHtml(months) {
    var max = 1;
    var i;
    for (i = 0; i < months.length; i++) if (months[i] > max) max = months[i];
    return (
      '<div class="recap-months" aria-hidden="true">' +
      months
        .map(function (n, idx) {
          var h = Math.max(4, Math.round((n / max) * 100));
          return (
            '<span class="recap-month"><span class="recap-month-bar" style="height:' +
            h +
            '%"></span><span class="recap-month-label">' +
            MONTHS[idx] +
            "</span></span>"
          );
        })
        .join("") +
      "</div>"
    );
  }

  function recapCard(title, inner, year) {
    return '<article class="recap-card"><h3>' + title + "</h3>" + inner + yearMarkHtml(year) + "</article>";
  }

  function topPostsHtml(posts, h) {
    if (!posts.length) return '<p class="recap-empty">No posts this year.</p>';
    return (
      '<ol class="recap-posts">' +
      posts
        .map(function (post, i) {
          var href = h.postHref ? h.postHref(post.author, post.permlink) : "/@" + post.author + "/" + post.permlink;
          return (
            '<li><span class="recap-rank-n">' +
            (i + 1) +
            '</span><a href="' +
            esc(href) +
            '">' +
            esc(post.title) +
            '</a><span class="recap-payout">' +
            formatHp(post.payout) +
            " HBD</span></li>"
          );
        })
        .join("") +
      "</ol>"
    );
  }

  function summaryText(data) {
    var lines = [
      "Here's how my " + data.year + " on Hive went, counted by CyberSpace77.",
      "",
      "### By the numbers",
      "- " + formatInt(data.posts) + " posts and " + formatInt(data.comments) + " comments",
      "- " + formatInt(data.words) + " words written",
      "- Active on " + formatInt(data.activeDays) + " posting days",
      "- " + formatInt(data.followersEarned) + " followers earned",
      "",
    ];
    if (data.topPosts.length) {
      lines.push("### My top posts");
      data.topPosts.forEach(function (post, i) {
        lines.push(
          i +
            1 +
            ". [" +
            post.title +
            "](https://cyberspace77.com/@" +
            post.author +
            "/" +
            post.permlink +
            ") · " +
            formatHp(post.payout) +
            " HBD"
        );
      });
      lines.push("");
    }
    if (data.topSpaces.length) {
      lines.push("### Top spaces");
      lines.push(
        data.topSpaces
          .map(function (row) {
            return "#" + row.key;
          })
          .join(" ")
      );
      lines.push("");
    }
    if (data.topSubs.length) {
      lines.push("### Top subspaces");
      data.topSubs.forEach(function (row) {
        lines.push("- " + (row.title || row.key));
      });
      lines.push("");
    }
    lines.push("Create your " + data.year + " recap at https://cyberspace77.com/");
    return lines.join("\n");
  }

  function recapHtml(data) {
    var h = host();
    var own = h.user && h.user() === data.account;
    var year = data.year;
    var activePct = Math.min(100, Math.round((data.activeDays / 365) * 100));
    return (
      '<section class="recap-page" id="recapPage">' +
      '<header class="recap-head">' +
      '<p class="recap-kicker">Your Year on Hive</p>' +
      '<h2 class="page-title">Your ' +
      year +
      " Recap</h2>" +
      recapWhoHtml(data.account, data.end) +
      "</header>" +
      '<div class="recap-grid">' +
      recapCard(
        "Words, posts, comments",
        '<p class="recap-hero-num">' +
          formatInt(data.words) +
          "</p>" +
          '<p class="recap-hero-label">words written</p>' +
          '<div class="recap-split">' +
          "<div><strong>" +
          formatInt(data.posts) +
          "</strong><span>posts</span></div>" +
          "<div><strong>" +
          formatInt(data.comments) +
          "</strong><span>comments</span></div>" +
          "</div>" +
          monthChartHtml(data.months),
        year
      ) +
      recapCard(
        "Active days",
        '<p class="recap-hero-num">' +
          formatInt(data.activeDays) +
          "</p>" +
          '<p class="recap-hero-label">days with a post</p>' +
          '<div class="recap-ring" style="--p:' +
          activePct +
          '"><span>' +
          activePct +
          "%</span></div>",
        year
      ) +
      recapCard("Top 3 posts", topPostsHtml(data.topPosts, h), year) +
      recapCard("Top 3 spaces", rankListHtml(data.topSpaces, "space"), year) +
      recapCard("Top 3 subspaces", rankListHtml(data.topSubs, "sub"), year) +
      recapCard("Top 3 curators", curatorListsHtml(data), year) +
      recapCard(
        "Followers earned",
        '<p class="recap-hero-num">' +
          formatInt(data.followersEarned) +
          "</p>" +
          '<p class="recap-hero-label">new followers</p>',
        year
      ) +
      recapCard(
        "You earned",
        '<div class="recap-earn">' +
          '<div><p class="recap-hero-num">' +
          formatHp(data.authorHp) +
          '</p><p class="recap-hero-label">HP author rewards</p></div>' +
          '<div><p class="recap-hero-num">' +
          formatHp(data.curationHp) +
          '</p><p class="recap-hero-label">HP curation</p></div>' +
          "</div>",
        year
      ) +
      '<article class="recap-card recap-card-summary" id="recapSummaryCard">' +
      "<h3>My " +
      year +
      " on Hive</h3>" +
      '<p class="recap-summary-copy">@' +
      esc(data.account) +
      " wrote " +
      formatInt(data.words) +
      " words in " +
      formatInt(data.posts) +
      " posts and " +
      formatInt(data.comments) +
      " comments, on " +
      formatInt(data.activeDays) +
      " posting days.</p>" +
      '<canvas id="recapCanvas" class="recap-canvas" width="1080" height="1080" aria-label="My ' +
      year +
      ' on Hive summary"></canvas>' +
      '<div class="recap-actions">' +
      '<button type="button" class="btn-primary" id="recapDownload">Download image</button>' +
      (own ? '<button type="button" class="btn-ghost" id="recapPublish">Publish my recap</button>' : "") +
      "</div>" +
      '<p class="recap-status" id="recapActionStatus" hidden></p>' +
      "</article>" +
      "</div></section>"
    );
  }

  function loadHiveMark() {
    if (hiveImg) return Promise.resolve(hiveImg);
    if (hiveWait) return hiveWait;
    hiveWait = new Promise(function (resolve) {
      var img = new Image();
      img.onload = function () {
        hiveImg = img;
        resolve(img);
      };
      img.onerror = function () {
        hiveWait = null;
        resolve(null);
      };
      img.src = HIVE_MARK;
    });
    return hiveWait;
  }

  function grayHive(img, width, color) {
    if (hiveMark) return hiveMark;
    var height = width * (190 / 222);
    var off = document.createElement("canvas");
    off.width = Math.ceil(width);
    off.height = Math.ceil(height);
    var o = off.getContext("2d");
    o.drawImage(img, 0, 0, width, height);
    o.globalCompositeOperation = "source-in";
    o.fillStyle = color;
    o.fillRect(0, 0, width, height);
    hiveMark = off;
    return off;
  }

  function drawCornerBrackets(ctx, size, yellow) {
    var inset = 36;
    var len = 54;
    ctx.save();
    ctx.strokeStyle = yellow;
    ctx.lineJoin = "miter";
    ctx.lineCap = "square";
    ctx.lineWidth = 4;
    function bracket(x, y, sx, sy) {
      ctx.beginPath();
      ctx.moveTo(x, y + sy * len);
      ctx.lineTo(x, y);
      ctx.lineTo(x + sx * len, y);
      ctx.stroke();
    }
    bracket(inset, inset, 1, 1);
    bracket(size - inset, inset, -1, 1);
    bracket(inset, size - inset, 1, -1);
    bracket(size - inset, size - inset, -1, -1);
    ctx.strokeStyle = "#3de0ff";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(700, 338);
    ctx.lineTo(840, 338);
    ctx.stroke();
    ctx.strokeStyle = "#ff3d8a";
    ctx.beginPath();
    ctx.moveTo(780, 900);
    ctx.lineTo(940, 900);
    ctx.stroke();
    ctx.restore();
  }

  function themeColor(name, fallback) {
    var value = "";
    try {
      value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    } catch (e) {}
    return value || fallback;
  }

  function summaryPalette() {
    return {
      bg: themeColor("--bg", "#070707"),
      yellow: themeColor("--yellow", "#ffe14a"),
      gray: themeColor("--gray", "#d7d7d7"),
    };
  }

  function drawSummary(canvas, data) {
    var ctx = canvas.getContext("2d");
    var size = 1080;
    var palette = summaryPalette();
    var yellow = palette.yellow;
    var gray = palette.gray;
    canvas.width = size;
    canvas.height = size;
    ctx.fillStyle = palette.bg;
    ctx.fillRect(0, 0, size, size);
    if (hiveImg) {
      ctx.save();
      ctx.globalAlpha = 0.28;
      ctx.drawImage(grayHive(hiveImg, 760, HIVE_MARK_COLOR), 160, 250);
      ctx.restore();
    }
    drawCornerBrackets(ctx, size, yellow);

    ctx.fillStyle = yellow;
    ctx.font = "700 56px Orbitron, sans-serif";
    ctx.fillText("MY " + data.year + " ON HIVE", 96, 168);
    ctx.fillStyle = gray;
    ctx.font = "400 46px 'Share Tech Mono', monospace";
    ctx.fillText("@" + data.account, 96, 240);

    var stats = [
      [formatInt(data.words), "words"],
      [formatInt(data.posts), "posts"],
      [formatInt(data.comments), "comments"],
      [formatInt(data.activeDays), "active days"],
    ];
    var i;
    for (i = 0; i < stats.length; i++) {
      var x = 96 + (i % 2) * 450;
      var y = 460 + Math.floor(i / 2) * 210;
      ctx.fillStyle = yellow;
      ctx.font = "400 92px 'Instrument Serif', serif";
      ctx.fillText(stats[i][0], x, y);
      ctx.fillStyle = gray;
      ctx.font = "400 40px 'Share Tech Mono', monospace";
      ctx.fillText(stats[i][1], x, y + 56);
    }

    ctx.fillStyle = yellow;
    ctx.font = "400 42px 'Share Tech Mono', monospace";
    ctx.textAlign = "center";
    ctx.fillText("cyberspace77.com", size / 2, 980);
    ctx.textAlign = "left";
  }

  function canvasBlob(canvas) {
    return new Promise(function (resolve, reject) {
      if (!canvas.toBlob) {
        reject(new Error("This browser cannot save the recap image."));
        return;
      }
      canvas.toBlob(function (blob) {
        if (blob) resolve(blob);
        else reject(new Error("Could not make the recap image."));
      }, "image/png");
    });
  }

  async function paintCanvas(data) {
    var canvas = $("recapCanvas");
    if (!canvas) return null;
    var gen = ++paintGen;
    if (document.fonts && document.fonts.ready) {
      try {
        await document.fonts.ready;
      } catch (e) {}
    }
    try {
      await loadHiveMark();
    } catch (e) {}
    if (gen !== paintGen || !$("recapCanvas")) return state.imageBlob;
    drawSummary(canvas, data);
    var blob = await canvasBlob(canvas);
    if (gen !== paintGen) return state.imageBlob;
    state.imageBlob = blob;
    return state.imageBlob;
  }

  function watchTheme() {
    if (themeWatch || typeof MutationObserver !== "function") return;
    themeWatch = new MutationObserver(function () {
      if (!state.data || !$("recapCanvas")) return;
      paintCanvas(state.data).catch(function () {});
    });
    themeWatch.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "data-color", "style"],
    });
  }

  function actionStatus(msg, isError) {
    var el = $("recapActionStatus");
    if (!el) return;
    if (!msg) {
      el.hidden = true;
      el.textContent = "";
      el.classList.remove("is-error");
      return;
    }
    el.hidden = false;
    el.textContent = msg;
    el.classList.toggle("is-error", Boolean(isError));
  }

  async function recapImage() {
    var blob = await paintCanvas(state.data);
    if (!blob) throw new Error("Could not make the recap image.");
    return blob;
  }

  async function downloadImage() {
    if (!state.data) return;
    try {
      var blob = await recapImage();
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url;
      a.download = "my-" + state.data.year + "-on-hive-" + state.data.account + ".png";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () {
        URL.revokeObjectURL(url);
      }, 1000);
    } catch (err) {
      actionStatus(err.message || String(err), true);
    }
  }

  async function publishRecap() {
    var h = host();
    if (!state.data || state.busy) return;
    if (!h.user || !h.user()) {
      if (h.openLogin) h.openLogin();
      return;
    }
    if (h.user() !== state.data.account) {
      actionStatus("Open your own recap to publish it.", true);
      return;
    }
    state.busy = true;
    actionStatus("Uploading the summary image…");
    try {
      var blob = await recapImage();
      if (!h.publishRecap) throw new Error("Publish is not available.");
      await h.publishRecap({
        title: "My " + state.data.year + " on Hive",
        body: summaryText(state.data),
        tags: ["hive", "cyberspace77", "yearonhive", "recap", String(state.data.year)],
        imageBlob: blob,
        fileName: "my-" + state.data.year + "-on-hive.png",
      });
      actionStatus("");
    } catch (err) {
      actionStatus(err.message || String(err), true);
    } finally {
      state.busy = false;
    }
  }

  function bindActions() {
    var down = $("recapDownload");
    var pub = $("recapPublish");
    if (down) down.addEventListener("click", downloadImage);
    if (pub) pub.addEventListener("click", publishRecap);
  }

  async function showRecap(root, data) {
    root.innerHTML = recapHtml(data);
    bindActions();
    watchTheme();
    await paintCanvas(data);
  }

  function recapTitle(account) {
    return "2026 recap · @" + account + " — CyberSpace77";
  }

  function isMissingAccountError(err) {
    var msg = (err && err.message) || String(err || "");
    return /account does not exist|invalid account name/i.test(msg);
  }

  function paintUnavailable(root, err) {
    root.innerHTML =
      '<div class="empty-state"><h2>Recap unavailable</h2><p>' +
      esc((err && err.message) || "Could not load this recap.") +
      "</p></div>";
  }

  async function accountExists(account, gen) {
    var rows = await HiveApi.getAccounts([account]);
    if (!still(gen)) return null;
    var row = rows && rows[0];
    return Boolean(row && accountName(row.name) === account);
  }

  async function render(opts) {
    var options = opts || {};
    state.gen += 1;
    var gen = state.gen;
    state.host = options.host || {};
    state.author = accountName(options.author);
    var cached = state.data && state.data.account === state.author ? state.data : null;
    state.data = cached;
    state.imageBlob = null;
    var h = host();
    if (h.setPageMeta) h.setPageMeta(recapTitle(state.author));
    var root = options.root || $("view");
    if (!root) return;
    root.innerHTML = "";
    if (!state.author) {
      if (h.showMissing) h.showMissing();
      else paintUnavailable(root, { message: "Could not load this recap." });
      return;
    }
    try {
      var exists = await accountExists(state.author, gen);
      if (!still(gen) || exists == null) return;
      if (!exists) {
        if (h.showMissing) h.showMissing();
        else paintUnavailable(root, { message: "Failed to load account." });
        return;
      }
    } catch (err) {
      if (!still(gen)) return;
      if (isMissingAccountError(err)) {
        if (h.showMissing) h.showMissing();
        else paintUnavailable(root, err);
        return;
      }
      if (h.failAccount) h.failAccount(err.message || String(err));
      else paintUnavailable(root, { message: "Could not load this account." });
      return;
    }
    if (cached) {
      await showRecap(root, cached);
      return;
    }
    resetFetch();
    root.innerHTML = generatingHtml();
    paintFetch();
    try {
      var data = await collectRecap(state.author, gen);
      if (!still(gen) || !data) return;
      state.data = data;
      await showRecap(root, data);
    } catch (err) {
      if (!still(gen)) return;
      paintUnavailable(root, err);
    }
  }

  global.RecapPage = {
    render: render,
    year: YEAR,
  };
})(window);
