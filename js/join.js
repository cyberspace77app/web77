/**
 * Join page. /join creates one Hive account for the whole ecosystem.
 * The master password stays in the browser. The server receives public keys.
 * Step 2 runs PoWVerify: browser checks, then a PBKDF2/SHA-256 proof of work.
 * The proof is bound to the username. Changing that name clears it.
 * The whole form is shown when the page opens, including the password.
 * A paused account does not hide that step. Create explains why it cannot run.
 */
(function (global) {
  "use strict";

  var B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  var NAME_KEY = "cs77_join_name";
  var state = {
    host: null,
    gen: 0,
    check: 0,
    password: "",
    created: "",
    pending: false,
    verifying: false,
    verifyToken: 0,
    liveOnly: false,
    status: null,
    powVerify: "",
    powVerifyExpires: 0,
    powVerifyName: "",
    verifyText: "",
    verifyKind: "",
    verifySeconds: 0,
    savedName: "",
    savedPassword: "",
    limitTimer: 0,
    limitWaitOpen: false,
    limitReloading: false,
    limitReloadAt: 0,
  };

  function $(id) {
    return document.getElementById(id);
  }

  function esc(value) {
    if (global.HiveMd && typeof HiveMd.escapeHtml === "function") {
      return HiveMd.escapeHtml(String(value == null ? "" : value));
    }
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function still() {
    return state.host && typeof state.host.still === "function" && state.host.still();
  }

  function base58(source) {
    if (!source || !source.length) return "";
    var zeroes = 0;
    var pbegin = 0;
    while (pbegin < source.length && source[pbegin] === 0) {
      zeroes += 1;
      pbegin += 1;
    }
    var size = (((source.length - pbegin) * 138) / 100 + 1) | 0;
    var b58 = new Uint8Array(size);
    var length = 0;
    var i;
    for (i = pbegin; i < source.length; i++) {
      var carry = source[i];
      var j = 0;
      var it;
      for (it = size - 1; (carry !== 0 || j < length) && it >= 0; it--, j++) {
        carry += 256 * b58[it];
        b58[it] = carry % 58;
        carry = (carry / 58) | 0;
      }
      length = j;
    }
    var start = size - length;
    while (start < size && b58[start] === 0) start += 1;
    var str = "1".repeat(zeroes);
    for (; start < size; start++) str += B58.charAt(b58[start]);
    return str;
  }

  function randomMasterKey() {
    var bytes = crypto.getRandomValues(new Uint8Array(32));
    return "P" + base58(bytes);
  }

  function normalizeName(raw) {
    return String(raw || "")
      .toLowerCase()
      .replace(/\s+/g, "")
      .replace(/^@+/, "")
      .replace(/[^a-z0-9.\-]/g, "")
      .slice(0, 16);
  }

  function nameOk(name) {
    return Boolean(name) && /^[a-z][a-z0-9-]{1,14}[a-z0-9]$/.test(name) && name.length >= 3 && name.length <= 16;
  }

  function invalidNameText() {
    return "The username is not correct. Start with a letter. Use 3 to 16 characters.";
  }

  function readStoredName() {
    try {
      return normalizeName(sessionStorage.getItem(NAME_KEY) || "");
    } catch (err) {
      return "";
    }
  }

  function storeName(name) {
    try {
      if (name) sessionStorage.setItem(NAME_KEY, name);
      else sessionStorage.removeItem(NAME_KEY);
    } catch (err) {
      /* private mode */
    }
  }

  function setStatus(msg, isError) {
    var el = $("joinStatus");
    if (!el) return;
    el.textContent = msg || "";
    el.classList.toggle("is-error", Boolean(isError) && Boolean(msg));
  }

  function setVerifyNote(text, kind) {
    state.verifyText = text || "";
    state.verifyKind = kind || "";
    paintVerify();
  }

  function paintNameStatus(kind, text) {
    var el = $("joinNameStatus");
    if (!el) return;
    el.textContent = text || "";
    el.classList.toggle("is-ok", kind === "ok");
    el.classList.toggle("is-bad", kind === "taken" || kind === "invalid" || kind === "error");
  }

  var DAILY_LIMIT_SIGNUP =
    'Try again later, or use <a href="https://hive.io/join/" target="_blank" rel="noopener noreferrer">another signup method</a>.';

  function dailyLimitReached() {
    if (state.liveOnly) return false;
    var status = state.status;
    if (!status || status.paused) return false;
    return typeof status.daily_remaining === "number" && status.daily_remaining <= 0;
  }

  function markDailyFull() {
    if (!state.status) state.status = {};
    state.status.paused = false;
    state.status.daily_remaining = 0;
  }

  function pad2(value) {
    return (value < 10 ? "0" : "") + value;
  }

  function utcMidnightLeft() {
    var now = Date.now();
    var stamp = new Date(now);
    var next = Date.UTC(stamp.getUTCFullYear(), stamp.getUTCMonth(), stamp.getUTCDate() + 1);
    return Math.max(0, Math.ceil((next - now) / 1000));
  }

  function formatLimitClock(total) {
    var hours = Math.floor(total / 3600);
    var minutes = Math.floor((total % 3600) / 60);
    var seconds = total % 60;
    return pad2(hours) + ":" + pad2(minutes) + ":" + pad2(seconds);
  }

  function limitClockText() {
    if (state.limitWaitOpen) return "00:00:00";
    return formatLimitClock(utcMidnightLeft());
  }

  function dailyLimitHtml() {
    return (
      '<span class="join-limit-line">New free accounts available in <span class="join-limit-clock">' +
      limitClockText() +
      "</span></span>" +
      '<span class="join-limit-line">The daily limit for free accounts is reached.</span>' +
      '<span class="join-limit-line">' +
      DAILY_LIMIT_SIGNUP +
      "</span>"
    );
  }

  function paintLimitClocks() {
    var text = limitClockText();
    var clocks = document.querySelectorAll(".join-limit-clock");
    var i;
    for (i = 0; i < clocks.length; i++) clocks[i].textContent = text;
  }

  function stopLimitClock() {
    if (state.limitTimer) {
      window.clearInterval(state.limitTimer);
      state.limitTimer = 0;
    }
  }

  function watchLimitClock() {
    stopLimitClock();
    paintLimitClocks();
    state.limitTimer = window.setInterval(function () {
      if (!still() || state.created || !dailyLimitReached()) {
        stopLimitClock();
        return;
      }
      var left = utcMidnightLeft();
      if (left > 0 && !state.limitWaitOpen) {
        paintLimitClocks();
        return;
      }
      state.limitWaitOpen = true;
      paintLimitClocks();
      if (state.limitReloading || Date.now() < state.limitReloadAt) return;
      state.limitReloading = true;
      state.limitReloadAt = Date.now() + 5000;
      loadStatus(state.gen).then(
        function () {
          state.limitReloading = false;
          if (!dailyLimitReached()) state.limitWaitOpen = false;
        },
        function () {
          state.limitReloading = false;
        }
      );
    }, 1000);
  }

  function creationOpen() {
    if (state.liveOnly) return true;
    var status = state.status;
    if (!status || status.paused) return false;
    return true;
  }

  function passwordAllowed() {
    if (state.liveOnly) return true;
    if (!creationOpen()) return false;
    return Boolean(state.powVerify);
  }

  function saveStepOpen() {
    return !state.created;
  }

  function blockMessage() {
    if (state.liveOnly) return "";
    var status = state.status;
    if (!status || !status.paused) return "";
    return status.message || "Account creation is paused.";
  }

  function paintLimit() {
    var note = $("joinLimit");
    if (!note) return;
    var show = dailyLimitReached() && !state.created;
    note.hidden = !show;
    if (show) {
      note.innerHTML = dailyLimitHtml();
      watchLimitClock();
    } else {
      note.textContent = "";
      state.limitWaitOpen = false;
      if (!dailyLimitReached() || state.created) stopLimitClock();
    }
  }

  function showDailyLimitError() {
    var el = $("joinStatus");
    if (!el) return;
    el.innerHTML = dailyLimitHtml();
    el.classList.add("is-error");
    watchLimitClock();
  }

  function paintVerify() {
    var button = $("joinVerify");
    var note = $("joinVerifyNote");
    var label = $("joinVerifyLabel");
    if (button) {
      var done = Boolean(state.powVerify);
      var running = state.verifying && !done;
      button.hidden = false;
      button.classList.toggle("is-verifying", running);
      button.classList.toggle("is-verified", done);
      button.disabled = state.pending || running || done || (Boolean(state.status) && !state.liveOnly && !creationOpen());
      if (label) {
        label.textContent = done ? "Verified" : running ? (state.verifySeconds ? "Verifying… " + state.verifySeconds + "s" : "Verifying…") : "Verify";
      }
    }
    if (!note) return;
    note.textContent = state.verifyText;
    note.classList.toggle("is-ok", state.verifyKind === "ok");
    note.classList.toggle("is-bad", state.verifyKind === "bad");
  }

  function paintSecret() {
    var show = saveStepOpen();
    var keyField = $("joinKeyField");
    var savedField = $("joinSavedField");
    var submit = $("joinSubmit");
    var key = $("joinKey");
    if (show && !state.password) state.password = randomMasterKey();
    if (!show && !state.created) state.password = "";
    var saveStep = $("joinSaveStep");
    if (saveStep) saveStep.hidden = !show && !state.created;
    if (keyField) keyField.hidden = !show && !state.created;
    if (savedField) savedField.hidden = !show;
    if (submit) submit.hidden = !show;
    if (key) key.value = state.password;
    paintLock();
    paintLimit();
    var block = $("joinBlock");
    var message = state.created ? "" : blockMessage();
    if (block) {
      block.hidden = !message;
      block.textContent = message;
    }
    paintDone();
  }

  function setDoneStatus(msg, isError) {
    var el = $("joinDoneStatus");
    if (!el) return;
    el.textContent = msg || "";
    el.classList.toggle("is-error", Boolean(isError) && Boolean(msg));
  }

  function doneLeadText() {
    var name = String(state.created || "");
    return name ? "Account " + name + " successfully created" : "Account successfully created";
  }

  function paintDone() {
    var setup = $("joinSetup");
    var done = $("joinDone");
    var lead = $("joinDoneLead");
    var created = Boolean(state.created);
    var text = doneLeadText();
    if (setup) setup.hidden = created;
    if (done) done.hidden = !created;
    if (lead) lead.textContent = text;
    if (!created || !state.host || typeof state.host.setPageMeta !== "function") return;
    state.host.setPageMeta("You are in! — CyberSpace77", text);
  }

  function paintLock() {
    var name = $("joinName");
    var saved = $("joinSaved");
    var login = $("joinLogin");
    var busy = state.pending || state.verifying;
    if (name) name.disabled = busy || Boolean(state.created);
    if (saved) saved.disabled = state.pending;
    if (login) login.disabled = busy;
    paintVerify();
  }

  function shellHtml(name) {
    return (
      '<section class="join">' +
      '<div id="joinSetup">' +
      '<h2 class="join-title">Join</h2>' +
      '<div class="join-barcode" aria-hidden="true">' +
      '<svg width="156" height="16" viewBox="0 0 156 16" focusable="false" shape-rendering="crispEdges">' +
      '<g class="join-barcode-bars">' +
      '<rect x="0" y="0" width="1" height="16"/>' +
      '<rect x="3" y="0" width="2" height="16"/>' +
      '<rect x="6" y="0" width="1" height="16"/>' +
      '<rect x="8" y="0" width="3" height="16"/>' +
      '<rect x="13" y="0" width="1" height="16"/>' +
      '<rect x="17" y="0" width="2" height="16"/>' +
      '<rect x="20" y="0" width="4" height="16"/>' +
      '<rect x="26" y="0" width="1" height="16"/>' +
      '<rect x="28" y="0" width="2" height="16"/>' +
      '<rect x="32" y="0" width="1" height="16"/>' +
      '<rect x="34" y="0" width="3" height="16"/>' +
      '<rect x="38" y="0" width="1" height="16"/>' +
      '<rect x="42" y="0" width="2" height="16"/>' +
      '<rect x="45" y="0" width="1" height="16"/>' +
      '<rect x="48" y="0" width="4" height="16"/>' +
      '<rect x="53" y="0" width="2" height="16"/>' +
      '<rect x="57" y="0" width="1" height="16"/>' +
      '<rect x="61" y="0" width="3" height="16"/>' +
      '<rect x="65" y="0" width="1" height="16"/>' +
      '<rect x="68" y="0" width="2" height="16"/>' +
      '<rect x="71" y="0" width="1" height="16"/>' +
      '<rect x="73" y="0" width="1" height="16"/>' +
      '<rect x="76" y="0" width="3" height="16"/>' +
      '<rect x="80" y="0" width="2" height="16"/>' +
      '<rect x="85" y="0" width="1" height="16"/>' +
      '<rect x="87" y="0" width="4" height="16"/>' +
      '<rect x="93" y="0" width="1" height="16"/>' +
      '<rect x="98" y="0" width="3" height="16"/>' +
      '<rect x="103" y="0" width="1" height="16"/>' +
      '<rect x="107" y="0" width="2" height="16"/>' +
      '<rect x="110" y="0" width="1" height="16"/>' +
      '<rect x="113" y="0" width="1" height="16"/>' +
      '<rect x="115" y="0" width="3" height="16"/>' +
      '<rect x="120" y="0" width="2" height="16"/>' +
      '<rect x="123" y="0" width="1" height="16"/>' +
      '<rect x="126" y="0" width="4" height="16"/>' +
      '<rect x="133" y="0" width="1" height="16"/>' +
      '<rect x="135" y="0" width="2" height="16"/>' +
      '<rect x="139" y="0" width="1" height="16"/>' +
      '<rect x="142" y="0" width="3" height="16"/>' +
      '<rect x="146" y="0" width="1" height="16"/>' +
      '<rect x="149" y="0" width="4" height="16"/>' +
      '<rect x="155" y="0" width="1" height="16"/>' +
      "</g>" +
      '<rect class="join-barcode-mark" x="95" y="0" width="2" height="16"/>' +
      "</svg>" +
      "</div>" +
      '<div class="settings-note join-limit" id="joinLimit" hidden></div>' +
      '<form class="settings-form" id="joinForm" autocomplete="off" novalidate>' +
      '<section class="join-step">' +
      "<h3>1. Choose your username</h3>" +
      '<div class="settings-field">' +
      '<label class="settings-label" for="joinName">Username</label>' +
      '<div class="subspace-key-line">' +
      '<input id="joinName" name="username" type="text" maxlength="16" autocomplete="off" spellcheck="false" autocapitalize="off" placeholder="username" aria-describedby="joinNameNote" value="' +
      esc(name) +
      '">' +
      '<button type="button" class="btn-ghost btn-compact" id="joinNameCopy" aria-label="Copy username">Copy</button>' +
      "</div>" +
      '<p class="settings-note" id="joinNameNote">3 to 16 characters. Start with a letter. The username must be free.</p>' +
      '<p class="settings-note subspace-name-status" id="joinNameStatus"></p>' +
      "</div>" +
      "</section>" +
      '<section class="join-step">' +
      "<h3>2. Verify this browser</h3>" +
      '<div class="settings-field" id="joinVerifyField">' +
      '<button type="button" class="join-verify" id="joinVerify" disabled>' +
      '<svg viewBox="0 0 36 36" aria-hidden="true">' +
      '<circle class="join-verify-track" cx="18" cy="18" r="15" fill="none" stroke-width="2"/>' +
      '<circle class="join-verify-ring" cx="18" cy="18" r="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" transform="rotate(-90 18 18)"/>' +
      '<g transform="translate(10 10) scale(0.666667)">' +
      '<path class="join-verify-check" pathLength="1" d="M5 12.5 L10 17.5 L19 7" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>' +
      "</g>" +
      "</svg>" +
      '<span class="join-verify-label" id="joinVerifyLabel">Verify</span>' +
      "</button>" +
      '<p class="settings-note join-verify-note">Proof of Work anti-spam protection. Takes several seconds to complete.</p>' +
      '<p class="settings-note" id="joinVerifyNote"></p>' +
      "</div>" +
      '<p class="settings-note" id="joinBlock" hidden></p>' +
      "</section>" +
      '<section class="join-step" id="joinSaveStep">' +
      "<h3>3. Download your password</h3>" +
      '<div class="settings-field" id="joinKeyField">' +
      '<label class="settings-label" for="joinKey">Password</label>' +
      '<div class="subspace-key-line">' +
      '<input id="joinKey" type="text" readonly spellcheck="false" autocomplete="off" autocapitalize="off">' +
      '<button type="button" class="btn-ghost btn-compact" id="joinKeyCopy" aria-label="Copy password">Copy</button>' +
      "</div>" +
      "</div>" +
      '<div class="settings-field" id="joinSavedField">' +
      '<p class="settings-note">The username is permanent. CyberSpace77 does not store the password.</p>' +
      '<button type="button" class="join-download" id="joinDownload">Download password</button>' +
      '<label class="cyber-toggle">' +
      '<input id="joinSaved" type="checkbox">' +
      '<span class="cyber-toggle-track" aria-hidden="true"></span>' +
      '<span class="cyber-toggle-copy">' +
      '<span class="cyber-toggle-title">Backup confirmation</span>' +
      '<span class="cyber-toggle-sub">I have securely saved the username and password.</span>' +
      "</span>" +
      "</label>" +
      "</div>" +
      '<p class="join-honeypot" aria-hidden="true"><label>Company<input id="joinCompany" name="company" type="text" tabindex="-1" autocomplete="nope"></label></p>' +
      '<div class="settings-actions">' +
      '<p class="settings-status" id="joinStatus" role="status"></p>' +
      '<button type="submit" class="btn-primary" id="joinSubmit">Create</button>' +
      "</div>" +
      "</section>" +
      "</form>" +
      "</div>" +
      '<section class="join-done welcome-flyer" id="joinDone" hidden>' +
      '<h2 class="welcome-title">You are in!</h2>' +
      '<p class="welcome-lead" id="joinDoneLead">Account successfully created</p>' +
      '<button type="button" class="btn-primary welcome-join" id="joinLogin">Log in</button>' +
      '<p class="settings-status" id="joinDoneStatus" role="status"></p>' +
      "</section>" +
      "</section>"
    );
  }

  async function copyValue(input, button) {
    if (!input || !button) return;
    var value = String(input.value || "");
    if (!value) return;
    var copied = false;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(value);
        copied = true;
      }
    } catch (err) {
      copied = false;
    }
    if (!copied) {
      input.focus();
      input.select();
      try {
        copied = document.execCommand("copy");
      } catch (err) {
        copied = false;
      }
    }
    var previous = button.getAttribute("data-label") || button.textContent;
    button.textContent = copied ? "Copied" : "Copy";
    window.setTimeout(function () {
      if (button.isConnected) button.textContent = previous;
    }, 1600);
  }

  async function accountRecord(name) {
    if (!global.HiveApi || typeof HiveApi.getAccounts !== "function") {
      throw new Error("Could not check that username.");
    }
    var rows = await HiveApi.getAccounts([name]);
    var account = rows && rows[0];
    if (!account || String(account.name || "").toLowerCase() !== name) return null;
    return account;
  }

  async function checkName() {
    var token = (state.check += 1);
    var gen = state.gen;
    var input = $("joinName");
    var name = normalizeName(input && input.value);
    if (input && input.value !== name) input.value = name;
    storeName(name);
    if (!name) {
      paintNameStatus("", "");
      return { ok: false, name: "", empty: true };
    }
    if (!nameOk(name)) {
      paintNameStatus("invalid", invalidNameText());
      return { ok: false, name: name };
    }
    if (state.created === name) {
      paintNameStatus("ok", name + " is created.");
      return { ok: true, name: name };
    }
    paintNameStatus("checking", "Checking whether that username is free…");
    try {
      var account = await accountRecord(name);
      if (token !== state.check || gen !== state.gen || !still()) {
        return { ok: false, name: name, stale: true };
      }
      if (account) {
        paintNameStatus("taken", "The username " + name + " is already taken.");
        return { ok: false, name: name, taken: true };
      }
      paintNameStatus("ok", name + " is available.");
      return { ok: true, name: name };
    } catch (err) {
      if (token !== state.check || gen !== state.gen || !still()) {
        return { ok: false, name: name, stale: true };
      }
      paintNameStatus("error", (err && err.message) || "Could not check that username.");
      return { ok: false, name: name };
    }
  }

  function scheduleNameCheck() {
    window.clearTimeout(scheduleNameCheck.timer);
    scheduleNameCheck.timer = window.setTimeout(function () {
      if (state.pending || state.verifying) return;
      checkName();
    }, 400);
  }

  function applyStatus(data) {
    state.liveOnly = false;
    state.status = data || {};
    paintSecret();
  }

  async function loadStatus(gen) {
    var data = null;
    try {
      var res = await fetch("/api/join.php", {
        credentials: "same-origin",
        headers: { accept: "application/json" },
      });
      data = await readJson(res);
    } catch (err) {
      data = null;
    }
    if (gen !== state.gen || !still()) return;
    if (!data || data.ok !== true || typeof data.daily_remaining !== "number") {
      if (data && data.ok === false && data.error) {
        applyStatus({
          paused: true,
          message: String(data.error),
          daily_remaining: 0,
        });
        return;
      }
      state.liveOnly = true;
      state.status = null;
      paintSecret();
      return;
    }
    applyStatus(data);
  }

  async function readJson(res) {
    var text = await res.text();
    try {
      return JSON.parse(text);
    } catch (err) {
      return null;
    }
  }

  function hexToBytes(hex) {
    if (typeof hex !== "string" || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return null;
    var out = new Uint8Array(hex.length / 2);
    var i;
    for (i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
    return out;
  }

  function bytesToHex(bytes) {
    var hex = "";
    var i;
    for (i = 0; i < bytes.length; i++) {
      var byte = bytes[i].toString(16);
      hex += byte.length === 1 ? "0" + byte : byte;
    }
    return hex;
  }

  function encodePayload(value) {
    var bytes = new TextEncoder().encode(JSON.stringify(value));
    var bin = "";
    var i;
    for (i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  var powVerifyKeys = ["agent", "automation", "crypto", "frame", "headless", "language", "outer", "screen", "trusted", "visible", "webdriver"];

  function automationDetected() {
    var names = [
      "callPhantom",
      "_phantom",
      "__nightmare",
      "domAutomation",
      "domAutomationController",
      "_selenium",
      "calledSelenium",
      "__webdriver_evaluate",
      "__driver_evaluate",
      "__webdriver_script_fn",
      "__fxdriver_evaluate",
      "__fxdriver_unwrapped",
    ];
    var i;
    for (i = 0; i < names.length; i++) {
      if (names[i] in window) return true;
    }
    return Boolean(document.documentElement && document.documentElement.getAttribute("webdriver"));
  }

  function headlessBrowser() {
    return /HeadlessChrome|HeadlessEdg|PhantomJS|SlimerJS/i.test(navigator.userAgent || "");
  }

  function agentOk() {
    var agent = navigator.userAgent;
    return typeof agent === "string" && agent.length >= 8 && agent.length <= 400;
  }

  function languageOk() {
    var language = navigator.language;
    return typeof language === "string" && language.length > 0 && language.length < 40;
  }

  function screenOk() {
    return Boolean(window.screen && screen.width >= 200 && screen.height >= 200);
  }

  function outerOk() {
    return window.outerWidth > 0 && window.outerHeight > 0;
  }

  function cryptoOk() {
    return Boolean(
      global.crypto &&
        crypto.subtle &&
        typeof crypto.subtle.digest === "function" &&
        typeof crypto.subtle.importKey === "function" &&
        typeof crypto.subtle.deriveBits === "function"
    );
  }

  function waitFrame() {
    return new Promise(function (resolve) {
      var done = false;
      var timer = window.setTimeout(function () {
        if (done) return;
        done = true;
        resolve(false);
      }, 2000);
      window.requestAnimationFrame(function () {
        if (done) return;
        done = true;
        window.clearTimeout(timer);
        resolve(true);
      });
    });
  }

  async function collectBrowser(event) {
    var frame = await waitFrame();
    return {
      agent: agentOk(),
      automation: automationDetected(),
      crypto: cryptoOk(),
      frame: frame,
      headless: headlessBrowser(),
      language: languageOk(),
      outer: outerOk(),
      screen: screenOk(),
      trusted: Boolean(event && event.isTrusted),
      visible: document.visibilityState === "visible",
      webdriver: navigator.webdriver === true,
    };
  }

  function browserProblem(report) {
    if (!report.visible) return "Keep this tab open, then verify.";
    if (!report.crypto || !report.frame || !report.agent || !report.language || !report.outer || !report.screen || !report.trusted) {
      return "This browser could not run the check.";
    }
    if (report.automation || report.headless || report.webdriver) {
      return "This browser could not run the check.";
    }
    return "";
  }

  function powVerifyCanon(report) {
    var parts = [];
    var i;
    for (i = 0; i < powVerifyKeys.length; i++) {
      parts.push(powVerifyKeys[i] + "=" + (report[powVerifyKeys[i]] ? "1" : "0"));
    }
    return parts.join("&");
  }

  async function powVerifyStamp(report) {
    var digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(powVerifyCanon(report)));
    return bytesToHex(new Uint8Array(digest));
  }

  var verifyRingLength = 94.248;

  function motionOk() {
    return !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  function setVerifyProgress(progress) {
    var button = $("joinVerify");
    var ring = button && button.querySelector(".join-verify-ring");
    if (!ring) return;
    var clamped = Math.max(0, Math.min(1, progress));
    ring.style.strokeDashoffset = (verifyRingLength * (1 - clamped)).toFixed(3) + "px";
  }

  function clearVerifyProgress() {
    var button = $("joinVerify");
    var ring = button && button.querySelector(".join-verify-ring");
    if (ring) ring.style.strokeDashoffset = "";
  }

  function watchVerify(alive) {
    var started = Date.now();
    var timer = window.setInterval(function () {
      if (!alive()) {
        window.clearInterval(timer);
        return;
      }
      state.verifySeconds = Math.max(1, Math.round((Date.now() - started) / 1000));
      paintVerify();
    }, 1000);
    return function () {
      window.clearInterval(timer);
    };
  }

  async function solvePoWVerify(challenge, alive) {
    var parameters = challenge && challenge.parameters ? challenge.parameters : {};
    if (parameters.algorithm !== "PoWVerify/1") {
      throw new Error("Verification did not start. Try again.");
    }
    var nonce = hexToBytes(parameters.nonce);
    var salt = hexToBytes(parameters.salt);
    var stamp = hexToBytes(parameters.stamp);
    var prefix = String(parameters.prefix || "").toLowerCase();
    var cost = parameters.cost;
    var limit = parameters.limit;
    if (!nonce || nonce.length !== 16 || !salt || salt.length !== 16 || !stamp || stamp.length !== 32) {
      throw new Error("Verification did not start. Try again.");
    }
    if (!prefix || prefix.length !== 32 || !/^[0-9a-f]+$/.test(prefix)) {
      throw new Error("Verification did not start. Try again.");
    }
    if (!Number.isInteger(cost) || cost < 10000 || cost > 2000000 || !Number.isInteger(limit) || limit < 1 || limit > 200000) {
      throw new Error("Verification did not start. Try again.");
    }
    if (!cryptoOk()) {
      throw new Error("This browser could not run the check.");
    }
    var prefixBytes = hexToBytes(prefix);
    if (!prefixBytes || prefixBytes.length !== 16) {
      throw new Error("Verification did not start. Try again.");
    }
    var password = new Uint8Array(nonce.length + 4 + stamp.length);
    password.set(nonce, 0);
    password.set(stamp, nonce.length + 4);
    var view = new DataView(password.buffer);
    var started = performance.now();
    var painted = 0;
    var timeoutMs = Math.min(300000, Math.max(120000, limit * 1000));
    var counter = 0;
    while (counter <= limit) {
      if (!alive()) {
        var stop = new Error("stop");
        stop.powVerifyStop = true;
        throw stop;
      }
      if (performance.now() - started > timeoutMs) {
        throw new Error("Verification did not finish. Try again.");
      }
      view.setUint32(nonce.length, counter, false);
      var key = await crypto.subtle.importKey("raw", password, "PBKDF2", false, ["deriveBits"]);
      var bits = await crypto.subtle.deriveBits(
        {
          name: "PBKDF2",
          hash: "SHA-256",
          salt: salt,
          iterations: cost,
        },
        key,
        256
      );
      var derived = new Uint8Array(bits);
      var matched = true;
      var b;
      for (b = 0; b < prefixBytes.length; b++) {
        if (derived[b] !== prefixBytes[b]) {
          matched = false;
          break;
        }
      }
      if (matched) {
        setVerifyProgress(1);
        return { counter: counter, derivedKey: bytesToHex(derived) };
      }
      var now = performance.now();
      if (motionOk() && now - painted > 80) {
        painted = now;
        setVerifyProgress(limit > 0 ? Math.min(0.98, counter / limit) : 0);
      }
      counter += 1;
    }
    throw new Error("Verification did not finish. Try again.");
  }

  function revealSaveStep() {
    var saveStep = $("joinSaveStep");
    var wasHidden = !saveStep || saveStep.hidden;
    paintSecret();
    if (!wasHidden || !saveStep || saveStep.hidden || !state.verifying) return;
    var rect = saveStep.getBoundingClientRect();
    if (rect.top >= 16 && rect.bottom <= window.innerHeight - 16) return;
    var top = window.scrollY + rect.top - 16;
    var root = document.documentElement;
    var previous = root.style.scrollBehavior;
    root.style.scrollBehavior = "auto";
    window.scrollTo(0, Math.max(0, top));
    root.style.scrollBehavior = previous;
  }

  function forgetProof() {
    state.powVerify = "";
    state.powVerifyExpires = 0;
    state.powVerifyName = "";
  }

  function dropVerifiedName() {
    if (!state.powVerify) return;
    forgetProof();
    clearVerifyProgress();
    setVerifyNote("The username changed. Verify again.", "bad");
    var statusEl = $("joinStatus");
    var statusText = statusEl ? statusEl.textContent : "";
    if (
      statusText === "Verification is not complete yet." ||
      statusText === "Verification is missing. Verify first." ||
      statusText === "Verification expired. Verify again."
    ) {
      setStatus("", false);
    }
  }

  async function startVerify(event) {
    if (state.pending || state.verifying || state.powVerify) return;
    if (dailyLimitReached()) return;
    if (state.status && !state.liveOnly && !creationOpen()) return;
    var nameInput = $("joinName");
    var name = normalizeName(nameInput && nameInput.value);
    if (nameInput && nameInput.value !== name) nameInput.value = name;
    storeName(name);
    if (!name) {
      paintNameStatus("invalid", "The username is missing.");
      setVerifyNote("The username is missing.", "bad");
      return;
    }
    if (!nameOk(name)) {
      paintNameStatus("invalid", invalidNameText());
      setVerifyNote(invalidNameText(), "bad");
      return;
    }
    var nameStatus = $("joinNameStatus");
    var takenText = nameStatus && nameStatus.classList.contains("is-bad") ? nameStatus.textContent || "" : "";
    if (takenText.indexOf(name) !== -1 && takenText.indexOf("already taken") !== -1) {
      setVerifyNote(takenText, "bad");
      return;
    }
    state.verifying = true;
    state.verifySeconds = 0;
    var gen = state.gen;
    var token = (state.verifyToken += 1);
    var stopWatch = function () {};
    setVerifyNote("", "");
    revealSaveStep();
    try {
      var report = await collectBrowser(event);
      if (gen !== state.gen || token !== state.verifyToken || !still()) return;
      var problem = browserProblem(report);
      if (problem) throw new Error(problem);
      var stamp = await powVerifyStamp(report);
      if (gen !== state.gen || token !== state.verifyToken || !still()) return;
      var res = await fetch("/api/join.php?challenge=1", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ username: name, stamp: stamp }),
      });
      var data = await readJson(res);
      if (gen !== state.gen || token !== state.verifyToken || !still()) return;
      if (!data || data.ok !== true || !data.challenge) {
        var fail = (data && data.error) || "Verification did not start. Try again.";
        if (fail === "Daily limit for free account creation reached.") {
          markDailyFull();
          paintSecret();
          return;
        }
        throw new Error(fail);
      }
      var boundName = data.challenge.parameters && data.challenge.parameters.username;
      if (boundName !== name) {
        throw new Error("Verification did not start. Try again.");
      }
      var alive = function () {
        return gen === state.gen && token === state.verifyToken && still();
      };
      stopWatch = watchVerify(alive);
      var solution = await solvePoWVerify(data.challenge, alive);
      stopWatch();
      if (!alive()) return;
      state.powVerify = encodePayload({ challenge: data.challenge, solution: solution, browser: report });
      state.powVerifyExpires = Number(data.challenge.parameters && data.challenge.parameters.expires) || 0;
      state.powVerifyName = name;
      var blocked = state.verifyText;
      setVerifyNote("", "");
      var statusEl = $("joinStatus");
      var statusText = statusEl ? statusEl.textContent : "";
      if (
        statusText &&
        (statusText === blocked ||
          statusText === "Verification is not complete yet." ||
          statusText === "Verification is missing. Verify first." ||
          statusText === "Verification expired. Verify again.")
      ) {
        setStatus("", false);
      }
    } catch (err) {
      if (gen !== state.gen || token !== state.verifyToken || !still() || (err && err.powVerifyStop)) return;
      forgetProof();
      setVerifyNote((err && err.message) || "Verification did not pass. Try again.", "bad");
    } finally {
      stopWatch();
      if (gen === state.gen && token === state.verifyToken) {
        state.verifying = false;
        if (!state.powVerify) clearVerifyProgress();
        paintSecret();
      }
    }
  }

  function wait(ms) {
    return new Promise(function (resolve) {
      window.setTimeout(resolve, ms);
    });
  }

  async function waitForAccount(name) {
    var last = null;
    var i;
    for (i = 0; i < 20; i++) {
      if (!still()) return null;
      try {
        last = await accountRecord(name);
      } catch (err) {
        last = null;
        if (i === 19) throw err;
      }
      if (last) return last;
      await wait(1500);
    }
    throw new Error("The account was created, but the network has not shown it yet. Press Create to check again.");
  }

  function usernameVerifyNote() {
    var text = state.verifyText || "";
    if (text === "The username is missing." || text === invalidNameText()) return true;
    return text.indexOf("already taken") !== -1;
  }

  function verifyIncompleteMessage() {
    if (state.verifying) return "Verification is not complete yet.";
    if (state.verifyKind === "bad" && state.verifyText && !usernameVerifyNote()) return state.verifyText;
    return "Verification is missing. Verify first.";
  }

  function rejectUnverified() {
    var message = verifyIncompleteMessage();
    var keep = state.verifyKind === "bad" && state.verifyText && !state.verifying && !usernameVerifyNote();
    if (!keep) setVerifyNote(message, "bad");
    setStatus(message, true);
  }

  async function submitJoin(event) {
    if (event) event.preventDefault();
    if (state.pending) return;
    if (dailyLimitReached()) {
      showDailyLimitError();
      return;
    }
    var paused = blockMessage();
    if (paused) {
      setStatus(paused, true);
      return;
    }
    if (state.verifying) {
      rejectUnverified();
      return;
    }
    var name = normalizeName(($("joinName") || {}).value);
    var saved = Boolean(($("joinSaved") || {}).checked);
    var password = String(($("joinKey") || {}).value || "");
    var company = String(($("joinCompany") || {}).value || "");
    storeName(name);
    if (!name) {
      paintNameStatus("invalid", "The username is missing.");
      setStatus("The username is missing.", true);
      return;
    }
    if (!nameOk(name)) {
      paintNameStatus("invalid", invalidNameText());
      setStatus(invalidNameText(), true);
      return;
    }
    if (!state.powVerify || state.powVerifyName !== name) {
      if (state.powVerify) dropVerifiedName();
      rejectUnverified();
      return;
    }
    if (state.powVerifyExpires && state.powVerifyExpires <= Date.now() / 1000) {
      forgetProof();
      clearVerifyProgress();
      setVerifyNote("Verification expired. Verify again.", "bad");
      setStatus("Verification expired. Verify again.", true);
      paintSecret();
      return;
    }
    if (!passwordAllowed()) {
      setStatus(blockMessage() || "Verification is missing. Verify first.", true);
      return;
    }
    if (!password) {
      setStatus("The password is missing. Reload this page.", true);
      return;
    }
    if (!passwordFileReady(name, password)) {
      setStatus("The password file is not saved. Download the password first.", true);
      return;
    }
    if (!saved) {
      setStatus("Backup confirmation is off. Confirm that you have securely saved the username and password.", true);
      return;
    }
    if (state.liveOnly) {
      setStatus("", false);
      return;
    }
    if (state.created && state.created !== name) {
      setStatus("The account " + state.created + " was already created. Use that username.", true);
      return;
    }
    state.pending = true;
    paintLock();
    setStatus("Checking that username…", false);
    var keys = null;
    var gen = state.gen;
    try {
      var checked = await checkName();
      if (gen !== state.gen || !still()) return;
      if (checked.stale || checked.name !== name) {
        setStatus("The username could not be checked. Try again.", true);
        return;
      }
      if (!checked.ok) {
        setStatus(checked.taken ? "The username " + name + " is already taken." : "The username could not be checked. Try again.", true);
        return;
      }
      if (state.created === name) {
        setStatus("", false);
        paintSecret();
        return;
      }
      if (!global.cs77Auth || typeof cs77Auth.keysFromLogin !== "function") {
        throw new Error("Could not prepare the account keys.");
      }
      setStatus("Creating the account…", false);
      keys = await cs77Auth.keysFromLogin(name, password);
      password = "";
      if (gen !== state.gen || !still()) return;
      var res = await fetch("/api/join.php", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          username: name,
          owner: keys.ownerPub,
          active: keys.activePub,
          posting: keys.postingPub,
          memo: keys.memoPub,
          company: company,
          powVerify: state.powVerify,
        }),
      });
      var data = await readJson(res);
      if (gen !== state.gen || !still()) return;
      if (!data) throw new Error("Could not create the account.");
      if (data.ok !== true) {
        var message = data.error || "Could not create the account.";
        if (message === "Daily limit for free account creation reached.") {
          forgetProof();
          clearVerifyProgress();
          markDailyFull();
          paintSecret();
          showDailyLimitError();
          return;
        }
        if (message !== "Too many requests. Try again later.") {
          forgetProof();
          clearVerifyProgress();
          setVerifyNote(/^Verification /.test(message) ? message : "Verification was used. Verify again.", "bad");
        }
        throw new Error(message);
      }
      state.created = name;
      if (!still()) return;
      setStatus("Waiting for the new account…", false);
      await waitForAccount(name);
      if (!still()) return;
      paintNameStatus("ok", name + " is created.");
      setStatus("", false);
      paintSecret();
    } catch (err) {
      if (gen !== state.gen) return;
      setStatus((err && err.message) || "Could not create the account.", true);
    } finally {
      if (keys) {
        keys.owner = "";
        keys.active = "";
        keys.posting = "";
        keys.memo = "";
        keys.ownerPub = "";
        keys.activePub = "";
        keys.postingPub = "";
        keys.memoPub = "";
      }
      keys = null;
      password = "";
      if (gen === state.gen) {
        state.pending = false;
        paintLock();
      }
    }
  }

  async function loginCreated() {
    if (state.pending || !state.created) return;
    var password = String(($("joinKey") || {}).value || state.password || "");
    if (!password) {
      setDoneStatus("The password is missing. It was only shown on this page.", true);
      return;
    }
    if (!state.host || typeof state.host.login !== "function") {
      setDoneStatus("Could not log in from this page.", true);
      return;
    }
    state.pending = true;
    paintLock();
    setDoneStatus("Deriving the posting key…", false);
    try {
      var job = state.host.login(state.created, password);
      password = "";
      await job;
      state.password = "";
    } catch (err) {
      password = "";
      state.pending = false;
      if (still()) {
        paintLock();
        setDoneStatus((err && err.message) || "Could not log in.", true);
      }
    }
  }

  function passwordFile(name, password, keys) {
    return (
      "Welcome to CyberSpace77!\n" +
      "\n" +
      "Please be very careful with your password and private keys.\n" +
      "If you lose your password, you will not be able to access your account.\n" +
      "Nobody can help you recover the password.\n" +
      "\n" +
      "Your Hive account\n" +
      "\n" +
      "Username: " + name + "\n" +
      "Password: " + password + "\n" +
      "\n" +
      "Your private keys\n" +
      "\n" +
      "Owner:   " + keys.owner + "\n" +
      "Active:  " + keys.active + "\n" +
      "Posting: " + keys.posting + "\n" +
      "Memo:    " + keys.memo + "\n" +
      "\n" +
      "What those keys are used for\n" +
      "\n" +
      "Owner:   Change the password, change keys, recover the account\n" +
      "Active:  Transfer funds, power up and down, vote for witnesses and proposals\n" +
      "Posting: Post, comment, vote, reblog, follow, edit the profile\n" +
      "Memo:    Send and view encrypted messages on transfers\n"
    );
  }

  async function roleWifs(name, password) {
    var roles = ["owner", "active", "posting", "memo"];
    var out = { owner: "", active: "", posting: "", memo: "" };
    var i;
    if (!global.cs77Auth || typeof cs77Auth.pairFromLogin !== "function") {
      throw new Error("The password file could not be saved.");
    }
    try {
      for (i = 0; i < roles.length; i++) {
        var pair = await cs77Auth.pairFromLogin(name, password, roles[i]);
        out[roles[i]] = pair && pair.wif ? String(pair.wif) : "";
        if (pair) {
          pair.wif = "";
          pair.pub = "";
        }
        if (!out[roles[i]]) throw new Error("The password file could not be saved.");
      }
      return out;
    } finally {
      password = "";
    }
  }

  function markPasswordFile(name, password) {
    state.savedName = name;
    state.savedPassword = password;
  }

  function passwordFileReady(name, password) {
    return Boolean(password) && state.savedName === name && state.savedPassword === password;
  }

  function clearWifs(keys) {
    if (!keys) return;
    keys.owner = "";
    keys.active = "";
    keys.posting = "";
    keys.memo = "";
  }

  function saveBlob(text, filename) {
    var url = "";
    try {
      var blob = new Blob([text], { type: "text/plain" });
      url = URL.createObjectURL(blob);
      var link = document.createElement("a");
      link.href = url;
      link.download = filename;
      link.style.display = "none";
      document.body.appendChild(link);
      link.click();
      link.remove();
      return true;
    } catch (err) {
      return false;
    } finally {
      if (url) {
        window.setTimeout(function () {
          URL.revokeObjectURL(url);
        }, 1500);
      }
    }
  }

  async function downloadPassword() {
    var button = $("joinDownload");
    if (button && button.disabled) return;
    var gen = state.gen;
    var name = normalizeName(($("joinName") || {}).value);
    var password = String(($("joinKey") || {}).value || "");
    if (!name) {
      setStatus("The username is missing.", true);
      return;
    }
    if (!nameOk(name)) {
      setStatus(invalidNameText(), true);
      return;
    }
    if (!password) {
      setStatus("The password is missing. Reload this page.", true);
      return;
    }
    if (button) button.disabled = true;
    var filename = "cyberspace77-backup-" + name + ".txt";
    var picked = null;
    if (typeof window.showSaveFilePicker === "function") {
      try {
        picked = window.showSaveFilePicker({
          id: "cs77-join-password",
          suggestedName: filename,
          types: [{ description: "Text file", accept: { "text/plain": [".txt"] } }],
        });
      } catch (err) {
        picked = null;
      }
    }
    var keysJob = roleWifs(name, password);
    var keys = null;
    var text = "";
    try {
      var handle = null;
      if (picked) {
        try {
          handle = await picked;
        } catch (err) {
          if (err && err.name === "AbortError") return;
          handle = null;
        }
      }
      keys = await keysJob;
      keysJob = null;
      if (gen !== state.gen || !still()) return;
      text = passwordFile(name, password, keys);
      if (handle) {
        var writable = await handle.createWritable();
        try {
          await writable.write(text);
        } finally {
          await writable.close();
        }
        if (gen !== state.gen || !still()) return;
        markPasswordFile(name, password);
        setStatus("Password file saved.", false);
        return;
      }
      if (!saveBlob(text, filename)) setStatus("The password file could not be saved.", true);
      else {
        markPasswordFile(name, password);
        setStatus("Password file saved.", false);
      }
    } catch (err) {
      if (err && err.name === "AbortError") return;
      setStatus("The password file could not be saved.", true);
    } finally {
      text = "";
      password = "";
      if (keysJob) {
        keys = await keysJob.catch(function () {
          return keys;
        });
      }
      clearWifs(keys);
      if (button && button.isConnected) button.disabled = false;
    }
  }

  function bind() {
    var form = $("joinForm");
    if (form) form.addEventListener("submit", submitJoin);
    var name = $("joinName");
    if (name) {
      name.addEventListener("input", function () {
        if (state.pending || state.verifying) return;
        var next = normalizeName(name.value);
        if (name.value !== next) name.value = next;
        storeName(next);
        if (state.powVerify && next !== state.powVerifyName) dropVerifiedName();
        scheduleNameCheck();
      });
    }
    var nameCopy = $("joinNameCopy");
    if (nameCopy) nameCopy.setAttribute("data-label", "Copy");
    if (nameCopy) {
      nameCopy.addEventListener("click", function () {
        copyValue($("joinName"), nameCopy);
      });
    }
    var keyCopy = $("joinKeyCopy");
    if (keyCopy) keyCopy.setAttribute("data-label", "Copy");
    if (keyCopy) {
      keyCopy.addEventListener("click", function () {
        copyValue($("joinKey"), keyCopy);
      });
    }
    var download = $("joinDownload");
    if (download) download.addEventListener("click", downloadPassword);
    var verify = $("joinVerify");
    if (verify) verify.addEventListener("click", startVerify);
    var login = $("joinLogin");
    if (login) login.addEventListener("click", loginCreated);
  }

  async function render(host) {
    state.host = host;
    state.gen += 1;
    var gen = state.gen;
    state.powVerify = "";
    state.powVerifyExpires = 0;
    state.powVerifyName = "";
    state.verifyText = "";
    state.verifyKind = "";
    state.verifying = false;
    state.password = "";
    state.savedName = "";
    state.savedPassword = "";
    state.created = "";
    state.pending = false;
    state.limitWaitOpen = false;
    state.limitReloading = false;
    state.limitReloadAt = 0;
    stopLimitClock();
    if (host && typeof host.setPageMeta === "function") {
      host.setPageMeta(
        "Join — CyberSpace77",
        "One Hive account for every Hive app. Own your voice, stake and algo."
      );
    }
    var view = $("view");
    if (!view) return;
    var name = readStoredName();
    view.innerHTML = shellHtml(name);
    bind();
    paintSecret();
    if (name) checkName();
    await loadStatus(gen);
  }

  global.JoinPage = {
    render: render,
  };
})(window);
