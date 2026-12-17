/**
 * Join page. /join creates one Hive account for the whole ecosystem.
 * The master password stays in the browser. The server receives public keys.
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
    liveOnly: false,
    status: null,
    subject: "",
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
    if (!name || name.length < 3 || name.length > 16) return false;
    var parts = name.split(".");
    var i;
    for (i = 0; i < parts.length; i++) {
      if (!/^[a-z][a-z0-9-]{1,14}[a-z0-9]$/.test(parts[i])) return false;
    }
    return true;
  }

  function invalidNameText() {
    return "The username is not correct. Start with a letter. Use 3 to 16 characters, and keep each dotted part at least 3 characters.";
  }

  function providerLabel(method) {
    if (method === "x") return "X";
    if (method === "google") return "Google";
    if (method === "microsoft") return "Microsoft";
    return "";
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

  function paintNameStatus(kind, text) {
    var el = $("joinNameStatus");
    if (!el) return;
    el.textContent = text || "";
    el.classList.toggle("is-ok", kind === "ok");
    el.classList.toggle("is-bad", kind === "taken" || kind === "invalid" || kind === "error");
  }

  function sessionInfo() {
    var status = state.status;
    return status && status.session ? status.session : null;
  }

  function passwordAllowed() {
    if (state.liveOnly) return true;
    var status = state.status;
    if (!status || status.paused) return false;
    if (typeof status.daily_remaining === "number" && status.daily_remaining <= 0) return false;
    var session = sessionInfo();
    if (!session) return false;
    if (typeof session.remaining === "number" && session.remaining <= 0) return false;
    return true;
  }

  function blockMessage() {
    if (state.liveOnly) return "";
    var status = state.status;
    if (!status) return "";
    if (status.paused) return status.message || "Account creation is paused.";
    if (typeof status.daily_remaining === "number" && status.daily_remaining <= 0) {
      return "Account creation is full for today.";
    }
    var session = sessionInfo();
    if (session && typeof session.remaining === "number" && session.remaining <= 0) {
      return "This sign-in has already created 3 accounts.";
    }
    return "";
  }

  function paintAuth() {
    var status = state.status || {};
    var providers = status.providers || {};
    var session = sessionInfo();
    var buttons = document.querySelectorAll("#joinAuth [data-provider]");
    var i;
    for (i = 0; i < buttons.length; i++) {
      var button = buttons[i];
      var provider = button.getAttribute("data-provider");
      var ready = state.liveOnly || providers[provider] === true;
      button.disabled = state.pending || !ready;
      button.classList.toggle("is-on", Boolean(session && session.method === provider));
      button.title = ready ? "" : "Not set up";
    }
    var note = $("joinAuthNote");
    if (!note) return;
    if (session) {
      var label = providerLabel(session.method);
      var email = String(session.email || "");
      note.textContent = email
        ? "Signed in with " + label + " as " + email + "."
        : "Signed in with " + label + ".";
      return;
    }
    if (state.liveOnly) {
      note.textContent = "";
      return;
    }
    var any = providers.x || providers.google || providers.microsoft;
    note.textContent = any ? "" : "Sign-in is not set up yet.";
  }

  function paintSecret() {
    var show = passwordAllowed() && !state.created;
    var keyField = $("joinKeyField");
    var savedField = $("joinSavedField");
    var privacyField = $("joinPrivacyField");
    var submit = $("joinSubmit");
    var key = $("joinKey");
    if (show && !state.password) state.password = randomMasterKey();
    if (!show && !state.created) {
      state.password = "";
      var privacyBox = $("joinPrivacy");
      if (privacyBox) privacyBox.checked = false;
    }
    var saveStep = $("joinSaveStep");
    if (saveStep) saveStep.hidden = !show && !state.created;
    if (keyField) keyField.hidden = !show && !state.created;
    if (savedField) savedField.hidden = !show;
    if (privacyField) privacyField.hidden = !show;
    if (submit) submit.hidden = !show;
    if (key) key.value = state.password;
    var login = $("joinLogin");
    if (login) login.hidden = !state.created;
    paintLock();
    var block = $("joinBlock");
    var message = state.created ? "" : blockMessage();
    if (block) {
      block.hidden = !message;
      block.textContent = message;
    }
  }

  function paintLock() {
    var name = $("joinName");
    var saved = $("joinSaved");
    var privacy = $("joinPrivacy");
    var login = $("joinLogin");
    var busy = state.pending;
    if (name) name.disabled = busy || Boolean(state.created);
    if (saved) saved.disabled = busy;
    if (privacy) privacy.disabled = busy;
    if (login) login.disabled = busy;
    paintAuth();
  }

  function shellHtml(name) {
    return (
      '<section class="join">' +
      '<h2 class="join-title">Join</h2>' +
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
      "<h3>2. Verify your account</h3>" +
      '<div class="settings-field" id="joinAuthField">' +
      '<p class="settings-label" id="joinAuthLabel">Sign in</p>' +
      '<div class="join-auth" id="joinAuth" role="group" aria-labelledby="joinAuthLabel">' +
      '<button type="button" class="btn-ghost" data-provider="x">X</button>' +
      '<button type="button" class="btn-ghost" data-provider="google">Google</button>' +
      '<button type="button" class="btn-ghost" data-provider="microsoft">Microsoft</button>' +
      "</div>" +
      '<p class="settings-note" id="joinAuthNote"></p>' +
      '<button type="button" class="btn-ghost btn-compact" id="joinAuthClear" hidden>Use a different account</button>' +
      "</div>" +
      '<p class="settings-note" id="joinBlock" hidden></p>' +
      "</section>" +
      '<section class="join-step" id="joinSaveStep" hidden>' +
      "<h3>3. Save your password</h3>" +
      '<div class="settings-field" id="joinKeyField" hidden>' +
      '<label class="settings-label" for="joinKey">Password</label>' +
      '<div class="subspace-key-line">' +
      '<input id="joinKey" type="text" readonly spellcheck="false" autocomplete="off" autocapitalize="off">' +
      '<button type="button" class="btn-ghost btn-compact" id="joinKeyCopy" aria-label="Copy password">Copy</button>' +
      "</div>" +
      "</div>" +
      '<div class="settings-field" id="joinSavedField" hidden>' +
      '<p class="settings-note">The username is permanent. CyberSpace77 does not store the password.</p>' +
      '<label class="cyber-toggle">' +
      '<input id="joinSaved" type="checkbox">' +
      '<span class="cyber-toggle-track" aria-hidden="true"></span>' +
      '<span class="cyber-toggle-copy">' +
      '<span class="cyber-toggle-title">Backup confirmation</span>' +
      '<span class="cyber-toggle-sub">I have securely saved the username and password.</span>' +
      "</span>" +
      "</label>" +
      "</div>" +
      '<div class="settings-field" id="joinPrivacyField" hidden>' +
      '<label class="cyber-toggle">' +
      '<input id="joinPrivacy" type="checkbox">' +
      '<span class="cyber-toggle-track" aria-hidden="true"></span>' +
      '<span class="cyber-toggle-copy">' +
      '<span class="cyber-toggle-title">Confirm privacy statement</span>' +
      '<span class="cyber-toggle-sub">Account creation keeps a log of your sign-in method and email address.</span>' +
      "</span>" +
      "</label>" +
      "</div>" +
      '<p class="join-honeypot" aria-hidden="true"><label>Company<input id="joinCompany" name="company" type="text" tabindex="-1" autocomplete="nope"></label></p>' +
      '<div class="settings-actions">' +
      '<p class="settings-status" id="joinStatus" role="status"></p>' +
      '<button type="submit" class="btn-primary" id="joinSubmit" hidden>Create</button>' +
      '<button type="button" class="btn-primary" id="joinLogin" hidden>Log in</button>' +
      "</div>" +
      "</section>" +
      "</form>" +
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
      if (state.pending) return;
      checkName();
    }, 400);
  }

  function applyStatus(data) {
    state.liveOnly = false;
    state.status = data || {};
    var session = sessionInfo();
    var subject = session ? session.method + ":" + session.subject : "";
    if (state.subject && subject && state.subject !== subject) {
      state.password = "";
      var saved = $("joinSaved");
      if (saved) saved.checked = false;
      var privacy = $("joinPrivacy");
      if (privacy) privacy.checked = false;
    }
    state.subject = subject;
    var clear = $("joinAuthClear");
    if (clear) clear.hidden = !session;
    paintAuth();
    paintSecret();
    var blocked = blockMessage();
    if (blocked && !state.created) setStatus(blocked, false);
  }

  async function loadStatus(gen) {
    var data = null;
    try {
      var res = await fetch("/api/join.php", {
        credentials: "same-origin",
        headers: { accept: "application/json" },
      });
      var text = await res.text();
      data = JSON.parse(text);
    } catch (err) {
      data = null;
    }
    if (gen !== state.gen || !still()) return;
    if (!data || data.ok !== true || !data.providers) {
      if (data && data.ok === false && data.error) {
        applyStatus({
          paused: true,
          message: String(data.error),
          providers: data.providers || {},
          session: null,
        });
        return;
      }
      state.liveOnly = true;
      state.status = null;
      paintAuth();
      paintSecret();
      return;
    }
    applyStatus(data);
  }

  function authQueryMessage() {
    var params;
    try {
      params = new URLSearchParams(location.search);
    } catch (err) {
      return "";
    }
    var auth = params.get("auth");
    if (!auth) return "";
    params.delete("auth");
    var next = params.toString();
    var path = location.pathname + (next ? "?" + next : "") + location.hash;
    try {
      history.replaceState(history.state, "", path);
    } catch (err) {
      /* keep the query */
    }
    if (auth === "unconfigured") return "That sign-in is not set up.";
    if (auth === "failed") return "Sign-in did not finish. Try again.";
    return "";
  }

  async function readJson(res) {
    var text = await res.text();
    try {
      return JSON.parse(text);
    } catch (err) {
      return null;
    }
  }

  async function clearSession() {
    if (state.pending) return;
    state.pending = true;
    paintLock();
    try {
      await fetch("/api/join.php", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ action: "clear" }),
      });
    } catch (err) {
      /* the next status read shows the session that remains */
    }
    state.password = "";
    state.subject = "";
    state.pending = false;
    if (!still()) return;
    paintLock();
    await loadStatus(state.gen);
  }

  function startProvider(provider) {
    if (state.liveOnly || state.pending) return;
    var providers = (state.status && state.status.providers) || {};
    if (providers[provider] !== true) {
      setStatus("That sign-in is not set up.", true);
      return;
    }
    var name = normalizeName(($("joinName") || {}).value);
    storeName(name);
    location.href = "/api/oauth.php?provider=" + encodeURIComponent(provider);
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

  async function submitJoin(event) {
    if (event) event.preventDefault();
    if (state.pending) return;
    var name = normalizeName(($("joinName") || {}).value);
    var saved = Boolean(($("joinSaved") || {}).checked);
    var password = String(($("joinKey") || {}).value || "");
    var company = String(($("joinCompany") || {}).value || "");
    storeName(name);
    if (!name) {
      setStatus("The username is missing.", true);
      return;
    }
    if (!nameOk(name)) {
      setStatus(invalidNameText(), true);
      return;
    }
    if (!passwordAllowed()) {
      setStatus(blockMessage() || "Sign in is missing. Use X, Google, or Microsoft.", true);
      return;
    }
    if (!password) {
      setStatus("The password is missing. Reload this page.", true);
      return;
    }
    if (!saved) {
      setStatus("Backup confirmation is off. Confirm that you have securely saved the username and password.", true);
      return;
    }
    if (!(($("joinPrivacy") || {}).checked)) {
      setStatus("Confirm privacy statement is off.", true);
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
        setStatus(name + " is created.", false);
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
        }),
      });
      var data = await readJson(res);
      if (!data) throw new Error("Could not create the account.");
      if (data.ok !== true) throw new Error(data.error || "Could not create the account.");
      state.created = name;
      if (!still()) return;
      setStatus("Waiting for the new account…", false);
      await waitForAccount(name);
      if (!still()) return;
      paintNameStatus("ok", name + " is created.");
      setStatus(name + " is created. Copy the password, then log in.", false);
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
    var password = String(($("joinKey") || {}).value || "");
    if (!password) {
      setStatus("The password is missing. It was only shown on this page.", true);
      return;
    }
    if (!state.host || typeof state.host.login !== "function") {
      setStatus("Could not log in from this page.", true);
      return;
    }
    state.pending = true;
    paintLock();
    setStatus("Deriving the posting key…", false);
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
        setStatus((err && err.message) || "Could not log in.", true);
      }
    }
  }

  function bind() {
    var form = $("joinForm");
    if (form) form.addEventListener("submit", submitJoin);
    var name = $("joinName");
    if (name) {
      name.addEventListener("input", function () {
        if (state.pending) return;
        var next = normalizeName(name.value);
        if (name.value !== next) name.value = next;
        storeName(next);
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
    var auth = $("joinAuth");
    if (auth) {
      auth.addEventListener("click", function (event) {
        var button = event.target && event.target.closest ? event.target.closest("[data-provider]") : null;
        if (!button || button.disabled) return;
        startProvider(button.getAttribute("data-provider"));
      });
    }
    var clear = $("joinAuthClear");
    if (clear) clear.addEventListener("click", clearSession);
    var login = $("joinLogin");
    if (login) login.addEventListener("click", loginCreated);
  }

  async function render(host) {
    state.host = host;
    state.gen += 1;
    var gen = state.gen;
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
    var authMessage = authQueryMessage();
    if (authMessage) setStatus(authMessage, true);
    if (name) checkName();
    await loadStatus(gen);
  }

  global.JoinPage = {
    render: render,
  };
})(window);
