#!/usr/bin/env python3
"""Check GitHub proxy mirrors and write verified fastest list to docs/mirrors.json."""

import argparse
import concurrent.futures
import datetime as dt
import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

TEST_TARGET = "https://raw.githubusercontent.com/yuzhoujun/RustDeskTailscale/main/LICENSE"
FREEVAULTS_URL = "https://freevaults.com/github-mirror-daily-updates/"

BASE_CANDIDATES = [
    "https://ghfast.top/",
    "https://gh-proxy.org/",
    "https://gh-proxy.com/",
    "https://moeyy.cn/gh-proxy/",
    "https://ghproxy.net/",
    "https://gh.llkk.cc/",
    "https://ghproxy.cc/",
    "https://mirror.ghproxy.com/",
]

IGNORED_HOST_SUBSTRINGS = (
    "github.com",
    "githubusercontent.com",
    "githubassets.com",
    "freevaults.com",
    "google.",
    "googleapis.",
    "gstatic.",
    "cloudflare.",
    "jsdelivr.",
    "unpkg.",
    "youtube.",
    "twitter.",
    "x.com",
    "facebook.",
    "telegram.",
    "t.me",
    "bilibili.",
    "zhihu.",
    "csdn.",
    "gitcode.",
    "gitee.",
)


REJECTED_PATH_EXTS = (
    ".js",
    ".css",
    ".png",
    ".jpg",
    ".jpeg",
    ".webp",
    ".svg",
    ".ico",
    ".xml",
    ".json",
    ".html",
    ".htm",
    ".pdf",
    ".woff",
    ".woff2",
)


def normalize_prefix(raw: str) -> str | None:
    s = raw.strip()
    if not s.startswith("https://") or len(s) > 80:
        return None
    parsed = urllib.parse.urlparse(s)
    if not parsed.netloc or "." not in parsed.netloc:
        return None
    host = parsed.netloc.lower()
    if any(bad in host for bad in IGNORED_HOST_SUBSTRINGS):
        return None
    path = parsed.path.rstrip("/")
    if path:
        segments = [seg for seg in path.split("/") if seg]
        if len(segments) > 2:
            return None
        low_path = path.lower()
        if any(low_path.endswith(ext) for ext in REJECTED_PATH_EXTS):
            return None
        normalized_path = "/" + "/".join(segments) + "/"
    else:
        normalized_path = "/"
    return f"https://{parsed.netloc}{normalized_path}"


def discover_freevaults_candidates() -> list[str]:
    req = urllib.request.Request(
        FREEVAULTS_URL,
        headers={"User-Agent": "RustDeskTailscale-MirrorCheck/1.0"},
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            if resp.status != 200:
                return []
            html = resp.read().decode("utf-8", errors="ignore")
    except Exception as exc:
        print(f"[mirrors] Note: FreeVaults discovery skipped: {exc}")
        return []

    found: list[str] = []
    # Match likely GitHub proxy roots (including short sub-paths such as /gh-proxy/)
    for match in re.findall(r"https://[A-Za-z0-9.-]+(?:/[A-Za-z0-9._-]+){0,2}/?", html):
        prefix = normalize_prefix(match)
        if not prefix:
            continue
        low = prefix.lower()
        if any(tok in low for tok in ("gh", "git", "proxy", "mirror", "fast", "hub")):
            found.append(prefix)
    return found


def probe_mirror(prefix: str) -> dict | None:
    url = f"{prefix}{TEST_TARGET}"
    req = urllib.request.Request(
        url,
        headers={"User-Agent": "RustDeskTailscale-MirrorCheck/1.0"},
    )
    start = time.monotonic()
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            if resp.status != 200:
                return None
            body = resp.read(8192).decode("utf-8", errors="ignore")
    except Exception:
        return None
    elapsed_ms = int((time.monotonic() - start) * 1000)
    if "MIT License" in body and "Copyright" in body:
        return {"prefix": prefix, "latencyMs": elapsed_ms}
    return None


def main() -> int:
    parser = argparse.ArgumentParser(description="Probe GitHub mirrors and update mirrors.json")
    parser.add_argument("--out", default="docs/mirrors.json")
    parser.add_argument("--max", type=int, default=8)
    args = parser.parse_args()

    out_path = Path(args.out)

    candidates: list[str] = []
    seen: set[str] = set()
    for raw in BASE_CANDIDATES + discover_freevaults_candidates():
        norm = normalize_prefix(raw)
        if norm and norm not in seen:
            seen.add(norm)
            candidates.append(norm)

    print(f"[mirrors] Probing {len(candidates)} candidate mirror(s)...")
    working: list[dict] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        futures = {pool.submit(probe_mirror, c): c for c in candidates}
        for fut in concurrent.futures.as_completed(futures):
            c = futures[fut]
            res = fut.result()
            if res:
                print(f"[mirrors] OK   {c} ({res['latencyMs']} ms)")
                working.append(res)
            else:
                print(f"[mirrors] FAIL {c}")

    if not working:
        print("[mirrors] No working mirrors detected during probe; keeping existing file untouched.")
        return 0

    working.sort(key=lambda x: x["latencyMs"])
    working = working[: args.max]

    payload = {
        "updatedAt": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "mirrors": working,
    }
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    print(f"[mirrors] Wrote {len(working)} verified mirror(s) to {out_path}.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
