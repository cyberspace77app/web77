#!/usr/bin/env python3
"""Local http server for CyberSpace77 (mirrors .htaccess)."""

import argparse
import os
import re
import shutil
import subprocess
import sys
import urllib.parse
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PREFIX = ""  # e.g. "/dir" when the app is served from a subdirectory

# Same preview fetchers as .htaccess. Search crawlers stay on index.html.
CRAWLER_UA = re.compile(
    r"facebookexternalhit|Twitterbot|TelegramBot|WhatsApp|Discordbot|"
    r"Slackbot|Slack-ImgProxy|LinkedInBot|Pinterest|redditbot|Embedly|Iframely|"
    r"vkShare|MicrosoftPreview|BingPreview|SkypeUriPreview|Viber|Tumblr|"
    r"Snapchat|Mastodon|Akkoma|Pleroma|Misskey|Bluesky|bitlybot|"
    r"kakaotalk-scrap|FlipboardProxy|GoogleMessages|Google Web Preview|"
    r"Quora Link Preview|Yahoo Link Preview|outbrain|rogerbot|"
    r"Synapse|ZoomBot|Mattermost-Bot",
    re.IGNORECASE,
)


def blocked_target(target):
    """Secrets and PHP includes are not static files. join.php stays for Apache."""
    try:
        rel = target.resolve().relative_to(ROOT).as_posix().lower()
    except ValueError:
        return True
    if rel == ".git" or rel.startswith(".git/"):
        return True
    if rel in {"api/config", "api/logs", "api/vendor"}:
        return True
    if rel.startswith("api/config/") or rel.startswith("api/logs/") or rel.startswith("api/vendor/"):
        return True
    if rel.startswith("api/") and rel.endswith(".php"):
        return True
    return False


def is_embed_path(path):
    raw = path or "/"
    if len(raw) > 1:
        raw = raw.rstrip("/")
    return raw == "/embed" or raw.startswith("/embed/")


def strip_prefix(raw_path):
    path = raw_path or "/"
    if not PREFIX:
        return path
    if path == PREFIX or path == PREFIX + "/":
        return "/"
    if path.startswith(PREFIX + "/"):
        return path[len(PREFIX) :] or "/"
    return None


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def is_crawler(self):
        return bool(CRAWLER_UA.search(self.headers.get("User-Agent") or ""))

    def serve_crawler(self, path, query):
        php = shutil.which("php")
        script = ROOT / "crawler.php"
        if not php or not script.is_file():
            return False
        env = os.environ.copy()
        env["REQUEST_URI"] = path + (("?" + query) if query else "")
        env["HTTP_HOST"] = self.headers.get("Host") or "127.0.0.1"
        env["HTTP_USER_AGENT"] = self.headers.get("User-Agent") or ""
        forwarded = self.headers.get("X-Forwarded-Proto") or ""
        if forwarded:
            env["HTTP_X_FORWARDED_PROTO"] = forwarded
        if self.headers.get("X-Forwarded-Proto", "").lower() == "https":
            env["HTTPS"] = "on"
        try:
            proc = subprocess.run(
                [php, str(script)],
                capture_output=True,
                env=env,
                cwd=str(ROOT),
                timeout=12,
            )
        except (OSError, subprocess.TimeoutExpired):
            return False
        if proc.returncode != 0 or not proc.stdout:
            return False
        body = proc.stdout
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Vary", "User-Agent")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
        return True

    def classify(self):
        """Return deny, missing, a static file path, or the app route."""
        parsed = urllib.parse.urlparse(self.path)
        raw = urllib.parse.unquote(parsed.path)
        stripped = strip_prefix(raw)
        if stripped is None:
            return "missing", None
        rel = stripped.lstrip("/")
        qs = parsed.query
        suffix = ("?" + qs) if qs else ""
        if rel:
            target = (ROOT / rel).resolve()
            try:
                target.relative_to(ROOT)
            except ValueError:
                return "deny", None
            if blocked_target(target):
                return "deny", None
            if target.is_file():
                return "file", "/" + rel + suffix
        return "app", (stripped or "/", qs, suffix)

    def do_GET(self):
        kind, detail = self.classify()
        if kind == "missing":
            self.send_error(404)
            return
        if kind == "deny":
            self.send_error(403)
            return
        if kind == "file":
            self.path = detail
            return super().do_GET()
        stripped, qs, suffix = detail
        if self.is_crawler() and self.serve_crawler(stripped, qs):
            return
        if is_embed_path(stripped):
            self.path = "/embed.html" + suffix
            return super().do_GET()
        self.path = "/index.html" + suffix
        return super().do_GET()

    def do_HEAD(self):
        kind, detail = self.classify()
        if kind == "missing":
            self.send_error(404)
            return
        if kind == "deny":
            self.send_error(403)
            return
        if kind == "file":
            self.path = detail
            return super().do_HEAD()
        stripped, _qs, suffix = detail
        if is_embed_path(stripped):
            self.path = "/embed.html" + suffix
        else:
            self.path = "/index.html" + suffix
        return super().do_HEAD()

    def handle(self):
        try:
            super().handle()
        except ConnectionError:
            # The browser dropped the socket mid-read (WinError 10054/10053
            # on a keep-alive connection). The previous response already
            # completed; this is not a failed request.
            self.close_connection = True

    def log_message(self, fmt, *args):
        try:
            sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))
            sys.stderr.flush()
        except OSError:
            pass


class Server(ThreadingHTTPServer):
    allow_reuse_address = False

    def handle_error(self, request, client_address):
        if isinstance(sys.exc_info()[1], ConnectionError):
            return
        super().handle_error(request, client_address)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="CyberSpace77 local server")
    parser.add_argument("--port", type=int, default=8777)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument(
        "--prefix",
        default="/",
        help="URL prefix when serving from a subdirectory, e.g. /dir",
    )
    args = parser.parse_args()
    prefix = (args.prefix or "/").strip() or "/"
    if not prefix.startswith("/"):
        prefix = "/" + prefix
    PREFIX = "" if prefix == "/" else prefix.rstrip("/")
    try:
        httpd = Server((args.host, args.port), Handler)
    except OSError as exc:
        print(f"Could not bind http://{args.host}:{args.port}/ — {exc}", file=sys.stderr)
        print("Stop the old python process using that port, or pick another: python server.py --port 8778", file=sys.stderr)
        sys.exit(1)
    root_url = f"http://{args.host}:{args.port}{PREFIX}/"
    print(f"CyberSpace77  {root_url}", flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nstopped", flush=True)
        httpd.server_close()
