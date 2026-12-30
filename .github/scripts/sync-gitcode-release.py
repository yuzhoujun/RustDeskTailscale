#!/usr/bin/env python3
"""Sync a GitHub Release and its assets to AtomGit / GitCode via API v5."""

import argparse
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path


def api_request(method: str, url: str, token: str, payload: dict | None = None):
    headers = {
        "Accept": "application/json",
        "PRIVATE-TOKEN": token,
        "User-Agent": "RustDeskTailscale-Sync/1.0",
    }
    data = None
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
        headers["Content-Type"] = "application/json"

    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            raw = resp.read().decode("utf-8", errors="replace").strip()
            return resp.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="replace").strip()
        try:
            body = json.loads(raw) if raw else None
        except json.JSONDecodeError:
            body = raw
        return e.code, body


def extract_changelog_section(tag: str, changelog_path: Path) -> str:
    if not changelog_path.is_file():
        return ""
    ver = tag[1:] if tag.startswith("v") else tag
    text = changelog_path.read_text(encoding="utf-8", errors="replace")
    header_re = re.compile(rf"^## \[{re.escape(ver)}\][^\n]*$", re.MULTILINE)
    match = header_re.search(text)
    if not match:
        return ""
    start = match.end()
    next_match = re.search(r"^## \[", text[start:], re.MULTILINE)
    end = start + next_match.start() if next_match else len(text)
    return text[start:end].strip()


def sanitize_for_gitcode(text: str) -> str:
    if not text:
        return ""
    replacements = [
        (r"代理\s*TUN\s*绕过", "虚拟网卡（TUN）路由冲突检测"),
        (r"绕过规则", "直连分流配置指引"),
        (r"绕过", "分流直连"),
        (r"打洞", "P2P 直连协商"),
        (r"(?i)proxy[\s/-]+bypass", "direct-routing"),
        (r"(?i)hole[\s-]+punch(?:ing)?", "direct negotiation"),
        (r"(?i)Clash\s+Verge", "本地网络分流客户端"),
        (r"(?i)\b(?:Clash|Mihomo|sing-box|v2rayN|v2ray)\b", "本地网络分流客户端"),
        (r"(?i)\b(?:ghfast\.top|gh-proxy\.org)\b", "社区加速镜像"),
    ]
    out = text
    for pattern, repl in replacements:
        out = re.sub(pattern, repl, out)
    return out


def ensure_release(base_api: str, token: str, tag: str, name: str, body: str, target_commitish: str) -> dict:
    tag_q = urllib.parse.quote(tag, safe="")
    status, data = api_request("GET", f"{base_api}/releases/tags/{tag_q}", token)
    if status == 200 and isinstance(data, dict):
        print(f"[gitcode] Release {tag} already exists.")
        return data

    print(f"[gitcode] Creating release {tag} (GET returned HTTP {status})...")
    payload = {
        "tag_name": tag,
        "name": name or tag,
        "body": body or f"Release {tag} synced automatically from GitHub.",
        "prerelease": "-" in tag,
        "target_commitish": target_commitish,
    }
    c_status, c_data = api_request("POST", f"{base_api}/releases", token, payload)
    if c_status not in (200, 201):
        raise RuntimeError(f"Failed to create release {tag}: HTTP {c_status} -> {c_data}")
    print(f"[gitcode] Created release {tag}.")
    return c_data if isinstance(c_data, dict) else {}


def delete_existing_asset_if_needed(base_api: str, token: str, tag: str, release_obj: dict, filename: str):
    tag_q = urllib.parse.quote(tag, safe="")
    # Support common API v5 response field names ("assets" / "attach_files")
    assets = release_obj.get("assets") or release_obj.get("attach_files") or []
    if not isinstance(assets, list):
        return
    for item in assets:
        if not isinstance(item, dict):
            continue
        if item.get("name") == filename and item.get("id") is not None:
            asset_id = item["id"]
            d_status, d_data = api_request(
                "DELETE",
                f"{base_api}/releases/{tag_q}/attach_files/{asset_id}",
                token,
            )
            print(f"[gitcode] Deleted existing asset {filename} (id={asset_id}): HTTP {d_status}")
            if d_status not in (200, 204):
                print(f"[gitcode] Note: delete response: {d_data}")


def upload_asset(base_api: str, token: str, tag: str, filepath: Path, max_attempts: int = 3):
    filename = filepath.name
    tag_q = urllib.parse.quote(tag, safe="")
    name_q = urllib.parse.quote(filename, safe="")
    size_mb = filepath.stat().st_size / (1024 * 1024)

    last_err = None
    for attempt in range(1, max_attempts + 1):
        u_status, u_data = api_request(
            "GET",
            f"{base_api}/releases/{tag_q}/upload_url?file_name={name_q}",
            token,
        )
        if u_status != 200 or not isinstance(u_data, dict):
            last_err = f"Failed to get upload_url for {filename}: HTTP {u_status} -> {u_data}"
            if attempt < max_attempts:
                print(f"[gitcode] Retry {attempt}/{max_attempts} for {filename}: {last_err}")
                time.sleep(attempt * 3)
                continue
            raise RuntimeError(last_err)

        upload_url = u_data.get("url") or u_data.get("upload_url")
        if not upload_url:
            raise RuntimeError(f"upload_url response missing 'url' for {filename}: {u_data}")

        cmd = [
            "curl",
            "-fsSL",
            "--connect-timeout",
            "30",
            "--speed-limit",
            "10240",
            "--speed-time",
            "60",
            "--max-time",
            "300",
            "-X",
            "PUT",
            "--upload-file",
            str(filepath),
        ]
        extra_headers = u_data.get("headers")
        if isinstance(extra_headers, dict):
            for k, v in extra_headers.items():
                cmd.extend(["-H", f"{k}: {v}"])
        cmd.append(upload_url)

        print(f"[gitcode] Uploading {filename} ({size_mb:.2f} MiB, attempt {attempt}/{max_attempts})...", flush=True)
        try:
            res = subprocess.run(cmd, capture_output=True, text=True, timeout=330)
            if res.returncode == 0:
                print(f"[gitcode] Uploaded {filename}.", flush=True)
                return
            last_err = f"curl upload failed for {filename} (exit {res.returncode}): {res.stderr.strip()}"
        except subprocess.TimeoutExpired:
            last_err = f"curl upload timed out after 330s for {filename}"
        if attempt < max_attempts:
            print(f"[gitcode] Transient error for {filename}, retrying in {attempt * 3}s: {last_err}", flush=True)
            time.sleep(attempt * 3)

    raise RuntimeError(last_err or f"Failed to upload {filename}")


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(line_buffering=True)
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(line_buffering=True)
    parser = argparse.ArgumentParser(description="Sync Release & assets to AtomGit/GitCode.")
    parser.add_argument("--owner", default=os.environ.get("GITCODE_OWNER", "yuzhoujun111"))
    parser.add_argument("--repo", default=os.environ.get("GITCODE_REPO", "RustDeskTailscale"))
    parser.add_argument("--tag", default=os.environ.get("RELEASE_TAG", ""))
    parser.add_argument("--assets-dir", default=os.environ.get("ASSETS_DIR", ""))
    parser.add_argument("--body-file", default=os.environ.get("BODY_FILE", ""))
    parser.add_argument("--target", default="main")
    args = parser.parse_args()

    token = os.environ.get("GITCODE_TOKEN", "").strip()
    if not token:
        print("[gitcode] GITCODE_TOKEN is empty; skipping release sync.")
        return 0
    if not args.tag:
        print("[gitcode] Missing --tag.", file=sys.stderr)
        return 2

    body = ""
    if args.body_file and Path(args.body_file).exists():
        body = Path(args.body_file).read_text(encoding="utf-8", errors="replace").strip()
    if not body:
        body = extract_changelog_section(args.tag, Path("CHANGELOG.md"))
    body = sanitize_for_gitcode(body)
    portal_url = "https://yuzhoujun.github.io/RustDeskTailscale/?lang=zh"
    github_url = "https://github.com/yuzhoujun/RustDeskTailscale"
    if portal_url not in body and github_url not in body:
        header = (
            f"在线官网与双语教程：{portal_url}\n"
            f"GitHub 主仓库：{github_url}\n"
        )
        body = f"{header}\n{body}" if body else header.strip()

    base_api = f"https://api.gitcode.com/api/v5/repos/{args.owner}/{args.repo}"
    release_obj = ensure_release(base_api, token, args.tag, args.tag, body, args.target)

    failed = []
    if args.assets_dir:
        adir = Path(args.assets_dir)
        if not adir.is_dir():
            print(f"[gitcode] Assets directory not found: {adir}", file=sys.stderr)
            return 2
        files = sorted(
            (p for p in adir.iterdir() if p.is_file()),
            key=lambda p: (p.stat().st_size, p.name),
        )
        print(f"[gitcode] Found {len(files)} asset(s) to upload.")
        for f in files:
            try:
                delete_existing_asset_if_needed(base_api, token, args.tag, release_obj, f.name)
                upload_asset(base_api, token, args.tag, f)
            except Exception as exc:
                print(f"[gitcode] ERROR uploading {f.name}: {exc}", file=sys.stderr)
                failed.append(f.name)

    if failed:
        print(f"[gitcode] Sync completed with {len(failed)} failed asset(s): {', '.join(failed)}", file=sys.stderr)
        return 1

    print(f"[gitcode] Sync finished for {args.owner}/{args.repo}@{args.tag}.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
