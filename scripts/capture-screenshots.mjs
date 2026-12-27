/**
 * Zero-PII Screenshot Sandbox Generator for RustDeskTailscale
 *
 * Renders the REAL Vite + TypeScript frontend inside headless Microsoft Edge (or Chrome)
 * with an injected `window.__TAURI_INTERNALS__` IPC mock containing 100% generic
 * RFC 6598 / placeholder demo data, then captures 2x Retina WebP screenshots across:
 *   5 scenes (dashboard, terminal, transfer, diagnostics, settings)
 *   x 2 locales (zh, en)
 *   x 2 themes (dark, light)
 *   = 20 WebP files in docs/assets/screenshots/
 *
 * Usage: npm run screenshots
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const OUT_DIR = path.join(ROOT, "docs", "assets", "screenshots");
const VITE_PORT = 1425;
const CDP_PORT = 9333;
const VIEWPORT = { width: 1200, height: 760, deviceScaleFactor: 2, mobile: false };

const LOCALE_PACKS = {
  "zh-CN": JSON.parse(fs.readFileSync(path.join(ROOT, "locales", "zh-CN.json"), "utf8")),
  "en-US": JSON.parse(fs.readFileSync(path.join(ROOT, "locales", "en-US.json"), "utf8")),
};

function findBrowserExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error("Could not find Edge or Chrome executable. Set CHROME_PATH env var.");
}

async function waitForHttp(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const resp = await fetch(url);
      if (resp.ok) return resp;
    } catch {
      // retry
    }
    await sleep(200);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function killTree(child) {
  if (!child || child.killed) return;
  try {
    if (process.platform === "win32") {
      spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });
    } else {
      child.kill("SIGTERM");
    }
  } catch {
    // ignore
  }
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener("open", () => resolve());
      this.ws.addEventListener("error", (err) => reject(err));
    });
    this.ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
  }

  async send(method, params = {}) {
    await this.ready;
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const res = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`Page eval error: ${res.exceptionDetails.text}`);
    }
    return res.result?.value;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

function buildMockInitScript(langCode, theme, packs) {
  const payload = JSON.stringify({ langCode, theme, packs });
  return `
(() => {
  const BOOT = ${payload};
  const callbacks = new Map();
  const eventListeners = new Map();
  let cbSeq = 1;
  let listenerSeq = 1;

  const isZh = BOOT.langCode === "zh-CN";
  const cfg = {
    language: BOOT.langCode,
    defaultPort: 21118,
    peerPorts: {},
    peerRdpPorts: {},
    peerSshPorts: {},
    peerSshUsers: { "gpu-node-01": "alice", "workstation-win": "alice" },
    peerAliases: {},
    peerTransferDefaults: {},
    sftpDownloadDir: "C:\\\\Users\\\\alice\\\\Downloads",
    sftpDownloadNoPrompt: false,
    sftpSessionDownloadPrefs: {},
    connectionMode: "tailscaleDirect",
    closeToTray: true,
    theme: BOOT.theme,
    mirrorPreset: "auto",
    customMirrorPrefix: "",
    autoCheckUpdates: true,
    autoUpdateScheduleEnabled: true,
    autoUpdateIntervalHours: 6,
    includePrerelease: false,
    customRustdeskPath: "",
    autoPingOnOpen: true,
    showStartupTips: false,
    sidebarCollapsed: false,
    headlessPeers: { "gpu-node-01": true },
    terminalFontSize: 13,
    autoSshDisplayProbe: true,
    sshKeepaliveEnabled: true,
    sshKeepaliveIntervalSec: 30,
    externalEditorPreset: "vscode",
    externalEditorPath: "",
    rdpQuality: "smooth",
    autoRequestPrivacyOnConnect: true,
  };

  const peers = [
    {
      hostname: "workstation-win",
      os: "windows",
      online: true,
      tailscaleIp: "100.64.0.10",
      ipv6: "fd7a:115c:a1e0::10",
      dnsName: "workstation-win.demo.ts.net.",
      effectivePort: 21118,
      connectionType: "direct",
      curAddr: "198.51.100.10:41641",
      relay: null,
    },
    {
      hostname: "gpu-node-01",
      os: "linux",
      online: true,
      tailscaleIp: "100.64.0.20",
      ipv6: "fd7a:115c:a1e0::20",
      dnsName: "gpu-node-01.demo.ts.net.",
      effectivePort: 21118,
      connectionType: "direct",
      curAddr: "198.51.100.20:41641",
      relay: null,
    },
    {
      hostname: "macbook-studio",
      os: "macos",
      online: true,
      tailscaleIp: "100.64.0.30",
      ipv6: "fd7a:115c:a1e0::30",
      dnsName: "macbook-studio.demo.ts.net.",
      effectivePort: 21118,
      connectionType: "direct",
      curAddr: "198.51.100.30:41641",
      relay: null,
    },
    {
      hostname: "pixel-demo",
      os: "android",
      online: true,
      tailscaleIp: "100.64.0.40",
      ipv6: null,
      dnsName: "pixel-demo.demo.ts.net.",
      effectivePort: 21118,
      connectionType: "direct",
      curAddr: "203.0.113.40:41641",
      relay: null,
    },
  ];

  const overview = {
    os: "windows",
    isAdmin: true,
    tailscale: {
      installed: true,
      binaryPath: "C:\\\\Program Files\\\\Tailscale\\\\tailscale.exe",
      version: "1.82.0",
      running: true,
      loggedIn: true,
      backendState: "Running",
      selfHostname: "desktop-home",
      localIp: "100.64.0.1",
      authUrl: null,
      peers,
      error: null,
    },
    rustdesk: {
      installed: true,
      binaryPath: "C:\\\\Program Files\\\\RustDesk\\\\RustDesk.exe",
      version: "1.4.0",
      serviceRunning: true,
      directIpEnabled: true,
      directAccessPort: 21118,
      portListening: true,
      userConfigPath: "C:\\\\Users\\\\alice\\\\AppData\\\\Roaming\\\\RustDesk\\\\config\\\\RustDesk2.toml",
      serviceConfigPath: "C:\\\\Windows\\\\ServiceProfiles\\\\LocalService\\\\AppData\\\\Roaming\\\\RustDesk\\\\config\\\\RustDesk2.toml",
      serverConfig: {
        rendezvousServer: null,
        customRendezvousServer: null,
        relayServer: null,
        apiServer: null,
        key: null,
        hasSelfHosted: false,
      },
      allowRemoteConfigModification: true,
      verificationMethod: "use-both-passwords",
      hasPermanentPassword: true,
      enablePrivacyMode: true,
      privacyModeImpl: "privacy_mode_impl_exclude_from_capture",
      privacyModeConfigured: true,
      virtualDisplayDriverInstalled: true,
      virtualDisplayInfAvailable: true,
    },
    firewall: {
      supported: true,
      tailscaleRulePresent: true,
      tailscaleRulePort: 21118,
      strictModeActive: true,
      broadRustdeskRulesCount: 0,
      details: "Tailscale-only inbound rule active on TCP 21118 (100.64.0.0/10, fd7a:115c:a1e0::/48).",
    },
    power: {
      checked: true,
      acSleepMinutes: 0,
      acHibernateMinutes: 0,
      warning: null,
    },
    setupComplete: true,
  };

  const nowTs = Math.floor(Date.now() / 1000);
  const vault = {
    status: {
      masterProtected: true,
      unlocked: true,
      lockState: "unlocked",
      canLaunchSaved: true,
      hasCredentials: true,
      credentialCount: 2,
      deviceKeyCount: 2,
      sessionCount: 3,
      lockPolicy: {
        mode: "timeout",
        timeoutMinutes: 60,
        lockOnHide: true,
        lockOnBlur: false,
        lockOnClose: false,
        allowLaunchWhileLocked: true,
      },
    },
    credentials: [
      { id: "cred-1", nickname: "lab-admin", username: "alice", hasPassword: true, createdAt: nowTs - 86400, updatedAt: nowTs - 3600 },
      { id: "cred-2", nickname: "win-local", username: "alice", hasPassword: true, createdAt: nowTs - 86400, updatedAt: nowTs - 7200 },
    ],
    deviceKeys: [
      { id: "key-1", nickname: "gpu-node-01 ed25519", host: "100.64.0.20", username: "alice", keyPath: "~/.ssh/id_ed25519_demo", hasPassphrase: false, updatedAt: nowTs - 3600 },
      { id: "key-2", nickname: "workstation-win ed25519", host: "100.64.0.10", username: "alice", keyPath: "~/.ssh/id_ed25519_win", hasPassphrase: false, updatedAt: nowTs - 7200 },
    ],
    sessions: [
      {
        id: "sess-ssh-gpu",
        host: "100.64.0.20",
        hostname: "gpu-node-01",
        protocol: "ssh",
        port: 22,
        username: "alice",
        label: "alice@gpu-node-01",
        authType: "key",
        deviceKeyId: "key-1",
        isCustomHost: false,
        startupShell: "bash",
        osHint: "linux",
        updatedAt: nowTs - 600,
      },
      {
        id: "sess-rdp-gpu",
        host: "100.64.0.20",
        hostname: "gpu-node-01",
        protocol: "rdp",
        port: 3389,
        username: "alice",
        label: "gpu-node-01 desktop",
        authType: "password",
        credentialId: "cred-1",
        isCustomHost: false,
        osHint: "linux",
        updatedAt: nowTs - 1200,
      },
      {
        id: "sess-ssh-win",
        host: "100.64.0.10",
        hostname: "workstation-win",
        protocol: "ssh",
        port: 22,
        username: "alice",
        label: "alice@workstation-win",
        authType: "key",
        deviceKeyId: "key-2",
        isCustomHost: false,
        startupShell: "powershell",
        osHint: "windows",
        updatedAt: nowTs - 1800,
      },
    ],
  };

  function emitLocal(eventName, payload) {
    const list = eventListeners.get(eventName) || [];
    for (const item of list) {
      const fn = callbacks.get(item.handler);
      if (fn) {
        try {
          fn({ event: eventName, id: item.id, payload });
        } catch (err) {
          console.error("mock emit error", eventName, err);
        }
      }
    }
  }
  window.__DEMO_EMIT__ = emitLocal;

  function toPack(code) {
    const raw = BOOT.packs[code] || BOOT.packs["en-US"];
    const messages = {};
    for (const [k, v] of Object.entries(raw)) {
      if (k !== "_meta") messages[k] = String(v);
    }
    return {
      meta: raw._meta,
      source: "builtin",
      messages,
    };
  }

  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener(event, id) {
      const list = eventListeners.get(event);
      if (!list) return;
      const idx = list.findIndex((x) => x.id === id);
      if (idx >= 0) list.splice(idx, 1);
    },
  };

  window.__TAURI_INTERNALS__ = {
    metadata: {
      currentWindow: { label: "main" },
      currentWebview: { label: "main" },
    },
    transformCallback(cb, once = false) {
      const id = cbSeq++;
      callbacks.set(id, (data) => {
        if (once) callbacks.delete(id);
        return cb(data);
      });
      return id;
    },
    unregisterCallback(id) {
      callbacks.delete(id);
    },
    convertFileSrc(p) {
      return p;
    },
    async invoke(cmd, args = {}) {
      switch (cmd) {
        case "plugin:event|listen": {
          const id = listenerSeq++;
          const list = eventListeners.get(args.event) || [];
          list.push({ id, handler: args.handler });
          eventListeners.set(args.event, list);
          return id;
        }
        case "plugin:event|unlisten": {
          window.__TAURI_EVENT_PLUGIN_INTERNALS__.unregisterListener(args.event, args.eventId);
          return null;
        }
        case "plugin:event|emit":
        case "plugin:event|emit_to":
          emitLocal(args.event, args.payload);
          return null;
        case "reveal_main_window":
        case "focus_main_window":
          return null;
        case "get_app_config":
          return { ...cfg };
        case "save_app_config":
          Object.assign(cfg, args.cfg || {});
          return null;
        case "list_locales":
          return ["zh-CN", "en-US"].map((code) => {
            const m = BOOT.packs[code]._meta;
            return { code: m.code, name: m.name, nativeName: m.nativeName, shortCode: m.shortCode, version: m.version, source: "builtin" };
          });
        case "get_locale_pack":
          return toPack(args.code || BOOT.langCode);
        case "get_runtime_info":
          return {
            mode: "installed",
            exeDir: "C:\\\\Program Files\\\\RustDeskTailscale",
            configDir: "C:\\\\Users\\\\alice\\\\AppData\\\\Roaming\\\\RustDeskTailscale",
            localesDir: "C:\\\\Users\\\\alice\\\\AppData\\\\Roaming\\\\RustDeskTailscale\\\\locales",
            version: "0.6.3",
            os: "windows",
            arch: "x86_64",
            traySupported: true,
          };
        case "get_autostart_enabled":
          return true;
        case "get_default_download_dir":
          return "C:\\\\Users\\\\alice\\\\Downloads";
        case "detect_external_editors":
          return [
            { id: "system", label: isZh ? "系统默认程序" : "System Default", path: "" },
            { id: "vscode", label: "Visual Studio Code", path: "C:\\\\Users\\\\alice\\\\AppData\\\\Local\\\\Programs\\\\Microsoft VS Code\\\\Code.exe" },
            { id: "notepadpp", label: "Notepad++", path: "C:\\\\Program Files\\\\Notepad++\\\\notepad++.exe" },
          ];
        case "get_fast_overview":
        case "get_env_overview":
        case "refresh_peers":
          return overview;
        case "get_system_health":
          return { firewall: overview.firewall, power: overview.power };
        case "probe_peer_channels": {
          const ip = args.ip || "";
          if (ip === "100.64.0.10") return { ip, rustdeskOpen: true, rdpOpen: true, sshOpen: true };
          if (ip === "100.64.0.20") return { ip, rustdeskOpen: false, rdpOpen: true, sshOpen: true };
          if (ip === "100.64.0.30") return { ip, rustdeskOpen: true, rdpOpen: false, sshOpen: true };
          return { ip, rustdeskOpen: true, rdpOpen: false, sshOpen: false };
        }
        case "ping_peer": {
          const ip = args.ip || "";
          const latencyMap = {
            "100.64.0.10": [1.4, "198.51.100.10:41641"],
            "100.64.0.20": [2.6, "198.51.100.20:41641"],
            "100.64.0.30": [3.1, "198.51.100.30:41641"],
            "100.64.0.40": [8.4, "203.0.113.40:41641"],
          };
          const [latencyMs, endpoint] = latencyMap[ip] || [4.2, "198.51.100.1:41641"];
          return { ip, reachable: true, mode: "direct", endpoint, latencyMs, rawOutput: "pong via " + endpoint };
        }
        case "probe_tcp_endpoints":
          return {};
        case "probe_tcp_endpoints_detailed":
          return {};
        case "get_network_diagnostics":
          return {
            detectedProxies: ["Clash Verge Rev", "v2rayN"],
            detectedClients: [
              { id: "clash", label: "Clash Verge / Mihomo", matchedNames: ["clash-verge.exe", "verge-mihomo.exe"], status: "running" },
              { id: "v2rayn", label: "v2rayN", matchedNames: ["v2rayN.exe"], status: "installed" },
            ],
            yamlSnippet: [
              "tun:",
              "  route-exclude-address:",
              "    - 100.64.0.0/10",
              "    - fd7a:115c:a1e0::/48",
              "rules:",
              "  - IP-CIDR,100.64.0.0/10,DIRECT,no-resolve",
              "  - PROCESS-NAME,tailscaled.exe,DIRECT",
              "  - PROCESS-NAME,RustDesk.exe,DIRECT",
              "  - DOMAIN-SUFFIX,ts.net,DIRECT",
            ].join("\\n"),
            jsOverrideSnippet: "function main(config) {\\n  config.rules.unshift('IP-CIDR,100.64.0.0/10,DIRECT,no-resolve');\\n  return config;\\n}",
            jsMergeSnippet: "export default { 'tun': { 'route-exclude-address': ['100.64.0.0/10'] } };",
            v2raynSnippet: "direct_ips: ['100.64.0.0/10', 'fd7a:115c:a1e0::/48']",
            singboxSnippet: JSON.stringify({ route: { rules: [{ ip_cidr: ["100.64.0.0/10"], outbound: "direct" }] } }, null, 2),
          };
        case "get_tailscale_netcheck":
          return {
            available: true,
            udp: true,
            ipv4: true,
            ipv6: true,
            mappingVariesByDestIp: false,
            upnp: true,
            pmp: false,
            pcp: false,
            preferredDerpId: 12,
            preferredDerpCode: "TOK",
            preferredDerpMs: 38.4,
            captivePortal: false,
            tipCodes: [],
            error: null,
          };
        case "vault_get_snapshot":
          return vault;
        case "check_app_update":
          return {
            currentVersion: "0.6.3",
            latestVersion: "0.6.3",
            hasUpdate: false,
            isPrerelease: false,
            source: "auto",
            assetName: null,
            assetUrl: null,
            sha256sumsUrl: null,
            releaseNotes: "",
            releasePageUrl: "https://github.com/yuzhoujun/RustDeskTailscale/releases/latest",
            error: null,
          };
        case "check_companion_updates":
          return {
            tailscale: { name: "Tailscale", installed: true, currentVersion: "1.82.0", latestVersion: "1.82.0", hasUpdate: false, releasePageUrl: "", error: null },
            rustdesk: { name: "RustDesk", installed: true, currentVersion: "1.4.0", latestVersion: "1.4.0", hasUpdate: false, releasePageUrl: "", error: null },
          };
        case "get_openssh_status":
          return { supported: true, installed: true, running: true, port: 22, details: "OpenSSH Server (sshd) is running on port 22." };
        case "get_rdp_server_status":
          return { supported: true, installed: true, running: true, port: 3389, details: "Remote Desktop (TermService) is listening on port 3389." };
        case "get_user_access_status":
          return { supported: true, enabled: false, currentUser: "alice", allowedUsers: ["alice"], knownUsers: ["alice"], restrictShortcuts: true, error: null };
        case "list_local_shell_profiles":
          return [
            { id: "powershell", label: "PowerShell", program: "powershell.exe", args: [], kind: "powershell" },
            { id: "cmd", label: "CMD", program: "cmd.exe", args: [], kind: "cmd" },
            { id: "wsl-ubuntu", label: "WSL Ubuntu", program: "wsl.exe", args: ["-d", "Ubuntu"], kind: "wsl" },
          ];
        case "get_ssh_config_hint":
          return { matchedUser: "alice", matchedPort: 22, matchedKey: "~/.ssh/id_ed25519_demo", identityFiles: ["~/.ssh/id_ed25519_demo"], candidates: [], knownUsers: ["alice"] };
        case "list_local_ssh_keys":
          return ["~/.ssh/id_ed25519_demo", "~/.ssh/id_ed25519_win"];
        case "ssh_connect":
          return {
            sessionId: "ssh-demo-1",
            host: args.req?.host || "100.64.0.20",
            port: args.req?.port || 22,
            username: args.req?.username || "alice",
            sftpReady: true,
            initialCwd: "/home/alice/workspace",
          };
        case "ssh_resize":
        case "ssh_write":
        case "ssh_write_bytes":
        case "ssh_disconnect":
          return null;
        case "ssh_list_tunnels":
          return [];
        case "sftp_list_dir":
          return {
            cwd: "/home/alice/workspace",
            entries: [
              { name: "models", path: "/home/alice/workspace/models", isDir: true, isSymlink: false, size: 4096, mtime: nowTs - 600, permissions: 0o755 },
              { name: "scripts", path: "/home/alice/workspace/scripts", isDir: true, isSymlink: false, size: 4096, mtime: nowTs - 1800, permissions: 0o755 },
              { name: "README.md", path: "/home/alice/workspace/README.md", isDir: false, isSymlink: false, size: 4820, mtime: nowTs - 3600, permissions: 0o644 },
              { name: "config.yaml", path: "/home/alice/workspace/config.yaml", isDir: false, isSymlink: false, size: 1940, mtime: nowTs - 7200, permissions: 0o644 },
              { name: "docker-compose.yml", path: "/home/alice/workspace/docker-compose.yml", isDir: false, isSymlink: false, size: 2380, mtime: nowTs - 14400, permissions: 0o644 },
              { name: "metrics.json", path: "/home/alice/workspace/metrics.json", isDir: false, isSymlink: false, size: 8420, mtime: nowTs - 19200, permissions: 0o644 },
              { name: "train.py", path: "/home/alice/workspace/train.py", isDir: false, isSymlink: false, size: 16240, mtime: nowTs - 28800, permissions: 0o644 },
            ],
          };
        case "local_fs_list_roots":
          return [
            { label: "C:", path: "C:\\\\" },
            { label: "D:", path: "D:\\\\" },
          ];
        case "local_fs_list_dir":
          return {
            cwd: "D:\\\\Projects\\\\demo-ml",
            parent: "D:\\\\Projects",
            entries: [
              { name: "checkpoints", path: "D:\\\\Projects\\\\demo-ml\\\\checkpoints", isDir: true, size: 0, mtime: nowTs - 900 },
              { name: "datasets", path: "D:\\\\Projects\\\\demo-ml\\\\datasets", isDir: true, size: 0, mtime: nowTs - 5400 },
              { name: "config.yaml", path: "D:\\\\Projects\\\\demo-ml\\\\config.yaml", isDir: false, size: 1940, mtime: nowTs - 3000 },
              { name: "deploy.ps1", path: "D:\\\\Projects\\\\demo-ml\\\\deploy.ps1", isDir: false, size: 3210, mtime: nowTs - 8400 },
              { name: "README.md", path: "D:\\\\Projects\\\\demo-ml\\\\README.md", isDir: false, size: 4820, mtime: nowTs - 12000 },
              { name: "weights.safetensors", path: "D:\\\\Projects\\\\demo-ml\\\\weights.safetensors", isDir: false, size: 428657868, mtime: nowTs - 3600 },
            ],
          };
        case "list_terminal_windows":
          return [];
        default:
          return null;
      }
    },
  };
})();
`;
}

function toB64(str) {
  return Buffer.from(str, "utf8").toString("base64");
}

function buildDemoTerminalAnsi(isZh) {
  const banner = isZh
    ? "\x1b[1;36m============================================================\x1b[0m\r\n" +
      "\x1b[1;32m  gpu-node-01\x1b[0m · Ubuntu 24.04.1 LTS (Tailscale Direct 2.6 ms)\r\n" +
      "\x1b[1;36m============================================================\x1b[0m\r\n"
    : "\x1b[1;36m============================================================\x1b[0m\r\n" +
      "\x1b[1;32m  gpu-node-01\x1b[0m · Ubuntu 24.04.1 LTS (Tailscale Direct 2.6 ms)\r\n" +
      "\x1b[1;36m============================================================\x1b[0m\r\n";
  return (
    banner +
    "Last login: Sat Dec 27 15:12:04 2026 from 100.64.0.1\r\n\r\n" +
    "\x1b[1;32malice@gpu-node-01\x1b[0m:\x1b[1;34m~/workspace\x1b[0m$ ls -lh\r\n" +
    "total 44K\r\n" +
    "drwxr-xr-x 2 alice alice 4.0K Dec 27 15:02 \x1b[1;34mmodels\x1b[0m\r\n" +
    "drwxr-xr-x 2 alice alice 4.0K Dec 27 14:42 \x1b[1;34mscripts\x1b[0m\r\n" +
    "-rw-r--r-- 1 alice alice 1.9K Dec 27 13:12 config.yaml\r\n" +
    "-rw-r--r-- 1 alice alice 2.3K Dec 27 11:12 docker-compose.yml\r\n" +
    "-rw-r--r-- 1 alice alice 8.2K Dec 27 09:52 metrics.json\r\n" +
    "-rw-r--r-- 1 alice alice 4.7K Dec 27 14:12 README.md\r\n" +
    "-rw-r--r-- 1 alice alice  16K Dec 27 07:12 \x1b[1;32mtrain.py\x1b[0m\r\n\r\n" +
    "\x1b[1;32malice@gpu-node-01\x1b[0m:\x1b[1;34m~/workspace\x1b[0m$ tailscale status --self\r\n" +
    "100.64.0.20   gpu-node-01       alice@  linux   active; direct 198.51.100.20:41641\r\n\r\n" +
    "\x1b[1;32malice@gpu-node-01\x1b[0m:\x1b[1;34m~/workspace\x1b[0m$ nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total --format=csv\r\n" +
    "name, utilization.gpu [%], memory.used [MiB], memory.total [MiB]\r\n" +
    "\x1b[36mNVIDIA RTX 4090\x1b[0m, 42 %, 11240 MiB, 24564 MiB\r\n\r\n" +
    "\x1b[1;32malice@gpu-node-01\x1b[0m:\x1b[1;34m~/workspace\x1b[0m$ "
  );
}

async function saveShot(cdp, filename) {
  await cdp.eval(`(() => {
    const stack = document.getElementById("notif-stack");
    if (stack) stack.innerHTML = "";
  })()`);
  await sleep(80);
  const { data } = await cdp.send("Page.captureScreenshot", {
    format: "webp",
    quality: 90,
    fromSurface: true,
  });
  const dest = path.join(OUT_DIR, filename);
  fs.writeFileSync(dest, Buffer.from(data, "base64"));
  const kb = (fs.statSync(dest).size / 1024).toFixed(1);
  console.log(`  saved ${filename} (${kb} KB)`);
}

async function runCombo(cdp, lang, theme) {
  const isZh = lang.code === "zh-CN";
  const label = `${lang.short}-${theme}`;
  console.log(`\nCapturing combo: ${label}`);

  // Fresh target context per combo so mocks start clean.
  const initScript = buildMockInitScript(lang.code, theme, LOCALE_PACKS);
  const { identifier } = await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
    source: initScript,
  });

  try {
    await cdp.send("Page.navigate", { url: `http://127.0.0.1:${VITE_PORT}/` });
    await sleep(1600);

    // 1. Dashboard
    await saveShot(cdp, `dashboard-${label}.webp`);

    // 2. Terminal + SSH + SFTP + Monitor
    await cdp.eval(`document.querySelector('[data-nav="terminal"]')?.click();`);
    await sleep(600);
    await cdp.eval(`(() => {
      const firstToggle = document.querySelector('[data-home-toggle]');
      if (firstToggle) firstToggle.click();
    })()`);
    await sleep(300);
    await cdp.eval(`(() => {
      const launchBtn = document.querySelector('[data-home-launch-sess="sess-ssh-gpu"]');
      if (launchBtn) launchBtn.click();
    })()`);
    await sleep(900);
    const ansiB64 = toB64(buildDemoTerminalAnsi(isZh));
    await cdp.eval(`(() => {
      window.__DEMO_EMIT__("ssh-output", { sessionId: "ssh-demo-1", dataB64: ${JSON.stringify(ansiB64)} });
      window.__DEMO_EMIT__("ssh-metrics", {
        sessionId: "ssh-demo-1",
        hostname: "gpu-node-01",
        cpuPct: 24.3,
        memUsedGb: 18.4,
        memTotalGb: 64.0,
        netRxMbps: 12.8,
        netTxMbps: 3.2,
        uptime: "14d 6h",
        users: "alice (x2)",
        disks: [
          { mount: "/", usedPct: 42 },
          { mount: "/data", usedPct: 68 }
        ]
      });
    })()`);
    await sleep(400);
    await cdp.eval(`(() => {
      const sftpPane = document.getElementById("term-sftp-pane");
      if (sftpPane && sftpPane.classList.contains("hidden")) {
        document.getElementById("term-btn-sftp")?.click();
      }
      window.dispatchEvent(new Event("resize"));
    })()`);
    await sleep(400);
    await saveShot(cdp, `terminal-${label}.webp`);

    // 3. Dual-Pane File Transfer
    await cdp.eval(`document.querySelector('[data-nav="transfer"]')?.click();`);
    await sleep(900);
    await cdp.eval(`(() => {
      const btn = document.querySelector('[data-ft-host][data-ft-proto="sftp"]');
      if (btn) btn.click();
    })()`);
    await sleep(700);
    await cdp.eval(`
      window.__DEMO_EMIT__("transfer-progress", {
        id: "xf-1",
        sessionId: "ssh-demo-1",
        direction: "download",
        filename: "metrics.json",
        localPath: "D:\\\\Projects\\\\demo-ml\\\\metrics.json",
        remotePath: "/home/alice/workspace/metrics.json",
        isDir: false,
        transferredBytes: 8420,
        totalBytes: 8420,
        speedBps: 2105000,
        status: "done",
        error: null
      });
      window.__DEMO_EMIT__("transfer-progress", {
        id: "xf-2",
        sessionId: "ssh-demo-1",
        direction: "upload",
        filename: "docker-compose.yml",
        localPath: "D:\\\\Projects\\\\demo-ml\\\\docker-compose.yml",
        remotePath: "/home/alice/workspace/docker-compose.yml",
        isDir: false,
        transferredBytes: 2380,
        totalBytes: 2380,
        speedBps: 1450000,
        status: "done",
        error: null
      });
      window.__DEMO_EMIT__("transfer-progress", {
        id: "xf-3",
        sessionId: "ssh-demo-1",
        direction: "upload",
        filename: "weights.safetensors",
        localPath: "D:\\\\Projects\\\\demo-ml\\\\weights.safetensors",
        remotePath: "/home/alice/workspace/models/weights.safetensors",
        isDir: false,
        transferredBytes: 274341035,
        totalBytes: 428657868,
        speedBps: 29779558,
        status: "running",
        error: null
      });
    `);
    await sleep(600);
    await saveShot(cdp, `transfer-${label}.webp`);

    // 4. Network Diagnostics
    await cdp.eval(`document.querySelector('[data-nav="diagnostics"]')?.click();`);
    await sleep(900);
    await saveShot(cdp, `diagnostics-${label}.webp`);

    // 5. Settings -> Environment (Privacy Mode 1/2 parallel badges)
    await cdp.eval(`document.querySelector('[data-nav="settings"]')?.click();`);
    await sleep(400);
    await cdp.eval(`document.querySelector('[data-settings-sec="environment"]')?.click();`);
    await sleep(700);
    await saveShot(cdp, `settings-${label}.webp`);
  } finally {
    await cdp.send("Page.removeScriptToEvaluateOnNewDocument", { identifier }).catch(() => {});
  }
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const browserBin = findBrowserExecutable();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rdts-shot-"));

  console.log("Starting Vite dev server...");
  const viteBin = path.join(ROOT, "node_modules", "vite", "bin", "vite.js");
  const viteProc = spawn(
    process.execPath,
    [viteBin, "--host", "127.0.0.1", "--port", String(VITE_PORT), "--strictPort"],
    { cwd: ROOT, stdio: "ignore" }
  );

  let browserProc = null;
  let cdp = null;
  try {
    await waitForHttp(`http://127.0.0.1:${VITE_PORT}/`, 20000);
    console.log(`Launching headless browser: ${browserBin}`);
    // Check whether Edge's built-in translator icon appears; disable extensions & translate
    browserProc = spawn(
      browserBin,
      [
        "--headless=new",
        "--disable-gpu-sandbox",
        "--disable-extensions",
        "--disable-features=Translate,msEdgeTranslate,msEdgeSidebarV2",
        "--no-first-run",
        "--no-default-browser-check",
        `--remote-debugging-port=${CDP_PORT}`,
        `--user-data-dir=${userDataDir}`,
        `--window-size=${VIEWPORT.width},${VIEWPORT.height}`,
        "about:blank",
      ],
      { stdio: "ignore" }
    );

    const targetsResp = await waitForHttp(`http://127.0.0.1:${CDP_PORT}/json/list`, 15000);
    const targets = await targetsResp.json();
    const pageTarget = targets.find((t) => t.type === "page") || targets[0];
    if (!pageTarget?.webSocketDebuggerUrl) {
      throw new Error("Could not locate CDP page target.");
    }

    cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Emulation.setDeviceMetricsOverride", VIEWPORT);

    const combos = [
      { lang: { code: "zh-CN", short: "zh" }, theme: "dark" },
      { lang: { code: "zh-CN", short: "zh" }, theme: "light" },
      { lang: { code: "en-US", short: "en" }, theme: "dark" },
      { lang: { code: "en-US", short: "en" }, theme: "light" },
    ];
    for (const c of combos) {
      await runCombo(cdp, c.lang, c.theme);
    }
    console.log("\nAll 20 screenshots saved to docs/assets/screenshots/");
  } finally {
    cdp?.close();
    killTree(browserProc);
    killTree(viteProc);
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup error
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
