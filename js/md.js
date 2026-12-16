/**
 * Hive markdown rendering, excerpts, images, and reputation helpers.
 */
(function (global) {
  "use strict";

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function displayReputation(rep) {
    const n = Number(rep);
    if (!Number.isFinite(n) || n === 0) return 25;
    if (Math.abs(n) < 10000) return n;
    const sign = n < 0 ? -1 : 1;
    let log = Math.log10(Math.abs(n));
    log = Math.max(log - 9, 0);
    return sign * log * 9 + 25;
  }

  function parseJsonMetadata(meta) {
    if (!meta) return {};
    if (typeof meta === "object") return meta;
    try {
      return JSON.parse(meta);
    } catch {
      return {};
    }
  }

  // hive.blog writes image:[""] when it stored no photo. A blank entry is
  // not a preview, so the first image in the body is used instead.
  function definedMetadataImage(meta) {
    const list = meta && (meta.image || meta.images);
    if (!Array.isArray(list)) return "";
    for (let i = 0; i < list.length; i++) {
      if (typeof list[i] !== "string") continue;
      const url = list[i].trim();
      if (url) return url;
    }
    return "";
  }

  function extractImage(post) {
    const meta = parseJsonMetadata(post && post.json_metadata);
    const fromMeta = definedMetadataImage(meta);
    if (fromMeta) return fromMeta;
    const body = String((post && post.body) || "");
    const md = firstMarkdownImageUrl(body);
    if (md) return md;
    const html = body.match(/<img[^>]+src=["'](https?:\/\/[^"']+)["']/i);
    if (html) return html[1];
    const host = body.match(
      /https?:\/\/(?:(?:i|images)\.ecency\.com|(?:i|img|images|cdn|files|media)\.inleo\.io)\/[^\s)"']+/i
    );
    if (host) return host[0];
    const bare = body.match(
      /https?:\/\/[^\s)]+\.(?:jpg|jpeg|png|webp|gif|svg|bmp|avif)(?:\?[^\s)]*)?/i
    );
    return bare ? bare[0] : "";
  }

  function proxyImage(url, width) {
    if (!url) return "";
    if (/^data:/i.test(url)) return url;
    const w = width || 0;
    try {
      const abs = new URL(url, location.href).href;
      return `https://images.hive.blog/${w}x0/${abs}`;
    } catch {
      return url;
    }
  }

  function avatarUrl(username, size) {
    const name = String(username || "").replace(/^@/, "");
    const dim = size === "small" ? "small" : size === "large" ? "large" : "medium";
    return `https://images.hive.blog/u/${encodeURIComponent(name)}/avatar/${dim}`;
  }

  // Same encoding as images.hive.blog's avatar redirect: Base58 of the picture
  // URL, then /p/<that>?width=&height= at 64, 128, or 512.
  const B58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

  function base58Encode(text) {
    const bytes = new TextEncoder().encode(String(text));
    let zeros = 0;
    while (zeros < bytes.length && bytes[zeros] === 0) zeros += 1;
    const digits = [0];
    for (let i = zeros; i < bytes.length; i++) {
      let carry = bytes[i];
      for (let j = 0; j < digits.length; j++) {
        carry += digits[j] << 8;
        digits[j] = carry % 58;
        carry = (carry / 58) | 0;
      }
      while (carry > 0) {
        digits.push(carry % 58);
        carry = (carry / 58) | 0;
      }
    }
    let out = "";
    for (let i = 0; i < zeros; i++) out += "1";
    for (let i = digits.length - 1; i >= 0; i--) out += B58_ALPHABET.charAt(digits[i]);
    return out;
  }

  function directAvatarUrl(imageUrl, size) {
    const raw = String(imageUrl || "").trim();
    if (!/^https?:\/\//i.test(raw)) return "";
    const px = size === "small" ? 64 : size === "large" ? 512 : 128;
    return "https://images.hive.blog/p/" + base58Encode(raw) + "?width=" + px + "&height=" + px;
  }

  // Canvas probe. A missing WebP encoder keeps format=match, which is the
  // same stored file the old /<width>x0/ redirect points at.
  let webpEncodeOk = null;

  function browserEncodesWebp() {
    if (webpEncodeOk !== null) return webpEncodeOk;
    webpEncodeOk = false;
    try {
      const canvas = global.document && global.document.createElement("canvas");
      if (canvas && canvas.getContext && canvas.getContext("2d")) {
        webpEncodeOk = canvas.toDataURL("image/webp").indexOf("data:image/webp") === 0;
      }
    } catch (err) {
      webpEncodeOk = false;
    }
    return webpEncodeOk;
  }

  // Direct /p/<base58> file. Width 0 is the animated GIF pass-through
  // (format=match and mode=fit, no size), the same file as /0x0/<url>.
  // A width is mode=fit with no height, so a tall photo stays tall.
  function directImageUrl(url, width) {
    if (!url) return "";
    if (/^data:/i.test(url)) return url;
    let abs = "";
    try {
      abs = new URL(url, global.location.href).href;
    } catch (err) {
      return url;
    }
    if (!/^https?:\/\//i.test(abs)) return url;
    const w = Math.round(Number(width) || 0);
    const format = w > 0 && browserEncodesWebp() ? "webp" : "match";
    let query = "format=" + format + "&mode=fit";
    if (w > 0) query = "width=" + w + "&" + query;
    return "https://images.hive.blog/p/" + base58Encode(abs) + "?" + query;
  }

  // Chrome keeps painting the broken-image icon after src is removed.
  // A transparent pixel loads in its place so the circle fill shows through.
  const AVATAR_BLANK =
    "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

  // loading=lazy holds the file until the row is near the screen.
  // A broken file is swapped for data-avatar-fallback. The blank pixel
  // is the fallback when the caller has not chosen one.
  function lazyAvatarHtml(url, className, fallback) {
    const src = String(url || "");
    if (!src) return "";
    const cls = className || "avatar";
    const fb = fallback ? String(fallback) : AVATAR_BLANK;
    return `<img class="${cls}" src="${escapeHtml(src)}" alt="" loading="lazy" data-avatar-fallback="${escapeHtml(fb)}">`;
  }

  const WORLDMAPPIN_INNER =
    "!(?:worldmappin|pinmapple)\\s+(-?\\d+(?:\\.\\d+)?)\\s+lat\\s+(-?\\d+(?:\\.\\d+)?)\\s+long\\s*(.*?)\\s*d3scr";

  function stripWorldmappinSnippets(src) {
    return String(src || "")
      .replace(new RegExp("\\[\\/\\/\\]:\\s*#\\s*\\(" + WORLDMAPPIN_INNER + "\\)", "gi"), " ")
      .replace(new RegExp("<!--\\s*" + WORLDMAPPIN_INNER + "\\s*-->", "gi"), " ")
      .replace(new RegExp(WORLDMAPPIN_INNER, "gi"), " ");
  }

  const EXCERPT_ABBREV = {
    mr: 1, mrs: 1, ms: 1, mz: 1, dr: 1, prof: 1, sr: 1, jr: 1, vs: 1,
    etc: 1, eg: 1, ie: 1, st: 1, fig: 1, al: 1, ed: 1, vol: 1,
    pp: 1, ca: 1, approx: 1, dept: 1, inc: 1, ltd: 1, co: 1,
  };

  function decodeHtmlEntities(src) {
    return String(src || "").replace(/&(#x?[0-9a-f]+|[a-z][a-z0-9]+);/gi, function (full, body) {
      if (body.charAt(0) === "#") {
        const hex = body.charAt(1) === "x" || body.charAt(1) === "X";
        const cp = hex ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
        if (!cp || cp < 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return full;
        if (cp < 32 && cp !== 9 && cp !== 10 && cp !== 13) return "";
        const ch = String.fromCodePoint(cp);
        if (/[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/.test(ch)) return " ";
        return ch;
      }
      const named = {
        amp: "&", lt: "<", gt: ">", quot: '"', apos: "'",
        nbsp: " ", ensp: " ", emsp: " ", emspc: " ",
        emsp13: " ", emsp14: " ", numsp: " ", puncsp: " ", thinsp: " ", hairsp: " ",
        hellip: "…", mdash: "—", ndash: "–", laquo: "«", raquo: "»",
        bull: "•", middot: "·", copy: "©", reg: "®", trade: "™",
      };
      const ch = named[body.toLowerCase()];
      return ch == null ? full : ch;
    });
  }

  function stripFencedCode(src) {
    const lines = String(src || "").split("\n");
    const out = [];
    let inFence = false;
    let mark = "";
    let len = 0;
    for (let i = 0; i < lines.length; i++) {
      const open = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(lines[i]);
      if (open) {
        const ch = open[1].charAt(0);
        if (!inFence) {
          inFence = true;
          mark = ch;
          len = open[1].length;
          continue;
        }
        if (ch === mark && open[1].length >= len) {
          inFence = false;
          mark = "";
          len = 0;
          continue;
        }
      }
      if (!inFence) out.push(lines[i]);
    }
    return out.join("\n");
  }

  function stripHtml(src) {
    let s = String(src || "");
    s = s.replace(/<!--[\s\S]*?-->/g, " ");
    s = s.replace(/<(https?:\/\/[^>\s]+)>/gi, "$1");
    s = s.replace(
      /<(script|style|iframe|object|embed|svg|math|noscript|template|textarea|noembed|noframes|canvas|form)\b[^>]*>[\s\S]*?<\/\1>/gi,
      " "
    );
    s = s.replace(
      /<(script|style|iframe|object|embed|svg|math|noscript|template|textarea|noembed|noframes|canvas|form)\b[^>]*\/?>/gi,
      " "
    );
    s = s.replace(/<pre\b[^>]*>[\s\S]*?<\/pre>/gi, "\n");
    s = s.replace(/<img\b[^>]*>/gi, " ");
    s = s.replace(/<hr\b[^>]*\/?>/gi, "\n");
    s = s.replace(/<br\b[^>]*\/?>/gi, "\n");
    s = s.replace(/<\/(p|h[1-6]|blockquote|ul|ol|table|pre|figure|address)>/gi, "\n\n");
    s = s.replace(/<\/(div|li|tr|section|header|footer|center|caption|figcaption|article)>/gi, "\n");
    s = s.replace(/<\/t[dh]>/gi, " ");
    s = s.replace(/<\/?[a-z][a-z0-9:-]*\b[^>]*>/gi, "");
    return decodeHtmlEntities(s);
  }

  // Punctuation and an unmatched closer stay in the excerpt. The address does not.
  function excerptUrlTrail(raw) {
    let url = String(raw || "");
    let trail = "";
    while (url) {
      const parts = splitPlainUrl(url);
      if (parts.url !== url) {
        trail = parts.trail + trail;
        url = parts.url;
        continue;
      }
      const ch = url.charAt(url.length - 1);
      let peel = false;
      if (ch === "]" || ch === "}") {
        const open = ch === "]" ? "[" : "{";
        let opens = 0;
        let closes = 0;
        for (let k = 0; k < url.length; k++) {
          const c = url.charAt(k);
          if (c === open) opens++;
          else if (c === ch) closes++;
        }
        peel = closes > opens;
      } else if (ch === '"' || ch === "'" || ch === "”" || ch === "’") {
        peel = true;
      }
      if (!peel) break;
      trail = ch + trail;
      url = url.slice(0, -1);
    }
    return trail;
  }

  // A bare http(s) address at i. A URL glued to a word, or cut off by the
  // ellipsis, stays text. Trailing punctuation stays outside the address.
  function excerptPlainUrlAt(s, i) {
    if (i > 0 && /[A-Za-z0-9@＠/]/.test(s.charAt(i - 1))) return null;
    const match = /^https?:\/\/[^\s<]+/i.exec(s.slice(i));
    if (!match) return null;
    const raw = match[0];
    if (raw.charAt(raw.length - 1) === "…") return null;
    const trail = excerptUrlTrail(raw);
    const url = raw.slice(0, raw.length - trail.length);
    if (!url || !isSafePostUrl(url, "href")) return null;
    return { url: url, trail: trail, end: i + raw.length };
  }

  // :) ;) :D and the same face with a nose (- ^ ') or a tear (').
  // A letter mouth must end the token, so "see :Dogs" is not a face.
  function excerptTextEmojiAt(s, i) {
    const eye = s.charAt(i);
    if (eye !== ":" && eye !== ";") return false;
    let j = i + 1;
    const n1 = s.charAt(j);
    const n2 = s.charAt(j + 1);
    if (n1 === "'" && (n2 === "-" || n2 === "^")) j += 2;
    else if (n1 === "-" || n1 === "^" || n1 === "'") j += 1;
    const mouth = s.charAt(j);
    if (!mouth) return false;
    const next = s.charAt(j + 1);
    if ("()[]{}<>*|".indexOf(mouth) !== -1) return true;
    if (mouth === "/" || mouth === "\\") {
      return next !== "/" && next !== "\\" && !/[A-Za-z0-9]/.test(next);
    }
    if ("DdPpOo3SsXx".indexOf(mouth) !== -1) return !/[A-Za-z0-9]/.test(next);
    return false;
  }

  // One space stays in front of a text face when the source had space there.
  // The space after the face is already one space. Other punctuation still tightens.
  function squeezeExcerptPunct(src) {
    const s = String(src || "");
    let out = "";
    let i = 0;
    while (i < s.length) {
      const ch = s.charAt(i);
      if (ch !== " " && ch !== "\t") {
        out += ch;
        i++;
        continue;
      }
      let j = i + 1;
      while (s.charAt(j) === " " || s.charAt(j) === "\t") j++;
      const punct = s.charAt(j);
      if (punct && ".,;:!?".indexOf(punct) !== -1) {
        if ((punct === ":" || punct === ";") && excerptTextEmojiAt(s, j)) out += " ";
        i = j;
        continue;
      }
      out += s.slice(i, j);
      i = j;
    }
    return out;
  }

  function tidyExcerptGaps(src, preserve) {
    let out = String(src || "");
    out = out.replace(/\(\s*\)/g, "");
    out = out.replace(/\[\s*\]/g, "");
    out = out.replace(/\{\s*\}/g, "");
    out = out.replace(/(?:["“”]){2}/g, "");
    out = out.replace(/(?:['’]){2}/g, "");
    out = out.replace(/[ \t]{2,}/g, " ");
    out = squeezeExcerptPunct(out);
    out = out.replace(/[ \t]*\n[ \t]*/g, "\n");
    if (preserve) out = out.replace(/\n{3,}/g, "\n\n");
    else out = out.replace(/\n{2,}/g, "\n");
    return out.trim();
  }

  // Bare http(s) addresses are not excerpt text. Drop them before measuring maxLen.
  function stripPlainUrls(src, preserve) {
    const s = String(src || "");
    let out = "";
    let i = 0;
    while (i < s.length) {
      const match = /https?:\/\/[^\s<]+/i.exec(s.slice(i));
      if (!match) {
        out += s.slice(i);
        break;
      }
      const at = i + match.index;
      if (at > 0 && /[A-Za-z0-9@＠/]/.test(s.charAt(at - 1))) {
        out += s.slice(i, at + match[0].length);
        i = at + match[0].length;
        continue;
      }
      out += s.slice(i, at);
      out += excerptUrlTrail(match[0]);
      i = at + match[0].length;
    }
    return tidyExcerptGaps(out, preserve);
  }

  function mapOutsideUrls(src, fn) {
    const s = String(src || "");
    const re = /https?:\/\/[^\s<]+/gi;
    let out = "";
    let last = 0;
    let match;
    while ((match = re.exec(s))) {
      out += fn(s.slice(last, match.index));
      out += match[0];
      last = match.index + match[0].length;
    }
    out += fn(s.slice(last));
    return out;
  }

  function stripEmphasisMarkers(src) {
    return mapOutsideUrls(src, function (chunk) {
      let out = chunk;
      for (let n = 0; n < 4; n++) {
        const next = out
          .replace(/~~([^~\n]+)~~/g, "$1")
          .replace(/\*\*\*([^*\n]+)\*\*\*/g, "$1")
          .replace(/___([^_\n]+)___/g, "$1")
          .replace(/\*\*([^*\n]+)\*\*/g, "$1")
          .replace(/__([^_\n]+)__/g, "$1")
          .replace(/(^|[^\w*])\*([^*\n]+)\*(?!\*)/g, "$1$2")
          .replace(/(^|[^\w_])_([^_\n]+)_(?!_)/g, "$1$2");
        if (next === out) {
          out = next;
          break;
        }
        out = next;
      }
      return out.replace(/\*\*|__|~~/g, "");
    });
  }

  function stripInlineMarkdown(src) {
    const s = String(src || "");
    let out = "";
    let i = 0;
    while (i < s.length) {
      if (s.charAt(i) === "!" && s.charAt(i + 1) === "[") {
        const img = parseMarkdownImageAt(s, i);
        if (img) {
          i = img.end;
          continue;
        }
      }
      if (s.charAt(i) === "[") {
        const linked = parseLinkedMarkdownImageAt(s, i);
        if (linked) {
          i = linked.end;
          continue;
        }
        const link = parseMarkdownLinkAt(s, i);
        if (link) {
          const label = String(link.text || "").trim();
          if (label) out += label;
          i = link.end;
          continue;
        }
      }
      if (s.charAt(i) === "`") {
        let n = 0;
        while (s.charAt(i + n) === "`") n++;
        const fence = "`".repeat(n);
        const close = s.indexOf(fence, i + n);
        if (close > i) {
          out += s.slice(i + n, close);
          i = close + n;
          continue;
        }
      }
      if (s.charAt(i) === "\\" && i + 1 < s.length && /[\\`*_{}[\]()#+\-.!|>~]/.test(s.charAt(i + 1))) {
        out += s.charAt(i + 1);
        i += 2;
        continue;
      }
      out += s.charAt(i);
      i++;
    }
    out = out.replace(/!\[[^\]]*\]\[[^\]]*\]/g, "");
    out = out.replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1");
    out = out.replace(/\[\^[^\]]+\]/g, "");
    return stripEmphasisMarkers(out);
  }

  function isMdTableDelimiter(line) {
    let t = String(line || "").trim();
    if (!t || t.indexOf("|") < 0) return false;
    if (t.charAt(0) === "|") t = t.slice(1);
    if (t.charAt(t.length - 1) === "|") t = t.slice(0, -1);
    const cells = t.split("|");
    if (!cells.length) return false;
    for (let i = 0; i < cells.length; i++) {
      if (!/^\s*:?-+\:?\s*$/.test(cells[i])) return false;
    }
    return true;
  }

  function isMdTableRow(line) {
    const t = String(line || "").trim();
    if (!t || t.indexOf("|") < 0) return false;
    return !isMdTableDelimiter(t);
  }

  function formatMdTableRow(line) {
    let t = String(line || "").trim();
    if (t.charAt(0) === "|") t = t.slice(1);
    if (t.charAt(t.length - 1) === "|") t = t.slice(0, -1);
    const cells = t.split("|").map(function (cell) {
      return stripInlineMarkdown(cell).replace(/\s+/g, " ").trim();
    });
    return cells.join(" ").replace(/[ \t]{2,}/g, " ").trim();
  }

  function isThematicBreakLine(line) {
    return /^[ \t]{0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})[ \t]*$/.test(line);
  }

  function isSetextUnderline(line) {
    return /^[ \t]{0,3}(?:={3,}|-{3,})[ \t]*$/.test(line);
  }

  function looksLikeSetextText(line) {
    const prev = String(line || "").trim();
    if (!prev) return false;
    if (/[<>]/.test(prev)) return false;
    if (/^(?:-{3,}|\*{3,}|_{3,}|={3,})$/.test(prev)) return false;
    if (/^(?:#{1,6}(?:[ \t]|$)|[-*+][ \t]|\d{1,9}[.)][ \t]|>)/.test(prev)) return false;
    return true;
  }

  // Quote markers are not part of the line. Nested quotes peel the same way.
  function blockquoteBody(line) {
    return String(line || "").replace(/^(?:[ \t]{0,3}>[ \t]*)+/, "");
  }

  function renderInlineLine(raw) {
    let content = blockquoteBody(raw);
    content = content.replace(/^[ \t]{0,3}(?:[-*+]|\d{1,9}[.)])[ \t]+/, "");
    return stripInlineMarkdown(content).replace(/[ \t]+/g, " ").trim();
  }

  function excerptBreakRank(kind) {
    if (kind === "para") return 3;
    if (kind === "sep") return 2;
    return 1;
  }

  function cleanExcerptPiece(part, preserve) {
    const lines = String(part.text || "")
      .split("\n")
      .map(function (line) {
        return line.replace(/[ \t]+/g, " ").trim();
      })
      .filter(Boolean);
    if (!lines.length) return "";
    if (part.rows || preserve) return lines.join("\n");
    return lines.join(" ");
  }

  function excerptSeparator(brk, preserve, prevRows, nextRows) {
    if (prevRows || nextRows) {
      if (preserve && brk === "para") return "\n\n";
      return "\n";
    }
    if (!preserve) return " ";
    if (brk === "para") return "\n\n";
    return "\n";
  }

  function joinExcerptParts(parts, preserve) {
    const items = [];
    let brk = "";
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (part.break) {
        if (items.length && (!brk || excerptBreakRank(part.break) > excerptBreakRank(brk))) brk = part.break;
        continue;
      }
      const text = cleanExcerptPiece(part, preserve);
      if (!text) continue;
      if (items.length) {
        const prev = items[items.length - 1];
        items.push({
          text: excerptSeparator(brk, preserve, prev.rows, !!part.rows),
          rows: false,
        });
      }
      items.push({ text: text, rows: !!part.rows });
      brk = "";
    }
    let out = "";
    for (let i = 0; i < items.length; i++) out += items[i].text;
    out = out.replace(/[ \t]*\n[ \t]*/g, "\n");
    if (preserve) out = out.replace(/\n{3,}/g, "\n\n");
    else out = out.replace(/[ \t]{2,}/g, " ");
    return out.replace(/[ \t]{2,}/g, " ").trim();
  }

  function stripMarkdownBlocks(src, preserve) {
    const lines = String(src || "").split("\n");
    const parts = [];
    let buf = [];

    function flushBuf() {
      if (!buf.length) return;
      const text = buf
        .map(renderInlineLine)
        .filter(Boolean)
        .join("\n");
      buf = [];
      if (text.trim()) parts.push({ text: text });
    }

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const trimmed = line.trim();
      if (!trimmed) {
        flushBuf();
        parts.push({ break: "para" });
        continue;
      }
      if (/^[ \t]{0,3}\[[^\]]+\]:[ \t]+\S/.test(line)) continue;
      if (isMdTableRow(line) && i + 1 < lines.length && isMdTableDelimiter(lines[i + 1])) {
        flushBuf();
        const rows = [];
        const header = formatMdTableRow(line);
        if (header) rows.push(header);
        i += 2;
        while (i < lines.length && isMdTableRow(lines[i])) {
          const row = formatMdTableRow(lines[i]);
          if (row) rows.push(row);
          i++;
        }
        i--;
        if (rows.length) parts.push({ text: rows.join("\n"), rows: true });
        parts.push({ break: "para" });
        continue;
      }
      if (isSetextUnderline(trimmed) && buf.length && buf.every(looksLikeSetextText)) {
        const heading = buf.map(renderInlineLine).filter(Boolean).join(preserve ? "\n" : " ");
        buf = [];
        if (heading) parts.push({ text: heading });
        parts.push({ break: "para" });
        continue;
      }
      if (isThematicBreakLine(line) || isSetextUnderline(trimmed)) {
        flushBuf();
        parts.push({ break: "sep" });
        continue;
      }
      const heading = parseAtxHeadingLine(blockquoteBody(line));
      if (heading) {
        flushBuf();
        const text = stripInlineMarkdown(heading.text).replace(/\s+/g, " ").trim();
        if (text) parts.push({ text: text });
        parts.push({ break: "para" });
        continue;
      }
      buf.push(line);
    }
    flushBuf();
    return joinExcerptParts(parts, preserve);
  }

  function stripMarkdown(src, preserveLineBreaks) {
    let text = String(src || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    text = stripWorldmappinSnippets(text);
    text = stripFencedCode(text);
    return stripMarkdownBlocks(text, !!preserveLineBreaks);
  }

  function sanitizeExcerptText(src) {
    // Tags are already gone. Drop controls, then linkify escapes the rest.
    return String(src || "")
      .replace(/\r/g, "")
      .replace(/[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/g, " ")
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
  }

  function isDecimalDot(s, i) {
    return /\d/.test(s.charAt(i - 1)) && /\d/.test(s.charAt(i + 1));
  }

  function isAbbreviationDot(s, i) {
    let j = i - 1;
    while (j >= 0 && /[A-Za-z]/.test(s.charAt(j))) j--;
    const word = s.slice(j + 1, i);
    if (!word) return false;
    if (word.length === 1) return true;
    if (word.toLowerCase() === "no") {
      let k = i + 1;
      while (k < s.length && /\s/.test(s.charAt(k))) k++;
      return /\d/.test(s.charAt(k));
    }
    return !!EXCERPT_ABBREV[word.toLowerCase()];
  }

  function firstSentenceEnd(text) {
    const s = String(text || "");
    for (let i = 0; i < s.length; i++) {
      const ch = s.charAt(i);
      if (ch !== "." && ch !== "!" && ch !== "?" && ch !== "…" && ch !== "。" && ch !== "！" && ch !== "？") {
        continue;
      }
      if ((ch === "." || ch === "!" || ch === "?") && /[.!?]/.test(s.charAt(i + 1))) continue;
      if (ch === "." && (isDecimalDot(s, i) || isAbbreviationDot(s, i))) continue;
      let end = i + 1;
      while (end < s.length && /['"”’)\]]/.test(s.charAt(end))) end++;
      if (/[。！？…]/.test(ch) || end >= s.length || /\s/.test(s.charAt(end))) return end;
    }
    return -1;
  }

  // maxLen is the length of the returned text. The ellipsis is one of those characters.
  // A word that ends inside the budget stays. A word cut in half is left off.
  // abbreviated is false when only leading or trailing space was removed.
  function clipExcerpt(text, maxLen, firstSentence) {
    const limit = Number(maxLen) > 0 ? Math.floor(Number(maxLen)) : 180;
    const src = String(text || "").replace(/^\s+/, "");
    if (!src || limit < 1) return { text: "", abbreviated: false };
    if (firstSentence) {
      const sentence = firstSentenceEnd(src);
      if (sentence > 0 && sentence <= limit) {
        return {
          text: src.slice(0, sentence).replace(/[ \t]+$/, ""),
          abbreviated: /\S/.test(src.slice(sentence)),
        };
      }
    }
    if (src.length <= limit) return { text: src.replace(/\s+$/, ""), abbreviated: false };
    const budget = limit - 1;
    if (budget <= 0) return { text: "…", abbreviated: true };
    let end = budget;
    if (end < src.length) {
      const lead = src.charCodeAt(end - 1);
      const tail = src.charCodeAt(end);
      if (lead >= 0xd800 && lead <= 0xdbff && tail >= 0xdc00 && tail <= 0xdfff) end -= 1;
    }
    let slice = end > 0 ? src.slice(0, end) : "";
    const next = src.charAt(end);
    const last = slice.charAt(slice.length - 1);
    if (slice && next && !/\s/.test(next) && !/\s/.test(last)) {
      const trimmed = slice.replace(/\s+\S*$/, "");
      if (trimmed.trim()) slice = trimmed;
    }
    slice = slice.replace(/[\s\u00a0]+$/, "");
    if (!slice) return { text: "…", abbreviated: true };
    return { text: slice + "…", abbreviated: true };
  }

  function excerptLineLimit(value) {
    const n = Math.floor(Number(value));
    return n > 0 ? n : 0;
  }

  function excerptMode(preserveLineBreaks, preserveLinks, firstSentence, compactNewlines, maxLines) {
    if (preserveLineBreaks && typeof preserveLineBreaks === "object") {
      const opts = preserveLineBreaks;
      return {
        preserveLineBreaks: !!opts.preserveLineBreaks,
        preserveLinks: !!opts.preserveLinks,
        firstSentence: !!(opts.firstSentence || opts.sentence),
        compactNewlines: !!opts.compactNewlines,
        maxLines: excerptLineLimit(opts.maxLines),
      };
    }
    return {
      preserveLineBreaks: !!preserveLineBreaks,
      preserveLinks: !!preserveLinks,
      firstSentence: !!firstSentence,
      compactNewlines: !!compactNewlines,
      maxLines: excerptLineLimit(maxLines),
    };
  }

  // Keep the first maxLines output lines. A later line adds the ellipsis.
  function clipExcerptLines(text, maxLines) {
    const limit = excerptLineLimit(maxLines);
    const src = String(text || "");
    if (!src || !limit) return { text: src, abbreviated: false };
    const lines = src.split("\n");
    if (lines.length <= limit) return { text: src, abbreviated: false };
    const kept = lines.slice(0, limit).join("\n").replace(/[ \t\u00a0]+$/, "");
    if (!kept) return { text: "…", abbreviated: true };
    if (kept.charAt(kept.length - 1) === "…") return { text: kept, abbreviated: true };
    return { text: kept + "…", abbreviated: true };
  }

  function linkifyUsernames(text, preserveLinks) {
    const s = String(text || "");
    let out = "";
    let i = 0;
    while (i < s.length) {
      if (preserveLinks) {
        const plain = excerptPlainUrlAt(s, i);
        if (plain) {
          out += linkHtml(plain.url, plain.url) + escapeHtml(plain.trail);
          i = plain.end;
          continue;
        }
      }
      const at = s.charAt(i);
      if ((at === "@" || at === "＠") && isMentionBoundary(s.charAt(i - 1))) {
        const mention = /^([a-z][a-z0-9.\-]*[a-z0-9])/i.exec(s.slice(i + 1));
        if (mention && mention[1].length >= 3 && mention[1].length <= 16) {
          out += mentionHtml(at, mention[1]);
          i += 1 + mention[1].length;
          continue;
        }
      }
      out += escapeHtml(s.charAt(i));
      i++;
    }
    return out;
  }

  // Strip markdown, then HTML, then plain URLs unless preserveLinks is set.
  // maxLen counts that text. maxLines counts newline-separated output lines.
  // The ellipsis counts. @usernames become links. With preserveLinks, a plain
  // http(s) URL stays in the text and becomes a link too.
  // compactNewlines folds every break into one line when preserveLineBreaks is on.
  // Returns { html, abbreviated }. abbreviated is true when the clip drops post text.
  function excerpt(post, maxLen, preserveLineBreaks, preserveLinks, firstSentence, compactNewlines, maxLines) {
    const opts = excerptMode(
      preserveLineBreaks,
      preserveLinks,
      firstSentence,
      compactNewlines,
      maxLines
    );
    let text = stripMarkdown(post && post.body, opts.preserveLineBreaks);
    text = stripHtml(text);
    if (opts.preserveLinks) text = tidyExcerptGaps(text, opts.preserveLineBreaks);
    else text = stripPlainUrls(text, opts.preserveLineBreaks);
    text = sanitizeExcerptText(text);
    if (opts.preserveLineBreaks && opts.compactNewlines) text = text.replace(/\n{2,}/g, "\n");
    const lined = clipExcerptLines(text, opts.maxLines);
    const clipped = clipExcerpt(lined.text, maxLen, opts.firstSentence);
    return {
      html: linkifyUsernames(clipped.text, opts.preserveLinks),
      abbreviated: lined.abbreviated || clipped.abbreviated,
    };
  }

  /** Extract a YouTube video id from a URL string, or empty string. */
  function youtubeIdFromUrl(url) {
    if (!url) return "";
    const s = String(url);
    const m = s.match(
      /(?:youtube(?:-nocookie)?\.com\/(?:watch\?(?:[^#]*&)?v=|embed\/|shorts\/|live\/|v\/)|youtu\.be\/|youtube(?:-nocookie)?\.com\/.*?[?&]v=)([\w-]{11})/i
    );
    return m ? m[1] : "";
  }

  /** Extract a tweet/status id from an x.com or twitter.com URL, or empty string. */
  function tweetIdFromUrl(url) {
    if (!url) return "";
    const m = String(url).match(
      /^https?:\/\/(?:www\.|mobile\.)?(?:twitter|x)\.com\/(?:i\/web|[A-Za-z0-9_]+)\/status(?:es)?\/(\d+)/i
    );
    return m ? m[1] : "";
  }

  // The frame address and the size message share this id. Quotes would break
  // the attribute selector, so the actor and record key stay inside this set.
  const BSKY_EMBED_ID_RE =
    /^(?:did:plc:[a-z2-7]{24}|did:web:[a-z0-9.%:-]{1,240}|[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+)\/(?!\.{1,2}$)[A-Za-z0-9._:~-]{1,512}$/;

  function bskyDidWebOk(actor) {
    if (!/^did:web:[a-z0-9.%:-]{1,240}$/.test(actor)) return false;
    if (actor.indexOf("..") !== -1) return false;
    const rest = actor.slice("did:web:".length);
    return !!rest && rest.charAt(0) !== "." && rest.charAt(0) !== "-" && rest.charAt(0) !== ":";
  }

  function bskyHandleOk(actor) {
    if (!actor || actor.length > 253 || actor.indexOf("..") !== -1) return false;
    const parts = actor.split(".");
    if (parts.length < 2) return false;
    const labelRe = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
    for (let i = 0; i < parts.length; i++) {
      if (!labelRe.test(parts[i])) return false;
    }
    return /^[a-z]/.test(parts[parts.length - 1]);
  }

  function bskyActorOk(actor) {
    return /^did:plc:[a-z2-7]{24}$/.test(actor) || bskyDidWebOk(actor) || bskyHandleOk(actor);
  }

  // A plain bsky.app post. A profile, feed, or extra path stays a link.
  // Handles and DIDs are lowercased. The record key is case-sensitive.
  function bskyPostFromUrl(href) {
    const url = httpUrl(href);
    if (!url) return null;
    const host = bareHost(url);
    if (host !== "bsky.app" && host !== "www.bsky.app") return null;
    const match = /^\/profile\/([^/]+)\/post\/([^/]+)$/.exec(trimmedPath(url));
    if (!match) return null;
    let actor = match[1];
    let rkey = match[2];
    try {
      actor = decodeURIComponent(actor);
      rkey = decodeURIComponent(rkey);
    } catch (err) {
      return null;
    }
    actor = actor.toLowerCase();
    if (/[\/\\\s"'<>]/.test(actor) || /[\/\\\s"'<>]/.test(rkey)) return null;
    if (!bskyActorOk(actor) || rkey === "." || rkey === ".." || !/^[A-Za-z0-9._:~-]{1,512}$/.test(rkey)) {
      return null;
    }
    const key = actor + "/" + rkey;
    if (!BSKY_EMBED_ID_RE.test(key)) return null;
    return { actor: actor, rkey: rkey, key: key };
  }

  function parseAtxHeadingLine(line) {
    const m = String(line).match(/^[ \t]{0,3}(#{1,6})(?:[ \t]+|$)(.*)$/);
    if (!m) return null;
    const level = m[1].length;
    let text = m[2] || "";
    text = text.replace(/[ \t]+$/, "");
    text = text.replace(/[ \t]+#+$/, "");
    text = text.replace(/[ \t]+$/, "");
    return { level, text };
  }

  function worldmappinEmbedHtml(lat, lng, description) {
    const latN = Number(lat);
    const lngN = Number(lng);
    if (!Number.isFinite(latN) || !Number.isFinite(lngN)) return "";
    if (latN < -90 || latN > 90 || lngN < -180 || lngN > 180) return "";
    const q = encodeURIComponent(latN + "," + lngN);
    const title = String(description || "").trim() || "Map";
    return (
      '<div class="embed embed-map">' +
      '<iframe src="https://maps.google.com/maps?q=' +
      q +
      '&amp;z=14&amp;output=embed" allowfullscreen loading="lazy" title="' +
      escapeHtml(title) +
      '"></iframe>' +
      "</div>"
    );
  }

  function worldmappinLine(lat, lng, desc) {
    return "!worldmappin " + lat + " lat " + lng + " long " + (desc || "") + " d3scr";
  }

  // Comments and reference definitions would not survive markdown and the
  // whitelist. A plain line does, and the embed step turns it into the map.
  function replaceWorldmappinSnippets(s) {
    const toLine = function (_full, lat, lng, desc) {
      return "\n\n" + worldmappinLine(lat, lng, desc) + "\n\n";
    };
    s = s.replace(new RegExp("\\[\\/\\/\\]:\\s*#\\s*\\(" + WORLDMAPPIN_INNER + "\\)", "gi"), toLine);
    s = s.replace(new RegExp("<!--\\s*" + WORLDMAPPIN_INNER + "\\s*-->", "gi"), toLine);
    return s;
  }

  function preprocessHiveMarkdown(src) {
    let s = String(src || "").replace(/\r\n/g, "\n");
    s = replaceWorldmappinSnippets(s);
    s = rewriteKnownMediaPlayers(s);
    // A lone image address becomes a markdown image. Markdown renders it,
    // and the caption on the next line stays markdown. Bare media URLs that
    // are not images stay text so embedMedia can see them.
    s = s.replace(
      /^(https?:\/\/[^\s]+?\.(?:png|jpe?g|gif|webp|svg|bmp|avif)(?:\?[^\s]*)?)\s*$/gim,
      "![]($1)"
    );
    s = s.replace(
      /^(https?:\/\/(?:(?:i|images)\.ecency\.com|(?:i|img|images|cdn|files|media)\.inleo\.io)\/[^\s]+)\s*$/gim,
      "![]($1)"
    );
    return s;
  }

  // A Shorts page is a vertical video. A watch, live, or youtu.be link is landscape.
  function youtubeIsShort(url) {
    return /youtube(?:-nocookie)?\.com\/shorts\/[\w-]{11}/i.test(String(url || ""));
  }

  function youtubeEmbedHtml(id, kind) {
    if (!/^[\w-]{11}$/.test(id)) return "";
    const cls = kind === "portrait" ? "embed embed-portrait" : "embed";
    return (
      '<div class="' +
      cls +
      '">' +
      '<iframe src="https://www.youtube.com/embed/' +
      id +
      '" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowfullscreen loading="lazy" title="YouTube"></iframe>' +
      "</div>"
    );
  }

  // watch stays on /watch (legacy videos). embed stays on /embed (direct uploads).
  // A /shorts page is a direct upload, so it plays on /embed and starts portrait.
  // /@author/permlink is the public video page. It plays on /watch, which also
  // opens older videos. The old 3speak.tv iframe host does not.
  function threeSpeakPageId(path) {
    const match = /^\/@([a-z][a-z0-9.-]{1,14}[a-z0-9])\/([a-z0-9](?:[a-z0-9-]{0,254}[a-z0-9])?)$/.exec(path);
    if (!match) return "";
    const id = match[1] + "/" + match[2];
    if (id.length > 160 || id.indexOf("..") !== -1) return "";
    return id;
  }

  function threeSpeakFromUrl(href) {
    const raw = unescapeHtml(String(href || "")).trim();
    if (!raw) return null;
    let url;
    try {
      url = new URL(raw);
    } catch (err) {
      return null;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    const host = url.hostname.replace(/^www\./i, "").toLowerCase();
    if (host !== "3speak.tv" && host !== "play.3speak.tv") return null;
    let path = url.pathname.toLowerCase();
    if (path.length > 1 && path.charAt(path.length - 1) === "/") path = path.slice(0, -1);
    if (path === "/watch" || path === "/embed" || path === "/shorts") {
      const id = url.searchParams.get("v") || "";
      if (!/^[\w./-]{1,160}$/.test(id) || id.indexOf("..") !== -1) return null;
      return { id: id, route: path.slice(1) };
    }
    const pageId = threeSpeakPageId(path);
    if (!pageId) return null;
    return { id: pageId, route: "page" };
  }

  function threeSpeakEmbedHtml(id, route) {
    const safe = String(id || "");
    if (!/^[\w./-]{1,160}$/.test(safe) || safe.indexOf("..") !== -1) return "";
    const kind = route === "watch" || route === "page" ? "watch" : "embed";
    const short = route === "shorts";
    return (
      '<div class="embed' +
      (short ? " embed-portrait" : "") +
      '"' +
      (short ? ' data-speak-kind="short"' : "") +
      ">" +
      '<iframe src="https://play.3speak.tv/' +
      kind +
      "?v=" +
      safe +
      '&mode=iframe" allowfullscreen loading="lazy" title="3Speak"></iframe>' +
      "</div>"
    );
  }

  // Unlisted Vimeo videos use a 10-character hex privacy hash, either as
  // /123/5e2d1c1e6d or as ?h=5e2d1c1e6d. A word such as /transcript is not one.
  function vimeoPrivacyHash(value) {
    const hash = String(value || "");
    return /^[0-9a-fA-F]{10}$/.test(hash) ? hash : "";
  }

  // Plain vimeo.com and player.vimeo.com video URLs. Share-tracking query
  // parameters (share, fl, fe) are ignored. A markdown link is not parsed here.
  function vimeoFromUrl(href) {
    const raw = unescapeHtml(String(href || "")).trim();
    if (!raw) return null;
    let url;
    try {
      url = new URL(raw);
    } catch (err) {
      return null;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    const host = url.hostname.replace(/^www\./i, "").toLowerCase();
    let path = url.pathname;
    if (path.length > 1 && path.charAt(path.length - 1) === "/") path = path.slice(0, -1);
    let id = "";
    let hash = "";
    if (host === "player.vimeo.com") {
      const player = /^\/video\/(\d{1,12})$/.exec(path);
      if (!player) return null;
      id = player[1];
      hash = vimeoPrivacyHash(url.searchParams.get("h"));
    } else if (host === "vimeo.com") {
      const structured =
        /^\/(?:channels\/[^/]+|groups\/[^/]+\/videos|album\/\d+\/video|showcase\/\d+\/video|ondemand\/[^/]+|video)\/(\d{1,12})$/i.exec(
          path
        );
      if (structured) {
        id = structured[1];
        hash = vimeoPrivacyHash(url.searchParams.get("h"));
      } else {
        const plain = /^\/(\d{1,12})(?:\/([A-Za-z0-9]+))?$/.exec(path);
        if (!plain) return null;
        id = plain[1];
        if (plain[2]) {
          hash = vimeoPrivacyHash(plain[2]);
          if (!hash) return null;
        } else {
          hash = vimeoPrivacyHash(url.searchParams.get("h"));
        }
      }
    } else {
      return null;
    }
    if (!/^\d{1,12}$/.test(id)) return null;
    return { id: id, hash: hash };
  }

  function vimeoEmbedHtml(id, hash) {
    const safeId = String(id || "");
    if (!/^\d{1,12}$/.test(safeId)) return "";
    let src = "https://player.vimeo.com/video/" + safeId;
    const safeHash = vimeoPrivacyHash(hash);
    if (safeHash) src += "?h=" + safeHash;
    return (
      '<div class="embed">' +
      '<iframe src="' +
      src +
      '" allow="autoplay; fullscreen; picture-in-picture; clipboard-write; encrypted-media; web-share" allowfullscreen loading="lazy" referrerpolicy="strict-origin-when-cross-origin" title="Vimeo"></iframe>' +
      "</div>"
    );
  }

  function httpUrl(href) {
    const raw = unescapeHtml(String(href || "")).trim();
    if (!raw || raw.length > 2000) return null;
    let url;
    try {
      url = new URL(raw);
    } catch (err) {
      return null;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username || url.password) return null;
    return url;
  }

  function bareHost(url) {
    return String(url.hostname || "")
      .toLowerCase()
      .replace(/\.$/, "");
  }

  function trimmedPath(url) {
    let path = url.pathname || "/";
    if (path.length > 1 && path.charAt(path.length - 1) === "/") path = path.slice(0, -1);
    return path;
  }

  // The iframe src is one we built. Reject anything that is not that player.
  function trustedPlayerSrc(src) {
    let url;
    try {
      url = new URL(src);
    } catch (err) {
      return false;
    }
    if (url.protocol !== "https:" || url.username || url.password) return false;
    const host = bareHost(url);
    const path = url.pathname || "/";
    if (host === "rumble.com") {
      return (
        /^\/embed\/[a-z0-9]{4,20}(?:\.[a-z0-9]{4,20})?\/?$/i.test(path) &&
        !url.search &&
        !url.hash
      );
    }
    if (host === "peertube.tv" || host === "blurt.media") {
      if (!/^\/videos\/embed\/(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[A-Za-z0-9_-]{22})$/i.test(path)) {
        return false;
      }
      const keys = Array.from(url.searchParams.keys());
      for (let i = 0; i < keys.length; i++) {
        if (keys[i] !== "start" && keys[i] !== "stop") return false;
      }
      return !url.hash;
    }
    if (host === "play.d.tube") {
      if (path !== "/") return false;
      if (!dtubeIdOk(url.searchParams.get("v"))) return false;
      const keys = Array.from(url.searchParams.keys());
      for (let i = 0; i < keys.length; i++) {
        if (keys[i] !== "v" && keys[i] !== "t") return false;
      }
      return !url.hash;
    }
    if (host === "odysee.com") {
      if (path.indexOf("/$/embed/") !== 0 || path.indexOf("..") !== -1) return false;
      const keys = Array.from(url.searchParams.keys());
      for (let i = 0; i < keys.length; i++) {
        if (keys[i] !== "t") return false;
      }
      return !url.hash;
    }
    if (host === "www.skatehype.com") {
      if (path !== "/ifplay.php") return false;
      if (!/^\d{1,12}$/.test(url.searchParams.get("v") || "")) return false;
      const keys = Array.from(url.searchParams.keys());
      return keys.length === 1 && keys[0] === "v" && !url.hash;
    }
    if (host === "www.tiktok.com") {
      return /^\/player\/v1\/[0-9]{8,22}$/.test(path) && !url.search && !url.hash;
    }
    if (host === "player.twitch.tv") {
      if (path !== "/") return false;
      const parent = pageEmbedHost();
      if (!parent || url.searchParams.get("parent") !== parent) return false;
      if (!/^v\d{5,16}$/.test(url.searchParams.get("video") || "")) return false;
      if (url.searchParams.get("autoplay") !== "false") return false;
      const time = url.searchParams.get("time");
      if (time != null && (!time || time !== twitchTime(time))) return false;
      const keys = Array.from(url.searchParams.keys());
      for (let i = 0; i < keys.length; i++) {
        if (keys[i] !== "video" && keys[i] !== "parent" && keys[i] !== "autoplay" && keys[i] !== "time") {
          return false;
        }
      }
      return !url.hash;
    }
    if (host === "clips.twitch.tv") {
      if (path !== "/embed") return false;
      const parent = pageEmbedHost();
      if (!parent || url.searchParams.get("parent") !== parent) return false;
      if (!twitchClipOk(url.searchParams.get("clip") || "")) return false;
      if (url.searchParams.get("autoplay") !== "false") return false;
      const keys = Array.from(url.searchParams.keys());
      for (let i = 0; i < keys.length; i++) {
        if (keys[i] !== "clip" && keys[i] !== "parent" && keys[i] !== "autoplay") return false;
      }
      return !url.hash;
    }
    if (host === "player.bilibili.com") return bilibiliPlayerSrcOk(url);
    if (host === "embed.nicovideo.jp") return niconicoPlayerSrcOk(url);
    if (host === "vk.com") return vkPlayerSrcOk(url);
    if (host === "rutube.ru") return rutubePlayerSrcOk(url);
    if (host === "vod.sooplive.com") return soopPlayerSrcOk(url);
    if (host === "open.douyin.com") return douyinPlayerSrcOk(url);
    if (host === "chzzk.naver.com") return chzzkPlayerSrcOk(url);
    return false;
  }

  // Twitch refuses to play unless parent is the hostname of this page.
  function pageEmbedHost() {
    if (typeof location === "undefined" || !location.hostname) return "";
    const host = String(location.hostname).toLowerCase().replace(/\.$/, "");
    if (!/^[a-z0-9.-]{1,253}$/.test(host) || host.indexOf("..") !== -1) return "";
    return host;
  }

  function twitchTime(value) {
    const v = String(value || "");
    if (/^(?:\d{1,5}h)?(?:\d{1,5}m)?(?:\d{1,5}s)$/.test(v) && /[hms]/.test(v)) return v;
    if (/^\d{1,6}$/.test(v)) return v + "s";
    return "";
  }

  function twitchClipOk(slug) {
    if (!/^[A-Za-z0-9][A-Za-z0-9-]{4,99}$/.test(slug)) return false;
    const blocked = { embed: 1, directory: 1, videos: 1, settings: 1, login: 1, signup: 1 };
    return !blocked[slug.toLowerCase()];
  }

  function iframeEmbedHtml(src, title, kind, sandbox, referrer) {
    if (!trustedPlayerSrc(src)) return "";
    let cls = "embed";
    if (kind === "portrait" || kind === "douyin") cls += " embed-portrait";
    if (kind === "douyin") cls += " embed-douyin";
    else if (kind === "douyin-wide") cls += " embed-douyin-wide";
    else if (kind === "twitch") cls += " embed-twitch";
    const sand = sandbox
      ? ' sandbox="allow-same-origin allow-scripts allow-popups allow-forms"'
      : "";
    const ref = referrer ? ' referrerpolicy="' + escapeHtml(referrer) + '"' : "";
    const scroll = kind === "douyin" || kind === "douyin-wide" ? ' scrolling="no"' : "";
    return (
      '<div class="' +
      cls +
      '">' +
      '<iframe src="' +
      escapeHtml(src) +
      '"' +
      ref +
      scroll +
      ' allow="fullscreen; picture-in-picture"' +
      sand +
      ' allowfullscreen loading="lazy" title="' +
      escapeHtml(title || "Video") +
      '"></iframe>' +
      "</div>"
    );
  }

  // Only an /embed/ address is a player. A short id is not the embed id,
  // and a watch page is not either, so both stay links.
  function rumbleFromUrl(href) {
    const url = httpUrl(href);
    if (!url) return null;
    const host = bareHost(url);
    if (host !== "rumble.com" && host !== "www.rumble.com") return null;
    const path = trimmedPath(url);
    if (!path || path.length > 300 || path.indexOf("..") !== -1) return null;
    if (/[<>"'\\\s]/.test(path)) return null;
    const embed = /^\/embed\/([a-z0-9]{4,20}(?:\.[a-z0-9]{4,20})?)$/i.exec(path);
    if (!embed) return null;
    const src = "https://rumble.com/embed/" + embed[1].toLowerCase() + "/";
    return { src: src, plain: src, title: "Rumble" };
  }

  function peerTime(value) {
    const v = String(value || "");
    if (/^\d{1,6}$/.test(v)) return v;
    if (/^(?:\d{1,4}h)?(?:\d{1,4}m)?(?:\d{1,4}s)$/.test(v) && /[hms]/.test(v)) return v;
    return "";
  }

  function peerTubeIdOk(id) {
    return (
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ||
      /^[A-Za-z0-9_-]{22}$/.test(id)
    );
  }

  // These two PeerTube sites only. Other instances stay links. The player is
  // the column-wide .embed box, not the fixed 560×315 share snippet. A taller
  // video and any other ratio are applied after the API returns aspectRatio.
  // A channel, account, or playlist page stays a link. Blurt still wins the
  // feed card when a poster image comes first. peertube.tv does not.
  const PEER_INSTANCES = {
    "peertube.tv": { origin: "https://peertube.tv", title: "PeerTube", lead: false },
    "blurt.media": { origin: "https://blurt.media", title: "Blurt", lead: true },
    "www.blurt.media": { origin: "https://blurt.media", title: "Blurt", lead: true },
  };

  function peerInstanceFromUrl(href) {
    const url = httpUrl(href);
    if (!url) return null;
    const instance = PEER_INSTANCES[bareHost(url)];
    if (!instance) return null;
    const path = trimmedPath(url);
    const watch = /^\/w\/([^/]+)$/.exec(path) || /^\/videos\/(?:watch|embed)\/([^/]+)$/.exec(path);
    if (!watch) return null;
    let id = watch[1];
    try {
      id = decodeURIComponent(id);
    } catch (err) {
      return null;
    }
    if (!peerTubeIdOk(id)) return null;
    const start = peerTime(url.searchParams.get("start"));
    const stop = peerTime(url.searchParams.get("stop"));
    let query = "";
    if (start) query += "start=" + start;
    if (stop) query += (query ? "&" : "") + "stop=" + stop;
    const src = instance.origin + "/videos/embed/" + id + (query ? "?" + query : "");
    const plain = instance.origin + "/w/" + id + (query ? "?" + query : "");
    return {
      src: src,
      plain: plain,
      title: instance.title,
      sandbox: true,
      lead: instance.lead,
      origin: instance.origin,
    };
  }

  // play.d.tube accepts a UUID or a 21–22 character base58 short id.
  const DTUBE_B58 = /^[1-9A-HJ-NP-Za-km-z]{21,22}$/;

  function dtubeIdOk(id) {
    const value = String(id || "");
    return (
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) ||
      DTUBE_B58.test(value)
    );
  }

  function dtubeIdFromParts(parts) {
    if (!parts.length) return "";
    if (parts[0] === "watch" && parts.length === 2 && dtubeIdOk(parts[1])) return parts[1];
    if (parts[0] === "embed" && parts.length === 2 && dtubeIdOk(parts[1])) return parts[1];
    if (parts[0] === "v" && parts.length >= 2 && dtubeIdOk(parts[parts.length - 1])) {
      return parts[parts.length - 1];
    }
    if (parts.length === 1 && dtubeIdOk(parts[0])) return parts[0];
    return "";
  }

  function dtubeFromUrl(href) {
    const url = httpUrl(href);
    if (!url) return null;
    const host = bareHost(url);
    let id = "";
    if (host === "play.d.tube") {
      id = url.searchParams.get("v") || "";
      if (!dtubeIdOk(id)) {
        const parts = trimmedPath(url).split("/").filter(Boolean);
        id = dtubeIdFromParts(parts);
      }
    } else if (host === "d.tube" || host === "www.d.tube") {
      const parts = trimmedPath(url).split("/").filter(Boolean);
      id = dtubeIdFromParts(parts);
      if (!id) {
        let hash = url.hash || "";
        if (hash.charAt(0) === "#") hash = hash.slice(1);
        if (hash.charAt(0) === "!") hash = hash.slice(1);
        const hashPath = hash.split("?")[0];
        const hashParts = hashPath.split("/").filter(Boolean);
        id = dtubeIdFromParts(hashParts);
      }
    } else {
      return null;
    }
    if (!dtubeIdOk(id)) return null;
    const t = url.searchParams.get("t") || "";
    const start = /^\d{1,6}$/.test(t) ? t : "";
    const src = "https://play.d.tube/?v=" + encodeURIComponent(id) + (start ? "&t=" + start : "");
    const plain = "https://d.tube/watch/" + id + (start ? "?t=" + start : "");
    return { src: src, plain: plain, title: "DTube" };
  }

  function claimSegment(raw) {
    let s = String(raw || "");
    try {
      s = decodeURIComponent(s);
    } catch (err) {
      return "";
    }
    if (!s || s.length > 180 || s === "." || s === "..") return "";
    if (s.indexOf("/") !== -1) return "";
    if (/[\u0000-\u001F\u007F<>"\\?#]/.test(s)) return "";
    return s;
  }

  function claimPath(parts) {
    const out = [];
    for (let i = 0; i < parts.length; i++) {
      const seg = claimSegment(parts[i]);
      if (!seg) return "";
      out.push(encodeURIComponent(seg).replace(/%40/g, "@").replace(/%3A/gi, ":"));
    }
    return out.join("/");
  }

  // A channel page is one @name segment. A video has a claim id or a second segment.
  function odyseeFromUrl(href) {
    const url = httpUrl(href);
    if (!url) return null;
    const host = bareHost(url);
    if (host !== "odysee.com" && host !== "www.odysee.com") return null;
    let parts = (url.pathname || "").split("/").filter(Boolean);
    if (!parts.length || parts.length > 6) return null;
    if (parts[0] === "$") {
      if (parts[1] !== "embed") return null;
      parts = parts.slice(2);
    }
    if (!parts.length || parts.length > 3) return null;
    if (parts.length === 1 && parts[0].charAt(0) === "@") return null;
    if (parts.length === 1 && parts[0].indexOf(":") < 0) return null;
    const path = claimPath(parts);
    if (!path) return null;
    const t = url.searchParams.get("t") || "";
    const start = /^\d{1,6}$/.test(t) ? t : "";
    // view=shorts is the shorts-viewer hint on a watch or embed address.
    // The player stays the normal embed. The frame is the 9:16 portrait box.
    // autoplay and referral params stay off the player. The plain address
    // keeps the hint so a pasted iframe still comes back portrait.
    const short = String(url.searchParams.get("view") || "").trim().toLowerCase() === "shorts";
    const src = "https://odysee.com/$/embed/" + path + (start ? "?t=" + start : "");
    let plainQuery = "";
    if (short) plainQuery += "view=shorts";
    if (start) plainQuery += (plainQuery ? "&" : "") + "t=" + start;
    const plain = "https://odysee.com/" + path + (plainQuery ? "?" + plainQuery : "");
    const info = { src: src, plain: plain, title: "Odysee" };
    if (short) info.kind = "portrait";
    return info;
  }

  function skatehypeId(parts) {
    for (let i = 0; i < parts.length; i++) {
      const m = /^(\d{1,12})(?:\.html?)?$/i.exec(parts[i]);
      if (m) return m[1];
    }
    return "";
  }

  function skatehypeFromUrl(href) {
    const url = httpUrl(href);
    if (!url) return null;
    const host = bareHost(url);
    if (host !== "skatehype.com" && host !== "www.skatehype.com") return null;
    const parts = trimmedPath(url).split("/").filter(Boolean);
    if (!parts.length) return null;
    let id = "";
    if (parts[0].toLowerCase() === "ifplay.php") {
      const v = url.searchParams.get("v") || "";
      if (/^\d{1,12}$/.test(v)) id = v;
    } else if (parts[0].toLowerCase() === "v") {
      id = skatehypeId(parts.slice(1));
    }
    if (!id) return null;
    const plain = "https://www.skatehype.com/v/" + id;
    const src = "https://www.skatehype.com/ifplay.php?v=" + id;
    // Almost every Skate Hype clip is vertical. A wider preview image can
    // switch this frame back to landscape after it loads.
    return { src: src, plain: plain, title: "Skate Hype", kind: "portrait" };
  }

  function skatehypePosterUrl(body, id) {
    const needle = "-" + id + "-hive.";
    const re = /https?:\/\/(?:www\.)?skatehype\.com\/tempimg\/[^\s"'<>]+/gi;
    let match;
    while ((match = re.exec(String(body || "")))) {
      const url = match[0].replace(/[),.;]+$/, "");
      if (url.indexOf(needle) !== -1) return url;
    }
    return "";
  }

  function tiktokIdOk(id) {
    return /^[0-9]{8,22}$/.test(String(id || ""));
  }

  function tiktokHostOk(host) {
    return host === "tiktok.com" || host === "www.tiktok.com" || host === "m.tiktok.com";
  }

  // A vm/vt or /t/ share link hides the video id behind a redirect the
  // browser cannot read. Only an address that already contains the id plays.
  function tiktokFromUrl(href) {
    const url = httpUrl(href);
    if (!url) return null;
    const host = bareHost(url);
    if (!tiktokHostOk(host)) return null;
    const path = trimmedPath(url);
    if (!path || path.length > 300 || path.indexOf("..") !== -1) return null;
    if (/[<>"'\\\s]/.test(path)) return null;
    const player = /^\/player\/v1\/([0-9]{8,22})$/.exec(path);
    const embed = /^\/embed(?:\/v2)?\/([0-9]{8,22})$/.exec(path);
    const watch = /^\/@[^/]+\/video\/([0-9]{8,22})$/.exec(path);
    const id = (player || embed || watch || [])[1] || "";
    if (!tiktokIdOk(id)) return null;
    const src = "https://www.tiktok.com/player/v1/" + id;
    return { src: src, plain: src, title: "TikTok", kind: "portrait" };
  }

  function twitchVideoSrc(id, time) {
    const host = pageEmbedHost();
    if (!host || !/^\d{5,16}$/.test(id)) return "";
    let src = "https://player.twitch.tv/?video=v" + id + "&parent=" + host;
    if (time) src += "&time=" + time;
    return src + "&autoplay=false";
  }

  function twitchClipSrc(slug) {
    const host = pageEmbedHost();
    if (!host || !twitchClipOk(slug)) return "";
    return "https://clips.twitch.tv/embed?clip=" + slug + "&parent=" + host + "&autoplay=false";
  }

  function twitchFromUrl(href) {
    const url = httpUrl(href);
    if (!url) return null;
    const host = bareHost(url);
    const path = trimmedPath(url);
    if (!path || path.length > 300 || path.indexOf("..") !== -1) return null;
    if (/[<>"'\\\s]/.test(path)) return null;
    if (!pageEmbedHost()) return null;
    const time = twitchTime(url.searchParams.get("t") || url.searchParams.get("time") || "");
    if (host === "player.twitch.tv") {
      if (path !== "/") return null;
      let video = url.searchParams.get("video") || "";
      if (/^v\d{5,16}$/i.test(video)) video = video.slice(1);
      const src = twitchVideoSrc(video, time);
      if (!src) return null;
      const plain = "https://www.twitch.tv/videos/" + video + (time ? "?t=" + time : "");
      return { src: src, plain: plain, title: "Twitch", kind: "twitch" };
    }
    if (host === "clips.twitch.tv") {
      const slug = path === "/embed" ? url.searchParams.get("clip") || "" : path.indexOf("/", 1) === -1 ? path.slice(1) : "";
      const src = twitchClipSrc(slug);
      if (!src) return null;
      return { src: src, plain: "https://clips.twitch.tv/" + slug, title: "Twitch", kind: "twitch" };
    }
    if (host !== "twitch.tv" && host !== "www.twitch.tv" && host !== "m.twitch.tv") return null;
    const vod = /^\/videos\/v?(\d{5,16})$/i.exec(path);
    if (vod) {
      const src = twitchVideoSrc(vod[1], time);
      if (!src) return null;
      const plain = "https://www.twitch.tv/videos/" + vod[1] + (time ? "?t=" + time : "");
      return { src: src, plain: plain, title: "Twitch", kind: "twitch" };
    }
    const clip = /^\/(?:[^/]+\/)?clip\/([A-Za-z0-9][A-Za-z0-9-]{4,99})$/.exec(path);
    if (!clip) return null;
    const src = twitchClipSrc(clip[1]);
    if (!src) return null;
    return { src: src, plain: "https://clips.twitch.tv/" + clip[1], title: "Twitch", kind: "twitch" };
  }

  // The Reel player does not load reliably, so the page stays a link.
  function instagramFromUrl(href) {
    const url = httpUrl(href);
    if (!url) return null;
    const host = bareHost(url);
    if (
      host !== "instagram.com" &&
      host !== "www.instagram.com" &&
      host !== "m.instagram.com" &&
      host !== "instagr.am"
    ) {
      return null;
    }
    const path = trimmedPath(url);
    if (!path || path.indexOf("..") !== -1) return null;
    const match = /^\/reels?\/([A-Za-z0-9_-]{5,30})(?:\/embed(?:\/captioned)?)?$/.exec(path);
    if (!match) return null;
    let code = match[1];
    try {
      code = decodeURIComponent(code);
    } catch (err) {
      return null;
    }
    if (!/^[A-Za-z0-9_-]{5,30}$/.test(code)) return null;
    return { plain: "https://www.instagram.com/reel/" + code + "/", title: "Instagram" };
  }

  // A positive integer with no leading zero. maxDigits includes the first digit.
  function embedInt(value, maxDigits) {
    const v = String(value || "").trim();
    const cap = maxDigits > 1 ? maxDigits - 1 : 0;
    if (!new RegExp("^[1-9]\\d{0," + cap + "}$").test(v)) return "";
    return v;
  }

  // Seconds, or 1h2m3s. The players below take a whole number of seconds.
  function clockSeconds(value) {
    const direct = embedInt(value, 6);
    if (direct) return direct;
    const m = /^(?:(\d{1,3})h)?(?:(\d{1,3})m)?(?:(\d{1,3})s)?$/i.exec(String(value || "").trim());
    if (!m || (!m[1] && !m[2] && !m[3])) return "";
    const sec = Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0);
    if (sec < 1 || sec > 999999) return "";
    return String(sec);
  }

  function onlyQueryKeys(url, allowed) {
    const keys = Array.from(url.searchParams.keys());
    for (let i = 0; i < keys.length; i++) {
      if (!allowed[keys[i]]) return false;
    }
    return !url.hash;
  }

  // Official player: player.bilibili.com/player.html?bvid= or ?aid= or
  // ?episodeId= / ?seasonId=. A watch page does not say portrait or landscape.
  // Bilibili's view API only allows its own origin, so the frame stays 16:9
  // unless the address sets orientation or both dimensions. p is the part.
  function bilibiliPlayerSrcOk(url) {
    if ((url.pathname || "/") !== "/player.html") return false;
    if (!onlyQueryKeys(url, { bvid: 1, aid: 1, episodeId: 1, seasonId: 1, p: 1, t: 1 })) return false;
    const bvid = url.searchParams.get("bvid") || "";
    const aid = url.searchParams.get("aid") || "";
    const episodeId = url.searchParams.get("episodeId") || "";
    const seasonId = url.searchParams.get("seasonId") || "";
    const present = [bvid, aid, episodeId, seasonId].filter(Boolean);
    if (present.length !== 1) return false;
    if (bvid && !/^BV[0-9A-Za-z]{10}$/.test(bvid)) return false;
    if (aid && !embedInt(aid, 16)) return false;
    if (episodeId && !embedInt(episodeId, 12)) return false;
    if (seasonId && !embedInt(seasonId, 12)) return false;
    const p = url.searchParams.get("p");
    if (p != null && !embedInt(p, 4)) return false;
    const t = url.searchParams.get("t");
    if (t != null && !embedInt(t, 6)) return false;
    return true;
  }

  function bilibiliPack(info) {
    let query = "";
    if (info.bvid) query = "bvid=" + info.bvid;
    else if (info.aid) query = "aid=" + info.aid;
    else if (info.episodeId) query = "episodeId=" + info.episodeId;
    else if (info.seasonId) query = "seasonId=" + info.seasonId;
    else return null;
    const ugc = !!(info.bvid || info.aid);
    if (ugc && info.p) query += "&p=" + info.p;
    if (info.t) query += "&t=" + info.t;
    const src = "https://player.bilibili.com/player.html?" + query;
    let plain = "https://www.bilibili.com";
    if (info.bvid) plain += "/video/" + info.bvid;
    else if (info.aid) plain += "/video/av" + info.aid;
    else if (info.episodeId) plain += "/bangumi/play/ep" + info.episodeId;
    else plain += "/bangumi/play/ss" + info.seasonId;
    const extra = [];
    if (ugc && info.p) extra.push("p=" + info.p);
    if (info.t) extra.push("t=" + info.t);
    if (extra.length) plain += "?" + extra.join("&");
    return { src: src, plain: plain, title: "Bilibili" };
  }

  function bilibiliFromUrl(href) {
    const url = httpUrl(href);
    if (!url) return null;
    const host = bareHost(url);
    const known =
      host === "bilibili.com" ||
      host === "www.bilibili.com" ||
      host === "m.bilibili.com" ||
      host === "player.bilibili.com" ||
      host === "b23.tv" ||
      host === "www.b23.tv";
    if (!known) return null;
    const path = trimmedPath(url);
    if (!path || path.length > 300 || path.indexOf("..") !== -1) return null;
    const info = {
      p: embedInt(url.searchParams.get("p") || url.searchParams.get("page"), 4),
      t: clockSeconds(url.searchParams.get("t")),
    };
    if (host === "player.bilibili.com") {
      if (path !== "/player.html") return null;
      const bvid = url.searchParams.get("bvid") || "";
      if (/^BV[0-9A-Za-z]{10}$/.test(bvid)) info.bvid = bvid;
      else if (embedInt(url.searchParams.get("aid"), 16)) info.aid = embedInt(url.searchParams.get("aid"), 16);
      else if (embedInt(url.searchParams.get("episodeId"), 12)) {
        info.episodeId = embedInt(url.searchParams.get("episodeId"), 12);
      } else if (embedInt(url.searchParams.get("seasonId"), 12)) {
        info.seasonId = embedInt(url.searchParams.get("seasonId"), 12);
      } else return null;
      return bilibiliPack(info);
    }
    if (host === "b23.tv" || host === "www.b23.tv") {
      if (/^\/BV[0-9A-Za-z]{10}$/.test(path)) info.bvid = path.slice(1);
      else {
        const av = /^\/av([1-9]\d{0,15})$/i.exec(path);
        if (!av) return null;
        info.aid = av[1];
      }
      return bilibiliPack(info);
    }
    // /en/video/ is the same watch page. The language segment is two letters,
    // or a code such as zh-Hans. The id after it is unchanged.
    const watchPath = path.replace(/^\/[a-z]{2}(?:-[a-z]{2,8})?(?=\/)/i, "");
    const video = /^\/video\/(.+)$/i.exec(watchPath);
    if (video) {
      const rest = video[1];
      if (/^BV[0-9A-Za-z]{10}$/.test(rest)) info.bvid = rest;
      else {
        const av = /^av([1-9]\d{0,15})$/i.exec(rest);
        if (!av) return null;
        info.aid = av[1];
      }
      return bilibiliPack(info);
    }
    const bangumi = /^\/bangumi\/play\/(ep|ss)([1-9]\d{0,11})$/i.exec(watchPath);
    if (!bangumi) return null;
    if (bangumi[1].toLowerCase() === "ep") info.episodeId = bangumi[2];
    else info.seasonId = bangumi[2];
    return bilibiliPack(info);
  }

  // The share snippet is a script. That script writes this iframe, which is
  // the player we can use. A channel, a live page, and a user page stay links.
  // The thumb API has no picture size and no cross-origin header, so the
  // frame stays 16:9 unless the address sets one.
  function niconicoIdOk(id) {
    return /^(?:sm|nm|so)[1-9]\d{0,11}$/.test(String(id || ""));
  }

  function niconicoPlayerSrcOk(url) {
    const path = trimmedPath(url);
    if (!niconicoIdOk(path.slice("/watch/".length))) return false;
    if (!onlyQueryKeys(url, { from: 1 })) return false;
    const from = url.searchParams.get("from");
    if (from != null && !embedInt(from, 6)) return false;
    return path === "/watch/" + path.slice("/watch/".length);
  }

  function niconicoFromUrl(href) {
    const url = httpUrl(href);
    if (!url) return null;
    const host = bareHost(url);
    const path = trimmedPath(url);
    if (!path || path.length > 300 || path.indexOf("..") !== -1) return null;
    let raw = "";
    if (host === "nico.ms" || host === "www.nico.ms") {
      if (path.indexOf("/", 1) !== -1) return null;
      raw = path.slice(1);
    } else if (
      host === "nicovideo.jp" ||
      host === "www.nicovideo.jp" ||
      host === "sp.nicovideo.jp" ||
      host === "embed.nicovideo.jp"
    ) {
      const watch = /^\/watch\/([^/]+)(?:\/script)?$/i.exec(path);
      if (!watch) return null;
      raw = watch[1];
    } else {
      return null;
    }
    const id = String(raw || "").toLowerCase();
    if (!niconicoIdOk(id)) return null;
    const from = clockSeconds(url.searchParams.get("from") || url.searchParams.get("t"));
    const src = "https://embed.nicovideo.jp/watch/" + id + (from ? "?from=" + from : "");
    const plain = "https://www.nicovideo.jp/watch/" + id + (from ? "?from=" + from : "");
    return { src: src, plain: plain, title: "Niconico" };
  }

  // vk.com/video_ext.php?oid=&id= is the widget. A public video plays without
  // hash. hash and access_key are the private key when the address has one.
  // /clip is a vertical clip. A normal /video page does not say its shape, and
  // the widget URL does not either, so that frame stays 16:9.
  function vkHostOk(host) {
    return (
      host === "vk.com" ||
      host === "www.vk.com" ||
      host === "m.vk.com" ||
      host === "vk.ru" ||
      host === "www.vk.ru" ||
      host === "m.vk.ru" ||
      host === "vkvideo.ru" ||
      host === "www.vkvideo.ru" ||
      host === "m.vkvideo.ru"
    );
  }

  function vkToken(token) {
    const m = /^(video|clip)(-?(?:[1-9]\d{0,14}))_([1-9]\d{0,14})$/i.exec(String(token || ""));
    if (!m) return null;
    return { clip: m[1].toLowerCase() === "clip", oid: m[2], id: m[3] };
  }

  function vkStart(value) {
    const t = twitchTime(value);
    if (!t || t === "0s") return "";
    return t;
  }

  function vkPlayerSrcOk(url) {
    if ((url.pathname || "/") !== "/video_ext.php") return false;
    if (!onlyQueryKeys(url, { oid: 1, id: 1, hash: 1, t: 1 })) return false;
    const oid = url.searchParams.get("oid") || "";
    const id = url.searchParams.get("id") || "";
    if (!/^-?(?:[1-9]\d{0,14})$/.test(oid) || !/^[1-9]\d{0,14}$/.test(id)) return false;
    const hash = url.searchParams.get("hash");
    if (hash != null && !/^[A-Za-z0-9]{8,64}$/.test(hash)) return false;
    const t = url.searchParams.get("t");
    if (t != null && (!t || t !== twitchTime(t) || t === "0s")) return false;
    return true;
  }

  function vkFromUrl(href) {
    const url = httpUrl(href);
    if (!url) return null;
    const host = bareHost(url);
    if (!vkHostOk(host)) return null;
    const path = trimmedPath(url);
    if (!path || path.length > 400 || path.indexOf("..") !== -1) return null;
    let token = null;
    if (path === "/video_ext.php") {
      const oid = url.searchParams.get("oid") || "";
      const id = url.searchParams.get("id") || "";
      if (!/^-?(?:[1-9]\d{0,14})$/.test(oid) || !/^[1-9]\d{0,14}$/.test(id)) return null;
      token = { clip: false, oid: oid, id: id };
    } else {
      const parts = path.split("/").filter(Boolean);
      if (parts.length >= 1 && parts.length <= 3) token = vkToken(parts[parts.length - 1]);
      if (!token) {
        const z = url.searchParams.get("z") || "";
        const zm = /^(video|clip)-?(?:[1-9]\d{0,14})_[1-9]\d{0,14}/i.exec(z);
        if (zm) token = vkToken(zm[0]);
      }
    }
    if (!token) return null;
    const hashRaw = url.searchParams.get("hash") || url.searchParams.get("access_key") || "";
    const hash = /^[A-Za-z0-9]{8,64}$/.test(hashRaw) ? hashRaw : "";
    const t = vkStart(url.searchParams.get("t") || "");
    let src = "https://vk.com/video_ext.php?oid=" + token.oid + "&id=" + token.id;
    if (hash) src += "&hash=" + hash;
    if (t) src += "&t=" + t;
    const site = host.indexOf("vkvideo.ru") !== -1 ? "https://vkvideo.ru" : host.indexOf("vk.ru") !== -1 ? "https://vk.ru" : "https://vk.com";
    let plain = site + "/" + (token.clip ? "clip" : "video") + token.oid + "_" + token.id;
    const extra = [];
    if (hash) extra.push("hash=" + hash);
    if (t) extra.push("t=" + t);
    if (extra.length) plain += "?" + extra.join("&");
    const out = { src: src, plain: plain, title: "VK Video" };
    if (token.clip) out.kind = "portrait";
    return out;
  }

  // play/embed/{32 hex}. Shorts use that same player. Rutube only documents
  // them inside the horizontal player, and the video API does not send a
  // cross-origin header, so only a /shorts/ address starts portrait.
  // p is the key for a video that is shared by link.
  function rutubePlayerSrcOk(url) {
    if (!/^\/play\/embed\/[0-9a-f]{32}$/.test(trimmedPath(url))) return false;
    if (!onlyQueryKeys(url, { p: 1, t: 1 })) return false;
    const key = url.searchParams.get("p");
    if (key != null && !/^[A-Za-z0-9_-]{8,64}$/.test(key)) return false;
    const t = url.searchParams.get("t");
    if (t != null && !embedInt(t, 6)) return false;
    return true;
  }

  function rutubeFromUrl(href) {
    const url = httpUrl(href);
    if (!url) return null;
    const host = bareHost(url);
    if (host !== "rutube.ru" && host !== "www.rutube.ru" && host !== "m.rutube.ru") return null;
    const path = trimmedPath(url);
    const match = /^\/(video(?:\/private)?|play\/embed|shorts)\/([0-9a-f]{32})$/i.exec(path);
    if (!match) return null;
    const id = match[2].toLowerCase();
    const short = match[1].toLowerCase() === "shorts";
    const keyRaw = url.searchParams.get("p") || "";
    const key = /^[A-Za-z0-9_-]{8,64}$/.test(keyRaw) ? keyRaw : "";
    const t = clockSeconds(url.searchParams.get("t"));
    let src = "https://rutube.ru/play/embed/" + id;
    const q = [];
    if (key) q.push("p=" + key);
    if (t) q.push("t=" + t);
    if (q.length) src += "?" + q.join("&");
    let plain = "https://rutube.ru/";
    if (short) plain += "shorts/" + id + "/";
    else if (match[1].toLowerCase() === "video/private" || key) plain += "video/private/" + id + "/";
    else plain += "video/" + id + "/";
    const extra = [];
    if (key) extra.push("p=" + key);
    if (t) extra.push("t=" + t);
    if (extra.length) plain += "?" + extra.join("&");
    const out = { src: src, plain: plain, title: "Rutube" };
    if (short) out.kind = "portrait";
    return out;
  }

  // VOD player. vod.sooplive.co.kr redirects here. Catch is the vertical
  // short. A live channel on play.sooplive.com stays a link. Chat stays off
  // so the frame is the video. autoPlay stays off.
  function soopPlayerSrcOk(url) {
    if (!/^\/player\/\d{5,12}\/embed$/.test(trimmedPath(url))) return false;
    if (url.searchParams.get("autoPlay") !== "false" || url.searchParams.get("showChat") !== "false") return false;
    return onlyQueryKeys(url, { autoPlay: 1, showChat: 1 });
  }

  function soopFromUrl(href) {
    const url = httpUrl(href);
    if (!url) return null;
    const host = bareHost(url);
    const known =
      host === "vod.sooplive.com" ||
      host === "vod.sooplive.co.kr" ||
      host === "sooplive.com" ||
      host === "www.sooplive.com" ||
      host === "sooplive.co.kr" ||
      host === "www.sooplive.co.kr";
    if (!known) return null;
    const path = trimmedPath(url);
    const player = /^\/player\/(\d{5,12})(?:\/(embed|catch))?$/i.exec(path);
    const legacy = /^\/player\/station\/(\d{5,12})$/i.exec(path);
    if (!player && !legacy) return null;
    const id = player ? player[1] : legacy[1];
    const catchVideo = !!(player && player[2] && player[2].toLowerCase() === "catch");
    const src = "https://vod.sooplive.com/player/" + id + "/embed?autoPlay=false&showChat=false";
    const plain = "https://vod.sooplive.com/player/" + id + (catchVideo ? "/catch" : "");
    const out = { src: src, plain: plain, title: "SOOP" };
    if (catchVideo) out.kind = "portrait";
    return out;
  }

  // open.douyin.com/player/video?vid=&autoplay=0. The id is the number in
  // /video/{id} or modal_id. A v.douyin.com short code has no id and stays a
  // link. The picture-size API returns width and height and sends no
  // cross-origin header, so a plain URL cannot be sorted here. Under 730px
  // the player uses its phone box, 324 by 720, unless mode=pc is set. A
  // landscape hint asks for that wide player. The frame for the phone box
  // is the same 324 by 720, scaled down when the column is narrower. The
  // player wants the parent address as the referrer.
  function douyinIdOk(id) {
    return /^[1-9]\d{14,21}$/.test(String(id || ""));
  }

  function douyinPlayerSrcOk(url) {
    if ((url.pathname || "/") !== "/player/video") return false;
    if (url.searchParams.get("autoplay") !== "0" || !douyinIdOk(url.searchParams.get("vid"))) return false;
    const mode = url.searchParams.get("mode");
    if (mode && mode !== "pc") return false;
    const allowed = { vid: 1, autoplay: 1 };
    if (mode) allowed.mode = 1;
    return onlyQueryKeys(url, allowed);
  }

  function douyinFromUrl(href) {
    const url = httpUrl(href);
    if (!url) return null;
    const host = bareHost(url);
    const path = trimmedPath(url);
    if (!path || path.length > 400 || path.indexOf("..") !== -1) return null;
    let id = "";
    if (host === "open.douyin.com") {
      if (path !== "/player/video") return null;
      id = url.searchParams.get("vid") || "";
    } else if (
      host === "douyin.com" ||
      host === "www.douyin.com" ||
      host === "m.douyin.com" ||
      host === "iesdouyin.com" ||
      host === "www.iesdouyin.com" ||
      host === "v.douyin.com" ||
      host === "www.v.douyin.com"
    ) {
      const watch = /^\/(?:share\/)?video\/(\d{15,22})$/.exec(path);
      if (watch) id = watch[1];
      else id = url.searchParams.get("modal_id") || "";
    } else {
      return null;
    }
    if (!douyinIdOk(id)) return null;
    const hint = videoFrameHint(href);
    const landscape = !!(hint && hint.orient === "landscape");
    return {
      src: "https://open.douyin.com/player/video?vid=" + id + "&autoplay=0" + (landscape ? "&mode=pc" : ""),
      plain: "https://www.douyin.com/video/" + id,
      title: "Douyin",
      kind: landscape ? "douyin-wide" : "douyin",
      referrer: "unsafe-url",
    };
  }

  // Clip player: chzzk.naver.com/embed/clip/{id}. The watch address is
  // /clips/{id}. A replay (/video/) and a live channel have no player route
  // and refuse frames from outside Naver, so they stay links. The published
  // snippet is 16:9. The clip id does not say portrait, so the frame stays
  // 16:9 unless the address sets orientation or both dimensions. currentTime
  // or t becomes start, in seconds. The embed posts ready and play, and it
  // only accepts a command from its own origin, so a parent cannot pause it.
  function chzzkIdOk(id) {
    return /^[A-Za-z0-9]{10}$/.test(String(id || ""));
  }

  function chzzkPlayerSrcOk(url) {
    if (!/^\/embed\/clip\/[A-Za-z0-9]{10}$/.test(trimmedPath(url))) return false;
    const start = url.searchParams.get("start");
    if (start != null && !embedInt(start, 6)) return false;
    const end = url.searchParams.get("end");
    if (end != null && !embedInt(end, 6)) return false;
    return onlyQueryKeys(url, { start: 1, end: 1 });
  }

  function chzzkFromUrl(href) {
    const url = httpUrl(href);
    if (!url) return null;
    const host = bareHost(url);
    if (host !== "chzzk.naver.com" && host !== "www.chzzk.naver.com" && host !== "m.chzzk.naver.com") return null;
    const path = trimmedPath(url);
    const match = /^\/(?:embed\/clip(?:-donation)?|clips)\/([A-Za-z0-9]{10})$/.exec(path);
    if (!match || !chzzkIdOk(match[1])) return null;
    const id = match[1];
    const start =
      clockSeconds(url.searchParams.get("currentTime")) ||
      clockSeconds(url.searchParams.get("t")) ||
      clockSeconds(url.searchParams.get("start"));
    const end = embedInt(url.searchParams.get("end"), 6);
    let src = "https://chzzk.naver.com/embed/clip/" + id;
    const q = [];
    if (start) q.push("start=" + start);
    if (end) q.push("end=" + end);
    if (q.length) src += "?" + q.join("&");
    let plain = "https://chzzk.naver.com/clips/" + id;
    const extra = [];
    if (start) extra.push("currentTime=" + start);
    if (end) extra.push("end=" + end);
    if (extra.length) plain += "?" + extra.join("&");
    return { src: src, plain: plain, title: "CHZZK" };
  }

  function hostedVideoFromUrl(href) {
    return (
      rumbleFromUrl(href) ||
      peerInstanceFromUrl(href) ||
      dtubeFromUrl(href) ||
      odyseeFromUrl(href) ||
      skatehypeFromUrl(href) ||
      tiktokFromUrl(href) ||
      twitchFromUrl(href) ||
      bilibiliFromUrl(href) ||
      niconicoFromUrl(href) ||
      vkFromUrl(href) ||
      rutubeFromUrl(href) ||
      soopFromUrl(href) ||
      douyinFromUrl(href) ||
      chzzkFromUrl(href) ||
      instagramFromUrl(href)
    );
  }

  // X's widget, Imgur's controller, and the Bluesky post frame stay on this
  // host, including when the app is opened from the local server. The host is
  // a different origin, so those pages cannot read the app's storage. Each
  // frame posts its height. Bump the cache key in the frame address when that
  // page changes.
  const HOSTED_EMBED_ORIGIN = "https://embeds.cyberspace77.com";
  const HOSTED_EMBED_SANDBOX =
    "allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-fullscreen";
  const HOSTED_EMBED_SIZE = {
    "cs77-x-size": {
      selector: "iframe.tweet-frame",
      attr: "data-tweet-id",
      idRe: /^\d{1,22}$/,
      min: 16,
      max: 2400,
    },
    "cs77-imgur-size": {
      selector: "iframe.imgur-frame",
      attr: "data-imgur-id",
      idRe: /^(?:a\/)?[A-Za-z0-9]{5,7}$/,
      min: 40,
      max: 5000,
    },
    "cs77-bsky-size": {
      selector: "iframe.bsky-frame",
      attr: "data-bsky-id",
      idRe: BSKY_EMBED_ID_RE,
      min: 40,
      max: 4000,
    },
  };

  function hostedEmbedHtml(box, frame, attr, key, src, title, allow) {
    return (
      '<div class="' +
      box +
      '"><iframe class="' +
      frame +
      '" ' +
      attr +
      '="' +
      escapeHtml(key) +
      '" src="' +
      escapeHtml(src) +
      '" title="' +
      escapeHtml(title) +
      '" scrolling="no" sandbox="' +
      HOSTED_EMBED_SANDBOX +
      '" allow="' +
      allow +
      '"></iframe></div>'
    );
  }

  // Light Appearance uses the light X and Bluesky cards. Every other theme stays dark.
  function embedColorMode() {
    const root = typeof document !== "undefined" && document.documentElement;
    return root && root.getAttribute("data-theme") === "light" ? "light" : "dark";
  }

  function tweetEmbedHtml(id) {
    if (!/^\d{1,22}$/.test(id)) return "";
    return hostedEmbedHtml(
      "tweet-embed",
      "tweet-frame",
      "data-tweet-id",
      id,
      HOSTED_EMBED_ORIGIN + "/tweet.html?v=7&id=" + id + "&theme=" + embedColorMode(),
      "Post on X",
      "fullscreen; picture-in-picture"
    );
  }

  // bsky.html resolves a handle, then loads embed.bsky.app/static/embed.js.
  // That script builds the embed.bsky.app frame in the theme we pass.
  function bskyEmbedHtml(post) {
    if (!post || !BSKY_EMBED_ID_RE.test(post.key)) return "";
    return hostedEmbedHtml(
      "bsky-embed",
      "bsky-frame",
      "data-bsky-id",
      post.key,
      HOSTED_EMBED_ORIGIN +
        "/bsky.html?v=5&actor=" +
        encodeURIComponent(post.actor) +
        "&rkey=" +
        encodeURIComponent(post.rkey) +
        "&theme=" +
        embedColorMode(),
      "Post on Bluesky",
      "fullscreen; picture-in-picture"
    );
  }

  // A theme change does not re-render the post. Swap the query so the frame reloads in the new card.
  function syncHostedEmbedTheme(mode) {
    if (typeof document === "undefined" || !document.querySelectorAll) return;
    const frames = document.querySelectorAll("iframe.tweet-frame, iframe.bsky-frame");
    for (let i = 0; i < frames.length; i++) {
      const frame = frames[i];
      const src = frame.getAttribute("src") || "";
      if (!src) continue;
      const next = /[?&]theme=(?:light|dark)(?:&|$)/.test(src)
        ? src.replace(/([?&])theme=(?:light|dark)(?=&|$)/, "$1theme=" + mode)
        : src + (src.indexOf("?") === -1 ? "?" : "&") + "theme=" + mode;
      if (next !== src) frame.setAttribute("src", next);
    }
  }

  function watchHostedEmbedTheme() {
    if (typeof MutationObserver !== "function" || !document.documentElement) return;
    let mode = embedColorMode();
    const obs = new MutationObserver(function () {
      const next = embedColorMode();
      if (next === mode) return;
      mode = next;
      syncHostedEmbedTheme(mode);
    });
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  }

  function onHostedEmbedSize(event) {
    if (event.origin !== HOSTED_EMBED_ORIGIN) return;
    const data = event.data;
    if (!data || typeof data !== "object") return;
    const spec = HOSTED_EMBED_SIZE[data.type];
    if (!spec || typeof data.id !== "string" || !spec.idRe.test(data.id)) return;
    const height = Math.ceil(Number(data.height));
    if (!Number.isFinite(height) || height < spec.min || height > spec.max) return;
    if (typeof document === "undefined" || !document.querySelectorAll) return;
    const frames = document.querySelectorAll(spec.selector + "[" + spec.attr + '="' + data.id + '"]');
    for (let i = 0; i < frames.length; i++) {
      const frame = frames[i];
      if (frame.contentWindow !== event.source) continue;
      const next = height + "px";
      if (frame.style.height !== next) frame.style.height = next;
      return;
    }
  }

  let hostedEmbedListening = false;

  function ensureHostedEmbedSize() {
    if (hostedEmbedListening || typeof window === "undefined") return;
    hostedEmbedListening = true;
    window.addEventListener("message", onHostedEmbedSize);
  }

  const IMAGE_EXT_RE = /\.(?:png|jpe?g|gif|webp|svg|bmp|avif)(?:[?#/]|$)/i;
  const IMAGE_HOST_RE =
    /^(?:(?:i|images)\.ecency\.com|(?:i|img|images|cdn|files|media)\.inleo\.io)$/i;

  function isImageUrl(url) {
    const raw = String(url || "").trim();
    if (!/^https?:\/\//i.test(raw)) return false;
    try {
      const u = new URL(raw);
      const host = u.hostname.replace(/^www\./i, "");
      if (IMAGE_HOST_RE.test(host)) return true;
      const path = decodeURIComponent(u.pathname || "");
      if (IMAGE_EXT_RE.test(path) || IMAGE_EXT_RE.test(path + "/")) return true;
    } catch {
      /* ignore invalid URL */
    }
    return IMAGE_EXT_RE.test(raw);
  }

  function unescapeMd(s) {
    return String(s || "").replace(/\\(.)/g, "$1");
  }

  function skipMdWs(s, i) {
    while (i < s.length && (s[i] === " " || s[i] === "\t" || s[i] === "\n" || s[i] === "\r")) i++;
    return i;
  }

  function parseMdDestination(s, i) {
    i = skipMdWs(s, i);
    if (i >= s.length) return null;
    if (s[i] === "<") {
      let j = i + 1;
      while (j < s.length && s[j] !== ">" && s[j] !== "\n") {
        if (s[j] === "\\" && j + 1 < s.length) j += 2;
        else j++;
      }
      if (s[j] !== ">") return null;
      const url = unescapeMd(s.slice(i + 1, j)).trim();
      return url ? { url, next: j + 1 } : null;
    }
    let j = i;
    let depth = 0;
    while (j < s.length) {
      const c = s[j];
      if (c === "\\" && j + 1 < s.length) {
        j += 2;
        continue;
      }
      if (c === " " || c === "\t" || c === "\n" || c === "\r") break;
      if (c === "(") {
        depth++;
        j++;
        continue;
      }
      if (c === ")") {
        if (depth === 0) break;
        depth--;
        j++;
        continue;
      }
      j++;
    }
    if (j === i) return null;
    const url = unescapeMd(s.slice(i, j)).trim();
    return url ? { url, next: j } : null;
  }

  function parseMdTitle(s, i) {
    const start = skipMdWs(s, i);
    if (start >= s.length) return { title: "", next: i };
    const q = s[start];
    if (q !== '"' && q !== "'" && q !== "(") return { title: "", next: i };
    const close = q === "(" ? ")" : q;
    let j = start + 1;
    while (j < s.length) {
      if (s[j] === "\\" && j + 1 < s.length) {
        j += 2;
        continue;
      }
      if (s[j] === close) {
        return { title: unescapeMd(s.slice(start + 1, j)), next: j + 1 };
      }
      if (s[j] === "\n") return { title: "", next: i };
      j++;
    }
    return { title: "", next: i };
  }

  function parseMarkdownImageAt(s, i) {
    if (s.charAt(i) !== "!" || s.charAt(i + 1) !== "[") return null;
    let j = i + 2;
    let alt = "";
    let depth = 0;
    while (j < s.length) {
      if (s[j] === "\\" && j + 1 < s.length) {
        alt += s[j + 1];
        j += 2;
        continue;
      }
      if (s[j] === "\n") return null;
      if (s[j] === "[") {
        depth++;
        alt += "[";
        j++;
        continue;
      }
      if (s[j] === "]") {
        if (depth === 0) break;
        depth--;
        alt += "]";
        j++;
        continue;
      }
      alt += s[j];
      j++;
    }
    if (s.charAt(j) !== "]") return null;
    j++;
    if (s.charAt(j) !== "(") return null;
    j++;
    const dest = parseMdDestination(s, j);
    if (!dest) return null;
    j = dest.next;
    const title = parseMdTitle(s, j);
    j = title.next;
    j = skipMdWs(s, j);
    if (s.charAt(j) !== ")") return null;
    return { alt, url: dest.url, title: title.title, start: i, end: j + 1 };
  }

  function parseLinkedMarkdownImageAt(s, i) {
    if (s.charAt(i) !== "[") return null;
    const img = parseMarkdownImageAt(s, i + 1);
    if (!img) return null;
    if (s.charAt(img.end) !== "]") return null;
    let j = img.end + 1;
    if (s.charAt(j) !== "(") return null;
    j++;
    const dest = parseMdDestination(s, j);
    if (!dest) return null;
    j = dest.next;
    const title = parseMdTitle(s, j);
    j = title.next;
    j = skipMdWs(s, j);
    if (s.charAt(j) !== ")") return null;
    return {
      alt: img.alt,
      url: img.url,
      title: img.title,
      href: dest.url,
      start: i,
      end: j + 1,
    };
  }

  function firstMarkdownImageUrl(src) {
    const s = String(src || "");
    let i = 0;
    while (i < s.length) {
      const at = s.indexOf("![", i);
      if (at < 0) return "";
      const img = parseMarkdownImageAt(s, at);
      if (img) return img.url;
      i = at + 2;
    }
    return "";
  }

  function imageHtml(url, alt, title) {
    if (!isSafePostUrl(url, "src")) return "";
    let html =
      '<img src="' +
      escapeHtml(url) +
      '" alt="' +
      escapeHtml(alt || "") +
      '"';
    if (title) html += ' title="' + escapeHtml(title) + '"';
    html += ">";
    return html;
  }

  function parseMarkdownLinkAt(s, i) {
    if (s.charAt(i) !== "[") return null;
    if (i > 0 && s.charAt(i - 1) === "!") return null;
    if (s.charAt(i + 1) === "!" && s.charAt(i + 2) === "[") return null;
    let j = i + 1;
    let text = "";
    let depth = 0;
    while (j < s.length) {
      if (s[j] === "\\" && j + 1 < s.length) {
        text += s[j + 1];
        j += 2;
        continue;
      }
      if (s[j] === "\n") return null;
      if (s[j] === "[") {
        depth++;
        text += "[";
        j++;
        continue;
      }
      if (s[j] === "]") {
        if (depth === 0) break;
        depth--;
        text += "]";
        j++;
        continue;
      }
      text += s[j];
      j++;
    }
    if (s.charAt(j) !== "]") return null;
    j++;
    if (s.charAt(j) !== "(") return null;
    j++;
    const dest = parseMdDestination(s, j);
    if (!dest) return null;
    j = dest.next;
    const title = parseMdTitle(s, j);
    j = title.next;
    j = skipMdWs(s, j);
    if (s.charAt(j) !== ")") return null;
    return { text, url: dest.url, title: title.title, start: i, end: j + 1 };
  }

  function linkHtml(href, text, title) {
    const label = escapeHtml(text);
    if (!isSafePostUrl(href, "href")) return label;
    let html = '<a href="' + escapeHtml(href) + '"';
    if (title) html += ' title="' + escapeHtml(title) + '"';
    html += ">" + label + "</a>";
    return html;
  }

  function embedWorldmappin(html) {
    const re = new RegExp("(?:<p>\\s*)?" + WORLDMAPPIN_INNER + "(?:\\s*</p>)?", "gi");
    return String(html || "").replace(re, function (_full, lat, lng, desc) {
      const embed = worldmappinEmbedHtml(lat, lng, unescapeHtml(desc));
      return embed || _full;
    });
  }

  // Open tags whose interior is copied through. Same set the old text walks
  // skipped, so a URL or mention inside a link or a code span stays literal.
  const SKIP_OPEN_RE = /<(a|code|pre|script|style|textarea|kbd|samp)\b/iy;
  const SKIP_CLOSE_RE = /<\/(a|code|pre|script|style|textarea|kbd|samp)\s*>/ig;
  const PLAIN_URL_RE = /https?:\/\/[^\s<]+/iy;
  const MENTION_NAME_RE = /[a-z][a-z0-9.\-]*[a-z0-9]/iy;
  const TAG_NAME_RE = /[a-z0-9][a-z0-9-]{0,22}[a-z0-9]/iy;

  function matchSkipOpen(s, i) {
    SKIP_OPEN_RE.lastIndex = i;
    const m = SKIP_OPEN_RE.exec(s);
    if (!m || m.index !== i) return null;
    return { name: m[1], length: m[0].length };
  }

  function findSkipClose(s, from, name) {
    const want = name.toLowerCase();
    SKIP_CLOSE_RE.lastIndex = from;
    let m;
    while ((m = SKIP_CLOSE_RE.exec(s))) {
      if (m[1].toLowerCase() === want) return m.index + m[0].length;
    }
    return -1;
  }

  // End index after this tag, or after the matching close for a skipped tag.
  // An unclosed tag consumes the rest of the string, matching the old walker.
  function takeTag(s, i) {
    const open = matchSkipOpen(s, i);
    if (open) {
      const close = findSkipClose(s, i + open.length, open.name);
      return close < 0 ? s.length : close;
    }
    const gt = s.indexOf(">", i + 1);
    return gt < 0 ? s.length : gt + 1;
  }

  function plainUrlAt(s, i) {
    PLAIN_URL_RE.lastIndex = i;
    const m = PLAIN_URL_RE.exec(s);
    if (!m || m.index !== i) return "";
    return m[0];
  }

  function mentionNameAt(s, i) {
    MENTION_NAME_RE.lastIndex = i;
    const m = MENTION_NAME_RE.exec(s);
    if (!m || m.index !== i) return "";
    if (m[0].length < 3 || m[0].length > 16) return "";
    return m[0];
  }

  function hashTagAt(s, i) {
    TAG_NAME_RE.lastIndex = i;
    const m = TAG_NAME_RE.exec(s);
    if (!m || m.index !== i) return "";
    if (tagContinues(s.charAt(i + m[0].length))) return "";
    return m[0];
  }

  // Embed already replaced media URLs. Link any URL still sitting in text,
  // then mentions and tags. Inserted tags are copied, not scanned again.
  function linkifyAndMentions(s, prevChar) {
    let out = "";
    let i = 0;
    while (i < s.length) {
      const ch = s.charAt(i);
      if (ch === "<") {
        const end = takeTag(s, i);
        out += s.slice(i, end);
        i = end;
        continue;
      }
      const url = ch === "h" || ch === "H" ? plainUrlAt(s, i) : "";
      if (url) {
        const parts = splitPlainUrl(url);
        if (parts.url) {
          const href = unescapeHtml(parts.url);
          const linked = linkHtml(href, href);
          if (linked && linked !== escapeHtml(href)) {
            out += linked + parts.trail;
            i += url.length;
            continue;
          }
        }
      }
      const prev = i > 0 ? s.charAt(i - 1) : prevChar;
      if ((ch === "@" || ch === "＠") && isMentionBoundary(prev)) {
        const name = mentionNameAt(s, i + 1);
        if (name) {
          const perm = postPermlinkAt(s, i + 1 + name.length);
          if (perm) {
            out += postRefHtml(ch, name, perm);
            i += 1 + name.length + 1 + perm.length;
            continue;
          }
          out += mentionHtml(ch, name);
          i += 1 + name.length;
          continue;
        }
      }
      if ((ch === "#" || ch === "＃") && isTagBoundary(prev)) {
        const tag = hashTagAt(s, i + 1);
        if (tag) {
          out += tagHtml(ch, tag);
          i += 1 + tag.length;
          continue;
        }
      }
      const start = i;
      i++;
      while (i < s.length) {
        const c = s.charCodeAt(i);
        if (
          c === 60 || c === 64 || c === 35 || c === 72 || c === 104 ||
          c === 0xff20 || c === 0xff03
        ) break;
        i++;
      }
      out += s.slice(start, i);
    }
    return out;
  }

  // One walk: media URLs become players or images, other URLs become links,
  // and @mentions and #tags become local links. Inside a link or raw block
  // none of that runs.
  function walkPostText(html) {
    const s = String(html || "");
    let out = "";
    let i = 0;
    while (i < s.length) {
      if (s.charAt(i) === "<") {
        const end = takeTag(s, i);
        out += s.slice(i, end);
        i = end;
        continue;
      }
      const next = s.indexOf("<", i);
      const end = next < 0 ? s.length : next;
      const prev = i > 0 ? s.charAt(i - 1) : "";
      out += linkifyAndMentions(embedPlainText(s.slice(i, end)), prev);
      i = end;
    }
    return out;
  }

  // Trailing sentence punctuation stays outside the URL. A closing paren is
  // kept when the URL itself opened it.
  function splitPlainUrl(raw) {
    let url = String(raw || "");
    let trail = "";
    while (url.length) {
      const ch = url.charAt(url.length - 1);
      if (/[.,;:!?]/.test(ch)) {
        trail = ch + trail;
        url = url.slice(0, -1);
        continue;
      }
      if (ch === ")") {
        let open = 0;
        let close = 0;
        for (let k = 0; k < url.length; k++) {
          if (url.charAt(k) === "(") open++;
          else if (url.charAt(k) === ")") close++;
        }
        if (close > open) {
          trail = ch + trail;
          url = url.slice(0, -1);
          continue;
        }
      }
      break;
    }
    return { url: url, trail: trail };
  }

  // Imgur post ids are 5 or 7 characters. A gallery, tag, or topic URL is an
  // album: the official embed id is "a/" plus that hash. A root post, an old
  // /r/ link, and an i.imgur.com .gifv page are a single embed. A direct
  // picture or video file is left for the image and file-video paths.
  const IMGUR_ID_RE = /^[A-Za-z0-9]{5,7}$/;
  const IMGUR_RESERVED = {
    gallery: 1, topic: 1, topics: 1, t: 1, r: 1, a: 1,
    user: 1, users: 1, account: 1, upload: 1, search: 1, explore: 1,
    random: 1, signin: 1, login: 1, logout: 1, register: 1,
    about: 1, apps: 1, jobs: 1, privacy: 1, rules: 1, tos: 1,
    store: 1, pro: 1, emerald: 1, memes: 1, advertise: 1,
    new: 1, hot: 1, settings: 1, inbox: 1, posts: 1, images: 1, albums: 1,
  };

  function imgurIdFromSlug(slug) {
    let s = String(slug || "");
    try {
      s = decodeURIComponent(s);
    } catch (err) {
      return "";
    }
    if (IMGUR_ID_RE.test(s)) return s;
    const cut = s.lastIndexOf("-");
    if (cut < 0) return "";
    const last = s.slice(cut + 1);
    return IMGUR_ID_RE.test(last) ? last : "";
  }

  function imgurSingle(id) {
    return { id: id, album: false, page: "https://imgur.com/" + id };
  }

  function imgurAlbum(id) {
    return { id: id, album: true, page: "https://imgur.com/a/" + id };
  }

  function imgurPostFromUrl(href) {
    const url = httpUrl(href);
    if (!url) return null;
    const host = bareHost(url).replace(/^www\./, "");
    let path = trimmedPath(url);
    if (!path || path === "/") return null;
    const parts = path.split("/").slice(1);
    if (host === "i.imgur.com") {
      if (parts.length !== 1) return null;
      const file = parts[0];
      if (/^[A-Za-z0-9]{5,8}[sbtmlh]?\.(?:png|jpe?g|gif|webp|svg|bmp|avif)$/i.test(file)) return null;
      if (/^[A-Za-z0-9]{5,8}[sbtmlh]?\.(?:mp4|webm)$/i.test(file)) return null;
      const gifv = /^([A-Za-z0-9]{5,7})\.gifv$/i.exec(file);
      if (gifv) return imgurSingle(gifv[1]);
      if (IMGUR_ID_RE.test(file)) return imgurSingle(file);
      return null;
    }
    if (host !== "imgur.com" && host !== "m.imgur.com") return null;
    if (parts.length && parts[parts.length - 1].toLowerCase() === "embed") parts.pop();
    if (!parts.length) return null;
    const head = parts[0].toLowerCase();
    if (head === "a") {
      if (parts.length !== 2) return null;
      const id = imgurIdFromSlug(parts[1]);
      return id ? imgurAlbum(id) : null;
    }
    if (head === "gallery" || head === "t" || head === "topic" || head === "r") {
      if (parts.length < 2) return null;
      const id = imgurIdFromSlug(parts[parts.length - 1]);
      if (!id) return null;
      if (head === "r") return imgurSingle(id);
      return imgurAlbum(id);
    }
    if (parts.length !== 1) return null;
    if (IMGUR_RESERVED[parts[0].toLowerCase()]) return null;
    const id = imgurIdFromSlug(parts[0]);
    return id ? imgurSingle(id) : null;
  }

  function imgurEmbedFrameSrc(info) {
    let src = HOSTED_EMBED_ORIGIN + "/imgur.html?v=3&id=" + encodeURIComponent(info.id);
    if (info.album) src += "&album=1";
    return src;
  }

  // The blockquote and embed-controller.js stay inside imgur.html. This page
  // only has the sandboxed frame.
  function imgurEmbedHtml(info) {
    if (!info || !IMGUR_ID_RE.test(info.id)) return "";
    const key = info.album ? "a/" + info.id : info.id;
    return hostedEmbedHtml(
      "imgur-embed",
      "imgur-frame",
      "data-imgur-id",
      key,
      imgurEmbedFrameSrc(info),
      "Imgur",
      "autoplay; fullscreen; picture-in-picture"
    );
  }

  // The same player the post body builds. Empty when the address is not a video.
  // YouTube Shorts, TikTok, and Skate Hype are portrait. A 3Speak short starts
  // portrait. Any other 3Speak frame stays landscape until its thumbnail is
  // taller than it is wide. The player then posts 3speak-player-ready, and that
  // picture replaces the thumbnail. peertube.tv and blurt.media start as the
  // responsive 16:9 frame and follow the video's aspect ratio once the API
  // answers. A VK clip, a Rutube short, a SOOP Catch, and a Douyin video start
  // portrait. Bilibili, Niconico, a normal VK video, a Rutube video, a SOOP
  // VOD, and a CHZZK clip stay landscape. A wider Skate Hype preview
  // image drops the portrait frame. An Instagram Reel stays a link. An Imgur
  // post is a sandboxed frame on embeds.cyberspace77.com. A direct
  // i.imgur.com picture or video is not a post. ?orientation= or ?w= and ?h=
  // replace that guess and stay locked.
  function playerHtmlFromUrl(href) {
    const url = unescapeHtml(String(href || "")).trim();
    if (!url) return "";
    let html = "";
    const yt = youtubeIdFromUrl(url);
    if (yt) html = youtubeEmbedHtml(yt, youtubeIsShort(url) ? "portrait" : "");
    else {
      const speak = threeSpeakFromUrl(url);
      if (speak) html = threeSpeakEmbedHtml(speak.id, speak.route);
      else {
        const vimeo = vimeoFromUrl(url);
        if (vimeo) html = vimeoEmbedHtml(vimeo.id, vimeo.hash);
        else {
          const hosted = hostedVideoFromUrl(url);
          if (hosted && hosted.src) {
            html = iframeEmbedHtml(hosted.src, hosted.title, hosted.kind, hosted.sandbox, hosted.referrer);
          } else {
            const imgur = imgurPostFromUrl(url);
            if (imgur) html = imgurEmbedHtml(imgur);
          }
        }
      }
    }
    if (!html) return "";
    return stampEmbedFrame(html, url);
  }

  function positiveMediaDim(value) {
    const match = /^(\d{1,5})(?:\.\d+)?(?:px)?$/.exec(String(value || "").trim());
    if (!match) return 0;
    const n = Math.round(Number(match[1]));
    return n > 0 && n < 20000 ? n : 0;
  }

  // Width and height baked into a file address, such as 1080x1920 or ?w=&h=.
  function mediaDimsFromUrl(url) {
    const s = String(url || "");
    if (!s) return { w: 0, h: 0 };
    let match = /\/(\d{2,5})x(\d{2,5})(?:\/|[.?#]|$)/.exec(s);
    if (!match) match = /[_-](\d{2,5})x(\d{2,5})(?:\.|[?#]|$)/.exec(s);
    if (match) {
      const w = positiveMediaDim(match[1]);
      const h = positiveMediaDim(match[2]);
      if (w && h) return { w: w, h: h };
    }
    try {
      const parsed = new URL(s);
      const w = positiveMediaDim(parsed.searchParams.get("w") || parsed.searchParams.get("width"));
      const h = positiveMediaDim(parsed.searchParams.get("h") || parsed.searchParams.get("height"));
      if (w || h) return { w: w, h: h };
    } catch (err) {
      // A bare path has no query size.
    }
    return { w: 0, h: 0 };
  }

  // Author display hint on any video address. ?orientation=portrait,
  // landscape, or square wins. Otherwise both ?w= and ?h= (width and height
  // count too) lock the frame. A size only in the path is a file-video guess.
  function videoFrameHint(url) {
    const raw = unescapeHtml(String(url || "")).trim();
    if (!raw) return null;
    let parsed;
    try {
      parsed = new URL(raw);
    } catch (err) {
      return null;
    }
    const orient = String(parsed.searchParams.get("orientation") || "").trim().toLowerCase();
    if (orient === "portrait" || orient === "landscape" || orient === "square") {
      return { orient: orient, lock: true };
    }
    const w = positiveMediaDim(parsed.searchParams.get("w") || parsed.searchParams.get("width"));
    const h = positiveMediaDim(parsed.searchParams.get("h") || parsed.searchParams.get("height"));
    if (w && h) return { orient: h > w ? "portrait" : "landscape", lock: true };
    return null;
  }

  function embedBoxAttrs(orient, lock) {
    let cls = "embed";
    if (orient === "portrait") cls += " embed-portrait";
    else if (orient === "square") cls += " embed-square";
    else if (orient === "twitch") cls += " embed-twitch";
    let attrs = 'class="' + cls + '"';
    if (lock && (orient === "portrait" || orient === "landscape" || orient === "square")) {
      attrs += ' data-frame="' + orient + '"';
    }
    return attrs;
  }

  // The host guess is already in the markup. A hint replaces that frame and
  // leaves the player address alone.
  function stampEmbedFrame(html, url) {
    const hint = videoFrameHint(url);
    if (!hint) return html;
    let next = String(html || "").replace(/<div class="embed[^"]*"/, "<div " + embedBoxAttrs(hint.orient, true));
    if (!/open\.douyin\.com\/player\/video/.test(next)) return next;
    if (hint.orient === "landscape") {
      next = next.replace('class="embed"', 'class="embed embed-douyin-wide"');
    } else if (hint.orient === "portrait") {
      next = next.replace('class="embed embed-portrait"', 'class="embed embed-portrait embed-douyin"');
    }
    return next;
  }

  // A pasted player is rewritten to a canonical watch URL. That rewrite drops
  // the author's query, so the hint is copied back onto the address the embed
  // step reads. The player src itself stays the canonical one.
  function frameHintQuery(url) {
    const hint = videoFrameHint(url);
    if (!hint) return "";
    let parsed;
    try {
      parsed = new URL(unescapeHtml(String(url || "")).trim());
    } catch (err) {
      return "";
    }
    const orient = String(parsed.searchParams.get("orientation") || "").trim().toLowerCase();
    if (orient === hint.orient) return "orientation=" + orient;
    const w = positiveMediaDim(parsed.searchParams.get("w") || parsed.searchParams.get("width"));
    const h = positiveMediaDim(parsed.searchParams.get("h") || parsed.searchParams.get("height"));
    if (w && h) return "w=" + w + "&h=" + h;
    return "";
  }

  function keepFrameHint(plain, source) {
    if (!plain) return "";
    if (videoFrameHint(plain)) return plain;
    const query = frameHintQuery(source);
    if (!query) return plain;
    const hashAt = plain.indexOf("#");
    const hash = hashAt >= 0 ? plain.slice(hashAt) : "";
    const base = hashAt >= 0 ? plain.slice(0, hashAt) : plain;
    return base + (base.indexOf("?") === -1 ? "?" : "&") + query + hash;
  }

  function frameLocked(box) {
    if (!box || !box.getAttribute) return false;
    const locked = box.getAttribute("data-frame");
    return locked === "portrait" || locked === "landscape" || locked === "square";
  }

  function fileVideoSrcIsPortrait(src) {
    const hint = videoFrameHint(src);
    if (hint) return hint.orient === "portrait";
    const dims = mediaDimsFromUrl(src);
    return dims.w > 0 && dims.h > dims.w;
  }

  function videoOpenSrc(tag) {
    const open = /^<video\b[^>]*>/i.exec(String(tag || ""));
    const openRaw = open ? open[0] : "";
    let src = htmlAttr(openRaw, "src");
    if (!src) {
      const source = /<source\b[^>]*>/i.exec(String(tag || ""));
      if (source) src = htmlAttr(source[0], "src");
    }
    return src;
  }

  function fileVideoBoxOpen(src, portrait) {
    const hint = videoFrameHint(src);
    const orient = hint ? hint.orient : portrait ? "portrait" : "";
    return "<div " + embedBoxAttrs(orient, !!(hint && hint.lock)) + ">";
  }

  // A direct file address. Query and #t= stay. A page that merely mentions
  // .mp4 or .webm in the query is not one.
  function directFileVideoUrl(href) {
    const raw = unescapeHtml(String(href || "")).trim();
    if (!raw || !isSafePostUrl(raw, "src")) return "";
    let url;
    try {
      url = new URL(raw);
    } catch (err) {
      return "";
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    let path = url.pathname || "";
    try {
      path = decodeURIComponent(path);
    } catch (err) {
      return "";
    }
    if (path.length > 1 && path.charAt(path.length - 1) === "/") path = path.slice(0, -1);
    if (!/\.(?:mp4|webm)$/i.test(path)) return "";
    return raw;
  }

  function fileVideoTag(src, poster) {
    if (!isSafePostUrl(src, "src")) return "";
    let extra = "";
    if (poster && isSafePostUrl(poster, "poster")) {
      extra = ' poster="' + escapeHtml(poster) + '"';
    }
    return (
      '<video controls playsinline preload="metadata" src="' +
      escapeHtml(src) +
      '"' +
      extra +
      "></video>"
    );
  }

  function fileVideoHtml(src, poster, portrait) {
    const tag = fileVideoTag(src, poster);
    if (!tag) return "";
    return fileVideoBoxOpen(src, portrait) + tag + "</div>";
  }

  // Known players first. A plain .mp4 or .webm is the same file player as a
  // self-hosted <video>. The card uses the wrapped frame. The post body
  // inserts the tag and frameAuthorVideos wraps it, so the two stay one path.
  // ?orientation= or ?w= and ?h= pick that frame and stay after the file loads.
  function urlEmbedHtml(href) {
    const player = playerHtmlFromUrl(href);
    if (player) return player;
    const file = directFileVideoUrl(href);
    if (!file) return "";
    return fileVideoHtml(file, "", fileVideoSrcIsPortrait(file));
  }

  function videoMarkupIsPortrait(tag) {
    const src = videoOpenSrc(tag);
    const hint = videoFrameHint(src);
    if (hint) return hint.orient === "portrait";
    const open = /^<video\b[^>]*>/i.exec(tag);
    const openRaw = open ? open[0] : "";
    const w = positiveMediaDim(htmlAttr(openRaw, "width"));
    const h = positiveMediaDim(htmlAttr(openRaw, "height"));
    if (w > 0 && h > 0) return h > w;
    return fileVideoSrcIsPortrait(src);
  }

  // A <video> plays in the card. A player address in src uses that player.
  function videoElementHtml(openRaw, inner) {
    let src = htmlAttr(openRaw, "src");
    if (!isSafePostUrl(src, "src")) src = "";
    if (!src && inner) {
      let i = 0;
      while (i < inner.length) {
        const at = inner.indexOf("<", i);
        if (at < 0) break;
        const tag = parseHtmlTagAt(inner, at);
        if (!tag) {
          i = at + 1;
          continue;
        }
        if (!tag.closing && tag.name.toLowerCase() === "source") {
          const candidate = htmlAttr(tag.raw, "src");
          if (isSafePostUrl(candidate, "src")) {
            src = candidate;
            break;
          }
        }
        i = tag.end;
      }
    }
    if (!src) return "";
    const player = playerHtmlFromUrl(src);
    if (player) return player;
    const portrait = videoMarkupIsPortrait(openRaw + (inner || "") + "</video>");
    return fileVideoHtml(src, htmlAttr(openRaw, "poster"), portrait);
  }

  function embedPlainText(text) {
    return String(text || "").replace(/https?:\/\/[^\s<]+/gi, function (raw) {
      const parts = splitPlainUrl(raw);
      if (!parts.url) return raw;
      const url = unescapeHtml(parts.url);
      const player = playerHtmlFromUrl(url);
      if (player) return player + parts.trail;
      const file = directFileVideoUrl(url);
      if (file) {
        const tag = fileVideoTag(file);
        if (tag) return tag + parts.trail;
      }
      const tweet = tweetIdFromUrl(url);
      if (tweet) {
        const embed = tweetEmbedHtml(tweet);
        if (embed) return embed + parts.trail;
      }
      const bsky = bskyPostFromUrl(url);
      if (bsky) {
        const embed = bskyEmbedHtml(bsky);
        if (embed) return embed + parts.trail;
      }
      if (isImageUrl(url)) {
        const img = imageHtml(url, "");
        if (img) return img + parts.trail;
      }
      return raw;
    });
  }

  // A block player inside <p> is invalid. Split the paragraph so the player
  // is a sibling and the surrounding text stays in the post body.
  function liftBlockEmbeds(html) {
    return String(html || "").replace(/<p\b([^>]*)>([\s\S]*?)<\/p>/gi, function (full, attrs, inner) {
      if (!/<div class="(?:tweet-embed|imgur-embed|bsky-embed|embed)\b/.test(inner)) return full;
      const re = /<div class="(?:tweet-embed|imgur-embed|bsky-embed|embed)\b[^>]*>[\s\S]*?<\/div>/gi;
      const pieces = [];
      let last = 0;
      let found = false;
      let m;
      let firstText = true;
      while ((m = re.exec(inner))) {
        found = true;
        const before = inner.slice(last, m.index).replace(/^\s+|\s+$/g, "");
        if (before) {
          pieces.push(firstText ? "<p" + attrs + ">" + before + "</p>" : "<p>" + before + "</p>");
          firstText = false;
        }
        pieces.push(m[0]);
        last = m.index + m[0].length;
      }
      if (!found) return full;
      const after = inner.slice(last).replace(/^\s+|\s+$/g, "");
      if (after) {
        pieces.push(firstText ? "<p" + attrs + ">" + after + "</p>" : "<p>" + after + "</p>");
      }
      return pieces.join("");
    });
  }

  function isPreviewImageUrl(url) {
    return isImageUrl(unescapeHtml(String(url || "")).trim());
  }

  // An <img> with an http(s) src is a card image even without a file extension.
  function imgTagIsPreview(raw) {
    const src = htmlAttr(raw, "src");
    return /^https?:\/\//i.test(src);
  }

  // 3Speak, Skate Hype, and Blurt stay the card even when a poster image comes first.
  function previewHostLeads(href) {
    const peer = peerInstanceFromUrl(href);
    return !!(threeSpeakFromUrl(href) || skatehypeFromUrl(href) || (peer && peer.lead));
  }

  // A linked thumbnail is still a preview image. The link address is not a video.
  function fragmentHasPreviewImage(fragment) {
    const s = String(fragment || "");
    let i = 0;
    while (i < s.length) {
      if (s.charAt(i) === "!" && s.charAt(i + 1) === "[") {
        const img = parseMarkdownImageAt(s, i);
        if (img && img.url) return true;
        i += 2;
        continue;
      }
      if (s.charAt(i) === "<") {
        const tag = parseHtmlTagAt(s, i);
        if (tag) {
          if (!tag.closing && tag.name.toLowerCase() === "img" && imgTagIsPreview(tag.raw)) return true;
          i = tag.end;
          continue;
        }
      }
      const head = s.slice(i, i + 8).toLowerCase();
      if (head.startsWith("https://") || head.startsWith("http://")) {
        const m = /^https?:\/\/[^\s<]+/i.exec(s.slice(i));
        if (m) {
          const parts = splitPlainUrl(m[0]);
          if (isPreviewImageUrl(parts.url)) return true;
          i += m[0].length;
          continue;
        }
      }
      i++;
    }
    return false;
  }

  // The card embeds one video: the first plain URL, autolink, iframe, embed,
  // or video tag in reading order. Fences, inline code, comments, and markdown
  // links are skipped, including a linked thumbnail. That video takes the card
  // when it appears before a preview image, or when it is 3Speak, Skate Hype,
  // or Blurt. A later video is left in the post. An earlier image keeps the card.
  function firstPreviewVideoHtml(src) {
    const s = String(src || "").replace(/\r\n/g, "\n");
    let i = 0;
    let imageBefore = false;
    const fence = { inFence: false, fenceMark: "" };
    while (i < s.length) {
      const fenceEnd = skipFenceLine(s, i, fence);
      if (fenceEnd >= 0) {
        i = fenceEnd;
        continue;
      }
      if (fence.inFence) {
        i++;
        continue;
      }
      if (s.charAt(i) === "`") {
        const span = readCodeSpan(s, i);
        if (span) {
          i = span.end;
          continue;
        }
      }
      if (s.startsWith("<!--", i)) {
        const end = s.indexOf("-->", i + 4);
        i = end < 0 ? s.length : end + 3;
        continue;
      }
      if (s.charAt(i) === "[") {
        const linked = parseLinkedMarkdownImageAt(s, i);
        if (linked) {
          if (linked.url) imageBefore = true;
          i = linked.end;
          continue;
        }
        const link = parseMarkdownLinkAt(s, i);
        if (link) {
          if (!imageBefore && (fragmentHasPreviewImage(link.text) || isPreviewImageUrl(link.url))) {
            imageBefore = true;
          }
          i = link.end;
          continue;
        }
      }
      if (s.charAt(i) === "!" && s.charAt(i + 1) === "[") {
        const img = parseMarkdownImageAt(s, i);
        if (img) {
          if (img.url) imageBefore = true;
          i = img.end;
          continue;
        }
      }
      const head = s.slice(i, i + 8).toLowerCase();
      if (head.startsWith("https://") || head.startsWith("http://")) {
        const m = /^https?:\/\/[^\s<]+/i.exec(s.slice(i));
        if (m) {
          const parts = splitPlainUrl(m[0]);
          const player = urlEmbedHtml(parts.url);
          if (player) {
            if (imageBefore && !previewHostLeads(parts.url)) return "";
            return player;
          }
          if (isPreviewImageUrl(parts.url)) imageBefore = true;
          i += m[0].length;
          continue;
        }
      }
      if (s.charAt(i) === "<") {
        const tag = parseHtmlTagAt(s, i);
        if (tag && !tag.closing) {
          const name = tag.name.toLowerCase();
          if (/^https?$/.test(name) && /^<https?:\/\/[^>\s]+>$/i.test(tag.raw)) {
            const href = tag.raw.slice(1, -1);
            const player = urlEmbedHtml(href);
            if (player) {
              if (imageBefore && !previewHostLeads(href)) return "";
              return player;
            }
            if (isPreviewImageUrl(href)) imageBefore = true;
            i = tag.end;
            continue;
          }
          if (RAW_SKIP_TAGS.has(name)) {
            const close = tag.selfClosing ? null : findCloseTag(s, tag.end, tag.name);
            i = close ? close.end : tag.end;
            continue;
          }
          if (name === "img") {
            if (imgTagIsPreview(tag.raw)) imageBefore = true;
            i = tag.end;
            continue;
          }
          if (name === "video") {
            const close = findCloseTag(s, tag.end, "video");
            const inner = close ? s.slice(tag.end, close.start) : "";
            const player = videoElementHtml(tag.raw, inner);
            if (player) {
              let srcUrl = htmlAttr(tag.raw, "src");
              if (!previewHostLeads(srcUrl)) {
                const source = /<source\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/i.exec(inner);
                if (source) srcUrl = source[1];
              }
              if (imageBefore && !previewHostLeads(srcUrl)) return "";
              return player;
            }
            i = close ? close.end : tag.end;
            continue;
          }
          if (name === "iframe" || name === "object" || name === "embed") {
            const media = plainMediaUrl(tag.raw);
            const rawSrc = htmlAttr(tag.raw, "src") || htmlAttr(tag.raw, "data");
            const player = media ? urlEmbedHtml(media) : "";
            if (player) {
              if (imageBefore && !previewHostLeads(rawSrc) && !previewHostLeads(media)) return "";
              return player;
            }
            const close = tag.selfClosing ? null : findCloseTag(s, tag.end, tag.name);
            i = close ? close.end : tag.end;
            continue;
          }
          if (name === "a") {
            const close = findCloseTag(s, tag.end, "a");
            if (!imageBefore) {
              const inner = close ? s.slice(tag.end, close.start) : "";
              const href = htmlAttr(tag.raw, "href");
              if (fragmentHasPreviewImage(inner) || isPreviewImageUrl(href)) imageBefore = true;
            }
            i = close ? close.end : tag.end;
            continue;
          }
          i = tag.end;
          continue;
        }
      }
      i++;
    }
    return "";
  }

  function withSkatehypePoster(html, body) {
    const s = String(html || "");
    const id = /skatehype\.com\/ifplay\.php\?v=(\d{1,12})/.exec(s);
    if (!id) return s;
    const poster = skatehypePosterUrl(body, id[1]);
    if (!/^https?:\/\/(?:www\.)?skatehype\.com\/tempimg\/[^\s"'<>]+$/i.test(poster)) return s;
    return s.replace(
      '<div class="embed embed-portrait">',
      '<div class="embed embed-portrait" data-orient="' + escapeHtml(poster) + '">'
    );
  }

  function previewVideo(post) {
    const body = post && post.body;
    return withSkatehypePoster(firstPreviewVideoHtml(body), body);
  }

  // A taller file is portrait. A square or wider file stays landscape.
  function fileVideoIsPortrait(width, height) {
    const w = Number(width) || 0;
    const h = Number(height) || 0;
    return w > 0 && h > w;
  }

  function applyFileVideoFrame(video) {
    if (!video || String(video.nodeName || "").toLowerCase() !== "video") return;
    const box = typeof video.closest === "function" ? video.closest(".embed") : null;
    if (!box) return;
    // ?orientation= or ?w= and ?h= is the frame the author asked for.
    if (frameLocked(box)) {
      const locked = box.getAttribute("data-frame");
      box.classList.toggle("embed-portrait", locked === "portrait");
      box.classList.toggle("embed-square", locked === "square");
      box.classList.remove("embed-twitch");
      return;
    }
    const w = Number(video.videoWidth) || 0;
    const h = Number(video.videoHeight) || 0;
    // A file that has not reported a size yet keeps the hint from the address
    // or the width and height attributes. Zero here is not landscape.
    if (w < 1 || h < 1) return;
    box.classList.remove("embed-square");
    box.classList.toggle("embed-portrait", fileVideoIsPortrait(w, h));
  }

  function skatehypeFrameId(box) {
    const iframe = box.querySelector && box.querySelector("iframe");
    const src = (iframe && iframe.getAttribute("src")) || "";
    const match = /[?&]v=(\d{1,12})(?:&|$)/.exec(src);
    return match ? match[1] : "";
  }

  function skatehypePosterOk(url) {
    return /^https?:\/\/(?:www\.)?skatehype\.com\/tempimg\/[^\s"'<>]+$/i.test(String(url || ""));
  }

  // Wider than tall is the rare landscape clip. Anything else stays portrait.
  function skatehypePreviewIsLandscape(width, height) {
    const w = Number(width) || 0;
    const h = Number(height) || 0;
    return w > 0 && h > 0 && w > h;
  }

  function applySkatehypeOrient(box, width, height) {
    if (!box || box.getAttribute("data-orient-set") || frameLocked(box)) return;
    box.setAttribute("data-orient-set", "1");
    if (skatehypePreviewIsLandscape(width, height)) box.classList.remove("embed-portrait");
  }

  function skatehypePosterElement(box, id) {
    const root = box.closest(".post-body, .comment-body, .post-card, article") || box.parentNode;
    if (!root || !root.querySelectorAll) return null;
    const imgs = root.querySelectorAll("img");
    const needle = "-" + id + "-hive.";
    for (let i = 0; i < imgs.length; i++) {
      const src = imgs[i].getAttribute("src") || "";
      if (src.indexOf("skatehype.com/tempimg/") !== -1 && src.indexOf(needle) !== -1) return imgs[i];
    }
    return null;
  }

  function watchSkatehypeBox(box) {
    if (!box || frameLocked(box) || box.getAttribute("data-orient-watch") || box.getAttribute("data-orient-set")) return;
    const id = skatehypeFrameId(box);
    if (!id) return;
    box.setAttribute("data-orient-watch", "1");
    const posted = box.getAttribute("data-orient") || "";
    const img = skatehypePosterElement(box, id);
    let src = "";
    if (img && img.complete && img.naturalWidth) {
      applySkatehypeOrient(box, img.naturalWidth, img.naturalHeight);
      return;
    }
    if (img) src = img.currentSrc || img.getAttribute("src") || "";
    if (!src && skatehypePosterOk(posted)) src = posted;
    if (!skatehypePosterOk(src)) return;
    const probe = new Image();
    probe.onload = function () {
      applySkatehypeOrient(box, probe.naturalWidth, probe.naturalHeight);
    };
    probe.onerror = function () {
      box.setAttribute("data-orient-set", "1");
    };
    probe.src = src;
  }

  function watchSkatehypeFrames(root) {
    const scope = root && root.querySelectorAll ? root : document;
    const frames = scope.querySelectorAll("iframe");
    for (let i = 0; i < frames.length; i++) {
      const src = frames[i].getAttribute("src") || "";
      if (src.indexOf("skatehype.com/ifplay.php") === -1) continue;
      const box = frames[i].closest && frames[i].closest(".embed");
      if (box) watchSkatehypeBox(box);
    }
  }

  function threeSpeakFrameId(box) {
    const iframe = box.querySelector && box.querySelector("iframe");
    const src = (iframe && iframe.getAttribute("src")) || "";
    let url;
    try {
      url = new URL(src);
    } catch (err) {
      return "";
    }
    if (url.hostname !== "play.3speak.tv") return "";
    const id = url.searchParams.get("v") || "";
    if (!/^[\w./-]{1,160}$/.test(id) || id.indexOf("..") !== -1) return "";
    return id;
  }

  // The watch API publishes the thumbnail. A taller image is a portrait clip.
  // A short already starts portrait, and a wider thumbnail puts that one back
  // in the landscape frame. This runs before the iframe loads. The player's
  // own size replaces it, and a late poster must not move that frame back.
  function watchThreeSpeakBox(box) {
    if (!box || frameLocked(box) || box.getAttribute("data-speak-ready") || box.getAttribute("data-speak-watch")) return;
    const id = threeSpeakFrameId(box);
    if (!id || typeof fetch !== "function") return;
    const short = box.getAttribute("data-speak-kind") === "short";
    box.setAttribute("data-speak-watch", "1");
    fetch("https://play.3speak.tv/api/watch?v=" + id, { credentials: "omit" })
      .then(function (res) {
        return res && res.ok ? res.json() : null;
      })
      .then(function (data) {
        if (!box.isConnected || box.getAttribute("data-speak-ready")) return;
        const thumb = data && data.thumbnail;
        if (!isSafePostUrl(thumb, "src")) return;
        const probe = new Image();
        probe.onload = function () {
          if (!box.isConnected || frameLocked(box) || box.getAttribute("data-speak-ready")) return;
          const tall = probe.naturalHeight > probe.naturalWidth;
          const wide = probe.naturalWidth > probe.naturalHeight;
          if (short) {
            if (wide) box.classList.remove("embed-portrait");
          } else if (tall) {
            box.classList.add("embed-portrait");
          }
        };
        probe.src = thumb;
      })
      .catch(function () {});
  }

  function watchThreeSpeakFrames(root) {
    const scope = root && root.querySelectorAll ? root : document;
    const frames = scope.querySelectorAll("iframe");
    for (let i = 0; i < frames.length; i++) {
      const src = frames[i].getAttribute("src") || "";
      if (src.indexOf("play.3speak.tv/") === -1) continue;
      const box = frames[i].closest && frames[i].closest(".embed");
      if (box) watchThreeSpeakBox(box);
    }
  }

  // Width over height. The player sends aspectRatio. Width and height are the
  // fallback when that number is missing. A ratio above 20 is not a frame
  // we can lay out.
  function threeSpeakReadyRatio(data) {
    let ratio = Number(data && data.aspectRatio);
    if (!(ratio > 0)) {
      const width = Number(data && data.width);
      const height = Number(data && data.height);
      if (width > 0 && height > 0) ratio = width / height;
    }
    if (!(ratio > 0) || ratio > 20) return 0;
    return ratio;
  }

  // The pixels win when they are present. orientation and isVertical cover a
  // ready notice that has not included a ratio yet.
  function threeSpeakReadyShape(data) {
    if (!data || typeof data !== "object" || data.ad === true) return null;
    const ratio = threeSpeakReadyRatio(data);
    let orient = "";
    if (ratio > 0) {
      if (Math.abs(ratio - 1) < 0.04) orient = "square";
      else if (ratio < 1) orient = "vertical";
      else orient = "horizontal";
    } else {
      const named = String(data.orientation || "").toLowerCase();
      if (named === "vertical" || named === "horizontal" || named === "square") orient = named;
      else if (data.isVertical === true) orient = "vertical";
      else if (data.isVertical === false) orient = "horizontal";
    }
    if (!orient) return null;
    return { orient: orient, ratio: ratio };
  }

  // A vertical clip uses the capped 9:16 frame. A square uses the square
  // frame. A landscape clip near 16:9 keeps the default box. Any other
  // landscape ratio uses the same custom frame as a PeerTube video.
  function applyThreeSpeakShape(box, shape) {
    if (!box || !box.isConnected || frameLocked(box) || !shape) return;
    box.setAttribute("data-speak-ready", "1");
    box.classList.remove("embed-portrait");
    box.classList.remove("embed-square");
    box.classList.remove("embed-ratio");
    box.style.removeProperty("--embed-ratio");
    if (shape.orient === "vertical") {
      box.classList.add("embed-portrait");
      return;
    }
    if (shape.orient === "square") {
      box.classList.add("embed-square");
      return;
    }
    if (!(shape.ratio > 0) || Math.abs(shape.ratio - 16 / 9) < 0.04) return;
    box.classList.add("embed-ratio");
    box.style.setProperty("--embed-ratio", shape.ratio.toFixed(4));
  }

  function threeSpeakFrameFromSource(source) {
    if (!source || !document.querySelectorAll) return null;
    const frames = document.querySelectorAll("iframe");
    for (let i = 0; i < frames.length; i++) {
      if (frames[i].contentWindow !== source) continue;
      const box = frames[i].closest && frames[i].closest(".embed");
      return box || null;
    }
    return null;
  }

  // play.3speak.tv posts this once the picture size is known, and again if the
  // shape changes. An ad uses the same type with ad: true, and that shape is
  // not the video. frameElement is null across origins, so the iframe is
  // matched by contentWindow. An author lock stays as the author set it.
  let speakListening = false;

  function onThreeSpeakPlayerMessage(e) {
    if (!e || e.origin !== "https://play.3speak.tv") return;
    let data = e.data;
    if (typeof data === "string") {
      try {
        data = JSON.parse(data);
      } catch (err) {
        return;
      }
    }
    if (!data || data.type !== "3speak-player-ready") return;
    const shape = threeSpeakReadyShape(data);
    if (!shape) return;
    const box = threeSpeakFrameFromSource(e.source);
    if (!box) return;
    applyThreeSpeakShape(box, shape);
  }

  function ensureThreeSpeakPlayer() {
    if (speakListening || typeof window === "undefined") return;
    speakListening = true;
    window.addEventListener("message", onThreeSpeakPlayerMessage);
  }

  function peerFrameInfo(box) {
    const iframe = box.querySelector && box.querySelector("iframe");
    const src = (iframe && iframe.getAttribute("src")) || "";
    let url;
    try {
      url = new URL(src);
    } catch (err) {
      return null;
    }
    const instance = PEER_INSTANCES[url.hostname];
    if (!instance) return null;
    let path = url.pathname || "";
    if (path.length > 1 && path.charAt(path.length - 1) === "/") path = path.slice(0, -1);
    const match = /^\/videos\/embed\/([^/]+)$/.exec(path);
    if (!match || !peerTubeIdOk(match[1])) return null;
    return { id: match[1], origin: instance.origin };
  }

  // PeerTube's responsive share box uses the video's own aspect ratio.
  // A taller video uses the same capped portrait frame as a 3Speak short.
  // A failed lookup stays the 16:9 box. peertube.tv and blurt.media both do this.
  function watchPeerBox(box) {
    if (!box || frameLocked(box) || box.getAttribute("data-peer-watch")) return;
    const info = peerFrameInfo(box);
    if (!info || typeof fetch !== "function") return;
    box.setAttribute("data-peer-watch", "1");
    fetch(info.origin + "/api/v1/videos/" + encodeURIComponent(info.id), { credentials: "omit" })
      .then(function (res) {
        return res && res.ok ? res.json() : null;
      })
      .then(function (data) {
        if (!box.isConnected || frameLocked(box)) return;
        const ratio = Number(data && data.aspectRatio);
        if (!Number.isFinite(ratio) || ratio <= 0 || ratio > 20) return;
        if (ratio < 1) {
          box.classList.add("embed-portrait");
          box.classList.remove("embed-ratio");
          box.style.removeProperty("--embed-ratio");
          return;
        }
        if (Math.abs(ratio - 16 / 9) < 0.04) return;
        box.classList.remove("embed-portrait");
        box.classList.add("embed-ratio");
        box.style.setProperty("--embed-ratio", ratio.toFixed(4));
      })
      .catch(function () {});
  }

  function watchPeerFrames(root) {
    const scope = root && root.querySelectorAll ? root : document;
    const frames = scope.querySelectorAll("iframe");
    for (let i = 0; i < frames.length; i++) {
      const src = frames[i].getAttribute("src") || "";
      if (
        src.indexOf("peertube.tv/videos/embed/") === -1 &&
        src.indexOf("blurt.media/videos/embed/") === -1
      ) {
        continue;
      }
      const box = frames[i].closest && frames[i].closest(".embed");
      if (box) watchPeerBox(box);
    }
  }

  if (typeof document !== "undefined") {
    ensureThreeSpeakPlayer();
    ensureHostedEmbedSize();
    watchHostedEmbedTheme();
    document.addEventListener(
      "loadedmetadata",
      function (e) {
        applyFileVideoFrame(e.target);
      },
      true
    );
    if (typeof MutationObserver === "function") {
      let skateOrientQueued = false;
      const runSkateOrient = function () {
        skateOrientQueued = false;
        watchSkatehypeFrames(document);
        watchThreeSpeakFrames(document);
        watchPeerFrames(document);
      };
      const queueSkateOrient = function () {
        if (skateOrientQueued) return;
        skateOrientQueued = true;
        if (typeof requestAnimationFrame === "function") requestAnimationFrame(runSkateOrient);
        else setTimeout(runSkateOrient, 0);
      };
      const skateObserver = new MutationObserver(queueSkateOrient);
      const startSkateObserver = function () {
        skateObserver.observe(document.documentElement, { childList: true, subtree: true });
        queueSkateOrient();
      };
      if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", startSkateObserver);
      else startSkateObserver();
    }
  }

  // An author <video>, including one built from a pasted .mp4 or .webm
  // address, uses the same frame as a hosted player. Width and height, a
  // size in the file address, or ?orientation= pick the first frame. An
  // orientation or ?w=&h= hint stays. A path size is replaced by the file
  // header once it has loaded.
  function frameAuthorVideos(html) {
    return String(html || "").replace(/<video\b[\s\S]*?<\/video>/gi, function (tag) {
      const src = videoOpenSrc(tag);
      return fileVideoBoxOpen(src, videoMarkupIsPortrait(tag)) + tag + "</div>";
    });
  }

  function embedMedia(html) {
    html = embedWorldmappin(html);
    html = walkPostText(html);
    html = liftBlockEmbeds(html);
    html = frameAuthorVideos(html);
    html = liftBlockEmbeds(html);
    return html;
  }

  function localAppPrefix() {
    if (global.__CS77_HASH__) return "#/";
    const base = global.__CS77_BASE__ || "/";
    return base === "/" ? "/" : String(base).replace(/\/+$/, "") + "/";
  }

  function localizeHiveLinks(html) {
    const prefix = localAppPrefix();
    html = String(html || "").replace(
      /https?:\/\/(?:www\.)?(?:peakd\.com|hive\.blog|ecency\.com|cyberspace77\.com)\/(?:[^"'/\s]+\/)?@([a-z0-9.\-]+)\/([a-zA-Z0-9\-\._]+)/gi,
      prefix + "@$1/$2"
    );
    html = html.replace(
      /https?:\/\/(?:www\.)?(?:peakd\.com|hive\.blog|ecency\.com|cyberspace77\.com)\/@([a-z0-9.\-]{3,16})\/?(?=[?#"'<\s]|$)/gi,
      prefix + "@$1"
    );
    // Href stays /@user/permlink (or #/@user/permlink). A label that was that
    // URL shows @user/permlink. A profile stays @user. A custom label stays.
    return normalizeHiveAtAnchorText(html);
  }

  function hiveAtAnchorLabel(href) {
    const h = String(href || "").trim();
    if (!h) return "";
    const prefix = localAppPrefix();
    let rest = "";
    if (prefix && h.startsWith(prefix)) rest = h.slice(prefix.length);
    else if (h.startsWith("/@")) rest = h.slice(1);
    else if (h.startsWith("#/@")) rest = h.slice(2);
    else return "";
    if (!/^@[a-z0-9.\-]{3,16}(?=$|[/?#])/i.test(rest)) return "";
    return rest;
  }

  // Post links pasted from peakd, hive.blog, ecency, or cyberspace77 show
  // @user/permlink. A query or hash on the address stays off the label.
  // Profile links stay @user.
  function hiveAnchorVisibleText(label) {
    const m = /^(@[a-z0-9.\-]{3,16}\/[^/?#]+)/i.exec(label);
    return m ? m[1] : label;
  }

  function normalizeHiveAtAnchorText(html) {
    return String(html || "").replace(/<a\b[^>]*>[\s\S]*?<\/a>/gi, (full) => {
      const openEnd = full.indexOf(">");
      if (openEnd < 0) return full;
      const href = htmlAttr(full.slice(0, openEnd + 1), "href");
      const label = hiveAtAnchorLabel(href);
      if (!label || label === href) return full;
      const closeAt = full.toLowerCase().lastIndexOf("</a>");
      if (closeAt <= openEnd) return full;
      const inner = full.slice(openEnd + 1, closeAt);
      if (/<[a-z!/]/i.test(inner)) return full;
      const text = unescapeHtml(inner).trim();
      const visible = hiveAnchorVisibleText(label);
      if (!text || text === label || text === visible) return full;
      if (text !== href && text !== "/" + label && text !== "#/" + label) return full;
      return full.slice(0, openEnd + 1) + escapeHtml(visible) + full.slice(closeAt);
    });
  }

  function isMentionBoundary(ch) {
    if (!ch) return true;
    return !/[a-zA-Z0-9@＠/]/.test(ch);
  }

  // Hive tags are 2–24 chars: a letter or digit, then letters, digits, or hyphens, ending alnum.
  // Also refuse a match glued to another word, an entity, or a second hash.
  function isTagBoundary(ch) {
    if (!ch) return true;
    return !/[a-zA-Z0-9_#＃&@＠/]/.test(ch);
  }

  function tagContinues(ch) {
    if (!ch) return false;
    if (/[a-zA-Z0-9_-]/.test(ch)) return true;
    return /\p{L}|\p{N}/u.test(ch);
  }

  function mentionHtml(at, name) {
    const user = String(name || "").toLowerCase();
    return (
      '<a class="mention" href="' +
      escapeHtml(localAppPrefix() + "@" + user) +
      '">' +
      at +
      escapeHtml(name) +
      "</a>"
    );
  }

  // Hive permlinks are 1–256 chars: a letter or digit, then letters, digits, or
  // hyphens, ending on a letter or digit. A following hyphen or underscore is
  // not a post. A period or comma stays outside the link.
  function postPermlinkAt(s, index) {
    if (s.charAt(index) !== "/") return "";
    const m = /^[a-z0-9](?:[a-z0-9-]{0,254}[a-z0-9])?/i.exec(s.slice(index + 1));
    if (!m) return "";
    const perm = m[0];
    const next = s.charAt(index + 1 + perm.length);
    if (next && /[a-z0-9_-]/i.test(next)) return "";
    return perm;
  }

  function postRefHtml(at, name, permlink) {
    const user = String(name || "").toLowerCase();
    const perm = String(permlink || "").toLowerCase();
    return (
      '<a class="mention" href="' +
      escapeHtml(localAppPrefix() + "@" + user + "/" + perm) +
      '">' +
      at +
      escapeHtml(name) +
      "/" +
      escapeHtml(permlink) +
      "</a>"
    );
  }

  function tagHtml(hash, name) {
    const tag = String(name || "").toLowerCase();
    const community = /^hive-(\d+)$/.exec(tag);
    const path = community ? "subspace/" + community[1] : "space/" + tag;
    return (
      '<a class="hashtag" href="' +
      escapeHtml(localAppPrefix() + path) +
      '">' +
      hash +
      escapeHtml(name) +
      "</a>"
    );
  }

  const VOID_HTML_TAGS = new Set([
    "hr",
    "br",
    "img",
    "source",
    "col",
    "link",
    "meta",
    "input",
    "wbr",
    "area",
    "base",
    "embed",
    "param",
    "track",
  ]);

  function parseHtmlTagAt(s, i) {
    if (s.charAt(i) !== "<") return null;
    if (s.startsWith("<!--", i) || s.startsWith("<!", i) || s.startsWith("<?", i)) return null;
    let j = i + 1;
    let closing = false;
    if (s.charAt(j) === "/") {
      closing = true;
      j++;
    }
    const nameMatch = /^[A-Za-z][A-Za-z0-9]*/.exec(s.slice(j));
    if (!nameMatch) return null;
    const name = nameMatch[0];
    j += name.length;
    let quote = "";
    let selfClosing = false;
    for (; j < s.length; j++) {
      const ch = s.charAt(j);
      if (quote) {
        if (ch === quote) quote = "";
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }
      if (ch === "/" && s.charAt(j + 1) === ">") {
        selfClosing = true;
        j += 2;
        break;
      }
      if (ch === ">") {
        j++;
        break;
      }
    }
    if (quote || s.charAt(j - 1) !== ">") return null;
    return {
      name: name,
      raw: s.slice(i, j),
      end: j,
      closing: closing,
      selfClosing: selfClosing || VOID_HTML_TAGS.has(name.toLowerCase()),
    };
  }

  function findCloseTag(s, from, name) {
    let depth = 1;
    let i = from;
    const want = name.toLowerCase();
    while (i < s.length) {
      if (s.startsWith("<!--", i)) {
        const end = s.indexOf("-->", i + 4);
        i = end < 0 ? s.length : end + 3;
        continue;
      }
      if (s.charAt(i) !== "<") {
        i++;
        continue;
      }
      const tag = parseHtmlTagAt(s, i);
      if (!tag) {
        i++;
        continue;
      }
      if (!tag.selfClosing && tag.name.toLowerCase() === want) {
        if (tag.closing) {
          depth--;
          if (depth === 0) return { start: i, end: tag.end, raw: tag.raw };
        } else {
          depth++;
        }
      }
      i = tag.end;
    }
    return null;
  }

  function readCodeSpan(s, i) {
    let n = 0;
    while (s.charAt(i + n) === "`") n++;
    if (!n) return null;
    let j = i + n;
    while (j < s.length) {
      if (s.charAt(j) === "\n") return null;
      if (s.charAt(j) !== "`") {
        j++;
        continue;
      }
      let k = 0;
      while (s.charAt(j + k) === "`") k++;
      if (k === n) return { raw: s.slice(i, j + k), end: j + k };
      j += k;
    }
    return null;
  }

  function skipFenceLine(s, i, state) {
    if (!(i === 0 || s.charAt(i - 1) === "\n")) return -1;
    const nl = s.indexOf("\n", i);
    const line = nl < 0 ? s.slice(i) : s.slice(i, nl);
    const fence = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(line);
    if (!fence) return -1;
    const mark = fence[1][0];
    if (!state.inFence) {
      state.inFence = true;
      state.fenceMark = mark;
    } else if (mark === state.fenceMark) {
      state.inFence = false;
      state.fenceMark = "";
    } else {
      return -1;
    }
    return nl < 0 ? s.length : nl + 1;
  }

  // .post-body clips with overflow:hidden. .comment-body does not, so a
  // quote bar can sit on the thread line. Either way a table whose
  // min-content is wider than the column has to scroll instead of stretching.
  function wrapWideTables(html) {
    const src = String(html || "");
    const re = /<\/?table\b[^>]*>/gi;
    let out = "";
    let last = 0;
    let depth = 0;
    let start = -1;
    let m;
    while ((m = re.exec(src))) {
      const isClose = m[0].charAt(1) === "/";
      if (!isClose) {
        if (depth === 0) start = m.index;
        depth++;
      } else if (depth > 0) {
        depth--;
        if (depth === 0 && start >= 0) {
          out += src.slice(last, start);
          out += '<div class="md-table-scroll">';
          out += src.slice(start, re.lastIndex);
          out += "</div>";
          last = re.lastIndex;
          start = -1;
        }
      }
    }
    if (depth !== 0) return src;
    return out + src.slice(last);
  }

  // Posts and comments: explicit element and attribute whitelist.
  // script, style, iframe, object, embed, svg, math, font, and article never pass.
  // style, class, color, and bgcolor never pass. id is kept so authors can
  // link to anchors in the post, including when that id matches an element
  // elsewhere on the page.
  const POST_ALLOWED_TAGS = [
    "a", "abbr", "address", "aside", "audio", "b", "blockquote", "br",
    "caption", "center", "cite", "code", "col", "colgroup", "dd", "del", "details",
    "div", "dl", "dt", "em", "figcaption", "figure", "footer", "h1", "h2",
    "h3", "h4", "h5", "h6", "header", "hr", "i", "img", "ins", "kbd", "li", "mark",
    "ol", "p", "pre", "q", "s", "samp", "section", "small", "source", "span",
    "strike", "strong", "sub", "summary", "sup", "table", "tbody", "td", "tfoot",
    "th", "thead", "time", "tr", "track", "u", "ul", "var", "video", "wbr",
  ];

  const POST_ALLOWED_ATTR = [
    "id", "title", "dir", "lang", "href", "rel", "target", "name", "cite",
    "src", "alt", "width", "height", "loading", "align", "valign", "colspan",
    "rowspan", "span", "headers", "scope", "border", "cellpadding", "cellspacing",
    "start", "reversed", "type", "value", "datetime", "controls", "poster",
    "preload", "loop", "muted", "playsinline", "open", "kind", "srclang", "label",
  ];

  const POST_SANITIZE_CONFIG = {
    ALLOWED_TAGS: POST_ALLOWED_TAGS,
    ALLOWED_ATTR: POST_ALLOWED_ATTR,
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    ALLOW_UNKNOWN_PROTOCOLS: false,
    // Keep author ids even when they match a document property or another
    // element on the page. Anchors inside the post should still work.
    SANITIZE_DOM: false,
    KEEP_CONTENT: true,
    FORBID_TAGS: [
      "script", "style", "iframe", "object", "embed", "applet", "frame",
      "frameset", "base", "link", "meta", "form", "input", "button", "textarea",
      "select", "option", "svg", "math", "noscript", "template", "noembed",
      "noframes", "canvas", "font", "article",
    ],
    FORBID_ATTR: [
      "style", "class", "srcset", "srcdoc", "formaction", "xlink:href",
      "color", "bgcolor", "face", "size",
    ],
    FORBID_CONTENTS: [
      "script", "style", "iframe", "object", "embed", "noscript", "noembed",
      "noframes", "svg", "math", "template",
    ],
  };

  const SRC_TAGS = { img: 1, video: 1, audio: 1, source: 1, track: 1 };
  const MEASURE_TAGS = {
    img: 1, video: 1, audio: 1, td: 1, th: 1, table: 1, col: 1, colgroup: 1,
  };
  const ALIGN_TAGS = {
    img: 1, p: 1, div: 1, td: 1, th: 1, tr: 1, table: 1, caption: 1, h1: 1,
    h2: 1, h3: 1, h4: 1, h5: 1, h6: 1, col: 1,
  };
  const REL_OK = { noopener: 1, noreferrer: 1, nofollow: 1, ugc: 1, external: 1 };

  function isSafeAnchorId(value) {
    const v = String(value || "");
    if (!v || v.length > 200) return false;
    return !/[\u0000-\u0020\u007F"'<>&=]/.test(v);
  }

  function isSafeMeasure(value) {
    return /^\d{1,4}(?:\.\d+)?(?:%|px)?$/.test(String(value || "").trim());
  }

  function isSafeInt(value, max) {
    const v = String(value || "").trim();
    if (!/^\d{1,4}$/.test(v)) return false;
    return Number(v) <= max;
  }

  // http(s) for images and media. Links may also be mailto, a fragment, a
  // same-document path, or data:text/plain with a 64-hex payment hash.
  // javascript:, other data: URLs, and protocol-relative URLs are not.
  function isSafePostUrl(value, kind) {
    const v = String(value == null ? "" : value).trim();
    if (!v || /[\u0000-\u001F\u007F]/.test(v)) return false;
    if (/^https?:\/\//i.test(v)) {
      try {
        const u = new URL(v);
        return u.protocol === "http:" || u.protocol === "https:";
      } catch (err) {
        return false;
      }
    }
    if (kind === "src" || kind === "poster") return false;
    if (/^mailto:/i.test(v)) return kind === "href";
    if (v.charAt(0) === "#") return true;
    if (v.slice(0, 2) === "//" || v.slice(0, 2) === "/\\" || v.charAt(0) === "\\") return false;
    if (/^data:text\/plain,[0-9a-f]{64}$/i.test(v)) return kind === "href";
    if (/^[a-z][a-z0-9+.-]*:/i.test(v)) return false;
    return true;
  }

  function keepPostAttribute(tag, attr, value, data) {
    switch (attr) {
      case "href":
        return tag === "a" && isSafePostUrl(value, "href");
      case "cite":
        return (
          (tag === "blockquote" || tag === "q" || tag === "del" || tag === "ins") &&
          isSafePostUrl(value, "href")
        );
      case "rel": {
        if (tag !== "a") return false;
        const kept = String(value || "")
          .split(/\s+/)
          .filter(function (part) {
            return REL_OK[part.toLowerCase()];
          });
        if (!kept.length) return false;
        data.attrValue = kept.join(" ");
        return true;
      }
      case "target": {
        if (tag !== "a") return false;
        const target = String(value || "").toLowerCase();
        if (target !== "_blank" && target !== "_self") return false;
        data.attrValue = target;
        return true;
      }
      case "name":
        return tag === "a" && isSafeAnchorId(value);
      case "src":
        return !!SRC_TAGS[tag] && isSafePostUrl(value, "src");
      case "poster":
        return tag === "video" && isSafePostUrl(value, "poster");
      case "alt":
        return tag === "img";
      case "width":
      case "height":
        return !!MEASURE_TAGS[tag] && isSafeMeasure(value);
      case "loading":
        return (tag === "img" || tag === "video") && /^(?:lazy|eager)$/i.test(value);
      case "align":
        return !!ALIGN_TAGS[tag] && /^(?:left|right|center|justify)$/i.test(String(value).trim());
      case "valign":
        return (
          (tag === "td" || tag === "th" || tag === "tr") &&
          /^(?:top|middle|bottom|baseline)$/i.test(String(value).trim())
        );
      case "colspan":
      case "rowspan":
        return (tag === "td" || tag === "th") && isSafeInt(value, 100);
      case "span":
        return (tag === "col" || tag === "colgroup") && isSafeInt(value, 100);
      case "border":
        return (tag === "table" || tag === "img") && isSafeInt(value, 50);
      case "cellpadding":
      case "cellspacing":
        return tag === "table" && isSafeInt(value, 50);
      case "start":
        return tag === "ol" && /^-?\d{1,6}$/.test(String(value).trim());
      case "reversed":
        return tag === "ol";
      case "type":
        if (tag === "ol") return /^[1aAiI]$/.test(String(value).trim());
        if (tag === "source" || tag === "track") {
          return /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(String(value).trim());
        }
        return false;
      case "value":
        return tag === "li" && /^-?\d{1,6}$/.test(String(value).trim());
      case "datetime":
        return tag === "time" && /^[\dT:Z.+-]{1,40}$/.test(String(value).trim());
      case "controls":
      case "loop":
      case "muted":
      case "playsinline":
        return tag === "video" || tag === "audio";
      case "preload":
        return (tag === "video" || tag === "audio") && /^(?:none|metadata|auto)$/i.test(String(value).trim());
      case "open":
        return tag === "details";
      case "headers":
        if (tag !== "td" && tag !== "th") return false;
        return String(value || "")
          .split(/\s+/)
          .every(isSafeAnchorId);
      case "scope":
        return (tag === "td" || tag === "th") && /^(?:col|row|colgroup|rowgroup)$/i.test(String(value).trim());
      case "kind":
        return (
          tag === "track" &&
          /^(?:subtitles|captions|descriptions|chapters|metadata)$/i.test(String(value).trim())
        );
      case "srclang":
        return tag === "track" && /^[a-z]{2,8}(?:-[a-z0-9]{1,8})?$/i.test(String(value).trim());
      case "label":
        return tag === "track" && String(value || "").length <= 200;
      default:
        return false;
    }
  }

  let postSanitizeHooksReady = false;

  function ensurePostSanitizeHooks() {
    if (postSanitizeHooksReady || !global.DOMPurify || typeof global.DOMPurify.addHook !== "function") {
      return;
    }
    global.DOMPurify.addHook("uponSanitizeAttribute", function (node, data) {
      const attr = data.attrName;
      const tag = node && node.nodeName ? String(node.nodeName).toLowerCase() : "";
      if (
        !attr ||
        attr === "style" ||
        attr === "class" ||
        attr === "color" ||
        attr === "bgcolor" ||
        attr === "face" ||
        attr === "size" ||
        attr.indexOf("on") === 0 ||
        attr === "srcset" ||
        attr === "srcdoc"
      ) {
        data.keepAttr = false;
        return;
      }
      if (attr === "id") {
        if (!isSafeAnchorId(data.attrValue)) data.keepAttr = false;
        return;
      }
      if (attr === "title") return;
      if (attr === "dir") {
        const dir = String(data.attrValue || "").toLowerCase();
        if (dir !== "ltr" && dir !== "rtl" && dir !== "auto") data.keepAttr = false;
        else data.attrValue = dir;
        return;
      }
      if (attr === "lang") {
        if (!/^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/i.test(String(data.attrValue || "").trim())) {
          data.keepAttr = false;
        }
        return;
      }
      if (!keepPostAttribute(tag, attr, data.attrValue, data)) data.keepAttr = false;
      else if (
        tag === "a" &&
        attr === "href" &&
        /^data:text\/plain,[0-9a-f]{64}$/i.test(String(data.attrValue || "").trim())
      ) {
        // DOMPurify still rejects data: after keepAttr. forceKeepAttr is the
        // only way to leave this plain-text payment hash on the anchor.
        data.forceKeepAttr = true;
      }
    });
    global.DOMPurify.addHook("afterSanitizeAttributes", function (node) {
      if (!node || !node.getAttribute) return;
      const tag = node.nodeName;
      if (tag === "IMG" || tag === "SOURCE" || tag === "TRACK") {
        if (!isSafePostUrl(node.getAttribute("src"), "src")) node.remove();
        return;
      }
      if (tag === "VIDEO" || tag === "AUDIO") {
        const src = node.getAttribute("src");
        if (src && !isSafePostUrl(src, "src")) node.removeAttribute("src");
        const poster = node.getAttribute("poster");
        if (poster && !isSafePostUrl(poster, "poster")) node.removeAttribute("poster");
        return;
      }
      if (tag === "A" && (node.getAttribute("target") || "").toLowerCase() === "_blank") {
        const parts = (node.getAttribute("rel") || "").split(/\s+/).filter(Boolean);
        if (parts.indexOf("noopener") < 0) parts.push("noopener");
        if (parts.indexOf("noreferrer") < 0) parts.push("noreferrer");
        node.setAttribute("rel", parts.join(" "));
      }
    });
    postSanitizeHooksReady = true;
  }

  function unescapeHtml(s) {
    return String(s || "")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, "&");
  }

  function htmlAttr(raw, name) {
    const re = new RegExp(
      "\\s" + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>]+))",
      "i"
    );
    const match = re.exec(raw);
    if (!match) return "";
    return unescapeHtml(match[1] || match[2] || match[3] || "").trim();
  }

  // A pasted player becomes a plain watch URL so the whitelist does not
  // throw the address away with the iframe. The embed step builds our player.
  function plainMediaUrl(raw) {
    let src = htmlAttr(raw, "src") || htmlAttr(raw, "data");
    if (!src || /[\u0000-\u001F\u007F]/.test(src)) return "";
    if (src.slice(0, 2) === "//") src = "https:" + src;
    let url;
    try {
      url = new URL(src);
    } catch (err) {
      return "";
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    const host = url.hostname.replace(/^www\./i, "").toLowerCase();
    if (
      host === "youtube.com" ||
      host === "youtube-nocookie.com" ||
      host === "m.youtube.com" ||
      host === "youtu.be"
    ) {
      const id = youtubeIdFromUrl(src);
      if (!id) return "";
      if (youtubeIsShort(src)) return keepFrameHint("https://www.youtube.com/shorts/" + id, src);
      return keepFrameHint("https://www.youtube.com/watch?v=" + id, src);
    }
    if (host === "3speak.tv" || host === "play.3speak.tv") {
      const info = threeSpeakFromUrl(url.href);
      if (!info) return "";
      if (info.route === "shorts") return keepFrameHint("https://3speak.tv/shorts?v=" + info.id, src);
      if (info.route === "page") return keepFrameHint("https://3speak.tv/@" + info.id, src);
      return keepFrameHint("https://play.3speak.tv/" + info.route + "?v=" + info.id, src);
    }
    if (host === "vimeo.com" || host === "player.vimeo.com") {
      const info = vimeoFromUrl(url.href);
      if (!info) return "";
      return keepFrameHint(
        info.hash ? "https://vimeo.com/" + info.id + "/" + info.hash : "https://vimeo.com/" + info.id,
        src
      );
    }
    const hosted = hostedVideoFromUrl(url.href);
    if (hosted && hosted.plain) return keepFrameHint(hosted.plain, src);
    if (directFileVideoUrl(url.href)) return url.href;
    const imgur = imgurPostFromUrl(url.href);
    if (imgur) return imgur.page;
    return "";
  }

  const RAW_SKIP_TAGS = new Set(["pre", "code", "script", "style", "textarea"]);

  // Keep a known player address that an author pasted as an iframe.
  // Fences, inline code, and code blocks stay untouched.
  function rewriteKnownMediaPlayers(src) {
    const s = String(src || "");
    let out = "";
    let i = 0;
    const fence = { inFence: false, fenceMark: "" };
    while (i < s.length) {
      const fenceEnd = skipFenceLine(s, i, fence);
      if (fenceEnd >= 0) {
        out += s.slice(i, fenceEnd);
        i = fenceEnd;
        continue;
      }
      if (fence.inFence) {
        out += s.charAt(i);
        i++;
        continue;
      }
      if (s.charAt(i) === "`") {
        const span = readCodeSpan(s, i);
        if (span) {
          out += span.raw;
          i = span.end;
          continue;
        }
      }
      if (s.startsWith("<!--", i)) {
        const end = s.indexOf("-->", i + 4);
        const to = end < 0 ? s.length : end + 3;
        out += s.slice(i, to);
        i = to;
        continue;
      }
      if (s.charAt(i) !== "<") {
        out += s.charAt(i);
        i++;
        continue;
      }
      const tag = parseHtmlTagAt(s, i);
      if (!tag) {
        out += s.charAt(i);
        i++;
        continue;
      }
      const name = tag.name.toLowerCase();
      if (!tag.closing && !tag.selfClosing && RAW_SKIP_TAGS.has(name)) {
        const close = findCloseTag(s, tag.end, tag.name);
        if (close) {
          out += s.slice(i, close.end);
          i = close.end;
          continue;
        }
      }
      if (!tag.closing && (name === "iframe" || name === "object" || name === "embed")) {
        const media = plainMediaUrl(tag.raw);
        if (media) {
          out += "\n\n" + media + "\n\n";
          if (!tag.selfClosing) {
            const close = findCloseTag(s, tag.end, tag.name);
            i = close ? close.end : tag.end;
          } else {
            i = tag.end;
          }
          continue;
        }
      }
      out += tag.raw;
      i = tag.end;
    }
    return out;
  }

  function sanitizePostHtml(html) {
    // A missing sanitizer must not pass author HTML through.
    if (!global.DOMPurify || typeof global.DOMPurify.sanitize !== "function") return "";
    ensurePostSanitizeHooks();
    try {
      return global.DOMPurify.sanitize(String(html || ""), POST_SANITIZE_CONFIG);
    } catch (err) {
      return "";
    }
  }

  // The feed excerpt path does not use these. The first post, comment, or
  // preview inserts them. Until both are ready, renderMarkdown escapes the source.
  // DOMPurify 3.4.18, same lazy load as the markdown parser.
  const PURIFY_SRC = "/js/vendor/purify.min.js?v=3.4.18";
  const MARKDOWN_SRC = "/js/md-render.js?v=0.25.0";
  let markdownEnginesPromise = null;

  function markdownEnginesReady() {
    return Boolean(
      global.DOMPurify &&
      typeof global.DOMPurify.sanitize === "function" &&
      global.Markdown &&
      typeof global.Markdown.render === "function"
    );
  }

  function loadClassicScript(src, name) {
    return new Promise((resolve, reject) => {
      const prior = document.querySelector('script[data-cs77-lib="' + name + '"]');
      if (prior && prior.getAttribute("data-cs77-loaded") === "1") {
        resolve();
        return;
      }
      const script = prior || document.createElement("script");
      const finish = () => {
        script.setAttribute("data-cs77-loaded", "1");
        resolve();
      };
      const fail = () => {
        if (script.parentNode) script.remove();
        reject(new Error("Could not load " + src));
      };
      script.addEventListener("load", finish, { once: true });
      script.addEventListener("error", fail, { once: true });
      if (!prior) {
        script.src = src;
        script.async = true;
        script.setAttribute("data-cs77-lib", name);
        document.head.appendChild(script);
      }
    });
  }

  function whenMarkdownReady() {
    if (markdownEnginesReady()) return Promise.resolve();
    if (!markdownEnginesPromise) {
      markdownEnginesPromise = Promise.all([
        loadClassicScript(PURIFY_SRC, "purify"),
        loadClassicScript(MARKDOWN_SRC, "markdown"),
      ])
        .then(() => {
          if (!markdownEnginesReady()) throw new Error("Could not start the markdown renderer.");
          ensurePostSanitizeHooks();
        })
        .catch((err) => {
          markdownEnginesPromise = null;
          throw err;
        });
    }
    return markdownEnginesPromise;
  }

  function plainMarkdownHtml(src) {
    return `<p>${escapeHtml(String(src || "")).replace(/\n/g, "<br>")}</p>`;
  }

  function renderMarkdown(src) {
    if (!markdownEnginesReady()) return plainMarkdownHtml(src);
    const render = global.Markdown && global.Markdown.render;
    if (typeof render !== "function") return plainMarkdownHtml(src);
    // Hive prep rewrites players and lone image URLs. Markdown turns the
    // rest into HTML, including breaks, links, emphasis, and tags.
    const prepared = preprocessHiveMarkdown(String(src || "").replace(/\r\n/g, "\n"));
    let html;
    try {
      html = render(prepared);
    } catch (err) {
      html = plainMarkdownHtml(prepared);
    }

    // 2. Whitelist. 3. Plain-text media, leftover http(s), @mentions, and #tags.
    // 4. Hive hosts. 5. Wide tables.
    html = sanitizePostHtml(html);
    html = embedMedia(html);
    html = localizeHiveLinks(html);
    html = wrapWideTables(html);
    return html;
  }

  global.HiveMd = {
    escapeHtml,
    displayReputation,
    parseJsonMetadata,
    extractImage,
    previewVideo,
    proxyImage,
    directImageUrl,
    avatarUrl,
    directAvatarUrl,
    avatarBlank: AVATAR_BLANK,
    lazyAvatarHtml,
    excerpt,
    markdownReady: markdownEnginesReady,
    whenMarkdownReady,
    renderMarkdown,
  };
})(window);
