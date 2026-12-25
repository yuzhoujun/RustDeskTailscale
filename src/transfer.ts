import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { t } from "./i18n";
import type {
  ActiveSshSessionSummary,
  LocalFsEntry,
  LocalFsListResult,
  LocalFsRoot,
  PeerInfo,
  PeerProbeResult,
  PingResult,
  SavedSession,
  SftpEntry,
  SftpListResult,
  TcpEndpointProbeResult,
  TransferDefaultPref,
  TransferProgressEvent,
} from "./types";

export interface TransferCallbacks {
  showToast: (text: string, isError?: boolean) => void;
  getActiveSshSessions: () => ActiveSshSessionSummary[];
  getPeers: () => PeerInfo[];
  getPeerPorts: (hostname: string) => { rustdesk: number; rdp: number; ssh: number };
  getPeerProbe: (ip: string) => PeerProbeResult | undefined;
  getEndpointProbe: (host: string, port: number) => TcpEndpointProbeResult | undefined;
  getSavedSessions: () => SavedSession[];
  getHostDisplayName: (key: string, fallback: string) => string;
  isPeerHeadless: (hostname: string) => boolean;
  getTransferDefault: (hostKey: string) => TransferDefaultPref | undefined;
  setTransferDefault: (hostKey: string, pref: TransferDefaultPref | null) => Promise<void>;
  connectSavedSshForTransfer: (session: SavedSession) => Promise<string | null>;
  openConnectForTransfer: (prefill?: {
    hostname?: string;
    ip?: string;
    port?: number;
    username?: string;
    isCustomHost?: boolean;
  }) => void;
  openRustDeskTransfer: (ip: string, port: number) => void;
  onActiveTransferCountChange: (count: number) => void;
  getModalRoot: () => HTMLElement | null;
}

const FT_ICONS = {
  up: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5"/><polyline points="5 12 12 5 19 12"/></svg>`,
  home: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5L12 3l9 7.5"/><path d="M5 9.5V20h14V9.5"/></svg>`,
  refresh: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><polyline points="21 3 21 8 16 8"/></svg>`,
  mkdir: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/><line x1="12" y1="11" x2="12" y2="17"/><line x1="9" y1="14" x2="15" y2="14"/></svg>`,
  folderOpen: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>`,
  eye: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>`,
  eyeOff: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.94 10.94 0 0 1 12 19c-7 0-11-7-11-7a21.77 21.77 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a21.77 21.77 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>`,
  file: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>`,
  send: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>`,
  recv: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg>`,
  rename: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>`,
  edit: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>`,
  trash: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>`,
  pause: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>`,
  play: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="5 3 19 12 5 21 5 3"/></svg>`,
  close: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`,
};

interface TransferItem {
  path: string;
  name: string;
  isDir: boolean;
}

interface TransferCandidate {
  key: string;
  protocol: "sftp" | "rustdesk";
  kind: "active_ssh" | "saved_ssh" | "ts_ssh" | "net_ssh" | "rustdesk";
  isTailscale: boolean;
  host: string;
  port: number;
  hostname: string;
  username?: string;
  label: string;
  activeSessionId?: string;
  savedSession?: SavedSession;
}

interface MergedTransferHost {
  hostKey: string;
  displayName: string;
  isTailscale: boolean;
  isHeadless: boolean;
  tailscaleIp?: string;
  tailscaleIpv6?: string | null;
  addressPills: Array<{ tag: "TS" | "NET"; text: string }>;
  sftpCandidates: TransferCandidate[];
  rustdeskCandidates: TransferCandidate[];
}

let mountEl: HTMLElement | null = null;
let cbs: TransferCallbacks | null = null;
let initialized = false;
let isVisible = false;
let userDetached = false;

let localRoots: LocalFsRoot[] = [];
let localCwd = "";
let localParent: string | null = null;
let localEntries: LocalFsEntry[] = [];
const localSelected = new Set<string>();
let localLastSelected: string | null = null;
let localShowHidden = false;
let localLoading = false;

let activeSessionId: string | null = null;
let remoteHome = "";
let remoteCwd = "";
let remoteEntries: SftpEntry[] = [];
const remoteSelected = new Set<string>();
let remoteLastSelected: string | null = null;
let remoteShowHidden = false;
let remoteLoading = false;
let localSortKey: "name" | "size" | "mtime" = "name";
let localSortAsc = true;
let remoteSortKey: "name" | "size" | "mtime" = "name";
let remoteSortAsc = true;

function sortFtEntries<T extends { name: string; isDir: boolean; size: number; mtime: number | null }>(
  list: T[],
  key: "name" | "size" | "mtime",
  asc: boolean
): T[] {
  return [...list].sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    let cmp = 0;
    if (key === "size") cmp = a.size - b.size;
    else if (key === "mtime") cmp = (a.mtime ?? 0) - (b.mtime ?? 0);
    if (cmp === 0) cmp = a.name.toLowerCase().localeCompare(b.name.toLowerCase());
    return asc ? cmp : -cmp;
  });
}

const transfers = new Map<string, TransferProgressEvent>();

function esc(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatSpeed(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return "";
  return `${formatSize(bps)}/s`;
}

function formatMtime(mtime: number | null): string {
  if (!mtime) return "";
  const d = new Date(mtime * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function isWindowsPath(p: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(p) || /^\/[a-zA-Z]:[\\/]/.test(p) || p.includes("\\");
}

function isTailscaleIp(host: string): boolean {
  const h = host.trim();
  if (h.toLowerCase().startsWith("fd7a:115c:a1e0:")) return true;
  const parts = h.split(".");
  if (parts.length !== 4) return false;
  const a = Number(parts[0]);
  const b = Number(parts[1]);
  return Number.isInteger(a) && Number.isInteger(b) && a === 100 && b >= 64 && b <= 127;
}

function formatRemoteDisplayPath(p: string): string {
  const m = p.match(/^\/([a-zA-Z]:)(?:\/(.*))?$/);
  if (m) {
    const rest = (m[2] ?? "").replace(/\//g, "\\");
    return rest ? `${m[1]}\\${rest}` : `${m[1]}\\`;
  }
  return p;
}

function toRemoteRequestPath(input: string): string {
  const tRaw = input.trim();
  const win = tRaw.match(/^([a-zA-Z]:)(?:[\\/](.*))?$/);
  if (win) {
    const rest = (win[2] ?? "").replace(/\\/g, "/");
    return rest ? `/${win[1]}/${rest}` : `/${win[1]}/`;
  }
  return tRaw;
}

function joinLocalPath(dir: string, name: string): string {
  const sep = dir.includes("\\") ? "\\" : "/";
  const cleanDir = dir.endsWith(sep) ? dir.slice(0, -1) : dir;
  return `${cleanDir}${sep}${name}`;
}

function joinRemotePath(dir: string, name: string): string {
  const reqDir = toRemoteRequestPath(dir);
  if (reqDir === "/" || !reqDir) return `/${name}`;
  return `${reqDir.replace(/\/+$/, "")}/${name}`;
}

function remoteParentDir(p: string): string {
  const req = toRemoteRequestPath(p);
  const win = req.match(/^\/([a-zA-Z]:)\/?(.*)$/);
  if (win) {
    const rest = win[2].replace(/\/+$/, "");
    if (!rest) return `/${win[1]}/`;
    const idx = rest.lastIndexOf("/");
    return idx < 0 ? `/${win[1]}/` : `/${win[1]}/${rest.slice(0, idx)}`;
  }
  const clean = req.replace(/\/+$/, "");
  const idx = clean.lastIndexOf("/");
  if (idx <= 0) return "/";
  return clean.slice(0, idx);
}

function splitNameExt(name: string): { stem: string; ext: string } {
  const idx = name.lastIndexOf(".");
  if (idx <= 0) return { stem: name, ext: "" };
  return { stem: name.slice(0, idx), ext: name.slice(idx) };
}

function closeFtContextMenu() {
  document.querySelector("#ft-ctx-menu")?.remove();
}

function notifyActiveCount() {
  let count = 0;
  transfers.forEach((ev) => {
    if (ev.status === "running" || ev.status === "paused") count++;
  });
  cbs?.onActiveTransferCountChange(count);
}

function buildMergedTransferHosts(): MergedTransferHost[] {
  const peers = cbs?.getPeers().filter((p) => p.online) ?? [];
  const saved = cbs?.getSavedSessions() ?? [];
  const activeSsh = cbs?.getActiveSshSessions() ?? [];

  const result: MergedTransferHost[] = [];
  const peerKeys = new Set<string>();

  for (const p of peers) {
    peerKeys.add(p.hostname);
    const ports = cbs?.getPeerPorts(p.hostname) ?? { rustdesk: 21118, rdp: 3389, ssh: 22 };
    const probe = cbs?.getPeerProbe(p.tailscaleIp);
    const displayName = cbs?.getHostDisplayName(p.hostname, p.hostname) ?? p.hostname;

    const pills: Array<{ tag: "TS" | "NET"; text: string }> = [
      { tag: "TS", text: p.tailscaleIp },
    ];
    const netHostsSeen = new Set<string>();

    const sftpCandidates: TransferCandidate[] = [];
    const rustdeskCandidates: TransferCandidate[] = [];
    const sftpSeen = new Set<string>();
    const rdSeen = new Set<string>();

    const linkedSessions = saved.filter(
      (s) =>
        s.linkedHost === p.hostname ||
        s.hostname === p.hostname ||
        s.host === p.tailscaleIp
    );

    // Active SSH sessions first
    for (const act of activeSsh) {
      if (
        act.hostname === p.hostname ||
        act.host === p.tailscaleIp ||
        linkedSessions.some((ls) => ls.host === act.host && ls.port === act.port)
      ) {
        const isTs = isTailscaleIp(act.host);
        if (!isTs && !netHostsSeen.has(act.host)) {
          netHostsSeen.add(act.host);
          pills.push({ tag: "NET", text: act.host });
        }
        const key = `active:${act.id}`;
        if (!sftpSeen.has(key)) {
          sftpSeen.add(key);
          sftpCandidates.push({
            key,
            protocol: "sftp",
            kind: "active_ssh",
            isTailscale: isTs,
            host: act.host,
            port: act.port,
            hostname: p.hostname,
            username: act.username,
            label: `${act.username}@${act.host}:${act.port}`,
            activeSessionId: act.id,
          });
        }
      }
    }

    // Saved SSH & Direct sessions
    for (const s of linkedSessions) {
      const h = (s.host || "").trim();
      if (!h) continue;
      const isTs = isTailscaleIp(h);
      if (!isTs && !netHostsSeen.has(h)) {
        netHostsSeen.add(h);
        pills.push({ tag: "NET", text: h });
      }
      if (s.protocol === "ssh") {
        const epKey = `ssh:${h}:${s.port}:${s.username || ""}`;
        if (!sftpSeen.has(epKey)) {
          sftpSeen.add(epKey);
          sftpCandidates.push({
            key: `saved:${s.id}`,
            protocol: "sftp",
            kind: s.username ? "saved_ssh" : isTs ? "ts_ssh" : "net_ssh",
            isTailscale: isTs,
            host: h,
            port: s.port,
            hostname: p.hostname,
            username: s.username || undefined,
            label: s.username ? `${s.username}@${h}:${s.port}` : `${h}:${s.port}`,
            savedSession: s.username ? s : undefined,
          });
        }
      } else if (s.protocol === "direct") {
        const key = `rd:${h}:${s.port}`;
        if (!rdSeen.has(key)) {
          rdSeen.add(key);
          rustdeskCandidates.push({
            key,
            protocol: "rustdesk",
            kind: "rustdesk",
            isTailscale: isTs,
            host: h,
            port: s.port,
            hostname: p.hostname,
            label: `${h}:${s.port}`,
          });
        }
      }
    }

    // Peer default TS SSH endpoint if open
    if (probe?.sshOpen === true) {
      const hasTsSsh = sftpCandidates.some((c) => c.host === p.tailscaleIp && c.port === ports.ssh);
      if (!hasTsSsh) {
        sftpCandidates.push({
          key: `ts_ssh:${p.tailscaleIp}:${ports.ssh}`,
          protocol: "sftp",
          kind: "ts_ssh",
          isTailscale: true,
          host: p.tailscaleIp,
          port: ports.ssh,
          hostname: p.hostname,
          label: `${p.tailscaleIp}:${ports.ssh}`,
        });
      }
    }

    // Peer default TS RustDesk endpoint if open (or unprobed)
    if (probe ? probe.rustdeskOpen : true) {
      const key = `rd:${p.tailscaleIp}:${ports.rustdesk}`;
      if (!rdSeen.has(key)) {
        rdSeen.add(key);
        rustdeskCandidates.unshift({
          key,
          protocol: "rustdesk",
          kind: "rustdesk",
          isTailscale: true,
          host: p.tailscaleIp,
          port: ports.rustdesk,
          hostname: p.hostname,
          label: `${p.tailscaleIp}:${ports.rustdesk}`,
        });
      }
    }

    if (sftpCandidates.length === 0 && rustdeskCandidates.length === 0) continue;

    result.push({
      hostKey: p.hostname,
      displayName,
      isTailscale: true,
      isHeadless: !!cbs?.isPeerHeadless(p.hostname),
      tailscaleIp: p.tailscaleIp,
      tailscaleIpv6: p.ipv6,
      addressPills: pills,
      sftpCandidates,
      rustdeskCandidates,
    });
  }

  // Standalone custom hosts (not linked to any online peer)
  const customGroups = new Map<string, MergedTransferHost>();
  for (const s of saved) {
    if (!s.isCustomHost) continue;
    if (s.linkedHost && peerKeys.has(s.linkedHost)) continue;
    if (s.protocol !== "ssh" && s.protocol !== "direct") continue;
    const h = (s.host || "").trim();
    if (!h) continue;
    const groupKey = s.linkedHost || s.hostname || h;
    if (peerKeys.has(groupKey)) continue;

    let entry = customGroups.get(groupKey);
    if (!entry) {
      const disp = cbs?.getHostDisplayName(groupKey, s.hostname || s.label || h) ?? (s.hostname || h);
      entry = {
        hostKey: groupKey,
        displayName: disp,
        isTailscale: isTailscaleIp(h),
        isHeadless: false,
        addressPills: [],
        sftpCandidates: [],
        rustdeskCandidates: [],
      };
      customGroups.set(groupKey, entry);
    }
    const tag: "TS" | "NET" = isTailscaleIp(h) ? "TS" : "NET";
    if (!entry.addressPills.some((p) => p.text === h)) {
      entry.addressPills.push({ tag, text: h });
    }
    if (s.protocol === "ssh") {
      // Check active SSH session match
      const activeMatch = activeSsh.find(
        (act) => act.host === h && act.port === s.port && (!s.username || act.username === s.username)
      );
      if (activeMatch && !entry.sftpCandidates.some((c) => c.activeSessionId === activeMatch.id)) {
        entry.sftpCandidates.unshift({
          key: `active:${activeMatch.id}`,
          protocol: "sftp",
          kind: "active_ssh",
          isTailscale: tag === "TS",
          host: h,
          port: s.port,
          hostname: entry.displayName,
          username: activeMatch.username,
          label: `${activeMatch.username}@${h}:${s.port}`,
          activeSessionId: activeMatch.id,
        });
      }
      if (!entry.sftpCandidates.some((c) => c.key === `saved:${s.id}`)) {
        entry.sftpCandidates.push({
          key: `saved:${s.id}`,
          protocol: "sftp",
          kind: s.username ? "saved_ssh" : "net_ssh",
          isTailscale: tag === "TS",
          host: h,
          port: s.port,
          hostname: entry.displayName,
          username: s.username || undefined,
          label: s.username ? `${s.username}@${h}:${s.port}` : `${h}:${s.port}`,
          savedSession: s.username ? s : undefined,
        });
      }
    } else if (s.protocol === "direct") {
      const key = `rd:${h}:${s.port}`;
      if (!entry.rustdeskCandidates.some((c) => c.key === key)) {
        entry.rustdeskCandidates.push({
          key,
          protocol: "rustdesk",
          kind: "rustdesk",
          isTailscale: tag === "TS",
          host: h,
          port: s.port,
          hostname: entry.displayName,
          label: `${h}:${s.port}`,
        });
      }
    }
  }

  for (const g of customGroups.values()) {
    if (g.sftpCandidates.length > 0 || g.rustdeskCandidates.length > 0) {
      result.push(g);
    }
  }

  return result;
}

function matchDefaultCandidate(
  host: MergedTransferHost,
  pref: TransferDefaultPref | undefined,
  protocolFilter?: "sftp" | "rustdesk"
): TransferCandidate | null {
  if (!pref) return null;
  if (protocolFilter && pref.protocol !== protocolFilter) return null;
  const pool = pref.protocol === "rustdesk" ? host.rustdeskCandidates : host.sftpCandidates;
  if (pref.savedSessionId) {
    const bySaved = pool.find((c) => c.savedSession?.id === pref.savedSessionId);
    if (bySaved) return bySaved;
  }
  const exact = pool.find(
    (c) =>
      c.host === pref.host &&
      c.port === pref.port &&
      (!pref.username || !c.username || c.username === pref.username)
  );
  return exact ?? null;
}

async function executeCandidate(cand: TransferCandidate) {
  userDetached = false;
  if (cand.protocol === "rustdesk") {
    cbs?.openRustDeskTransfer(cand.host, cand.port);
    return;
  }
  if (cand.kind === "active_ssh" && cand.activeSessionId) {
    await syncRemoteSessions(cand.activeSessionId);
    return;
  }
  if (cand.kind === "saved_ssh" && cand.savedSession) {
    const sid = await cbs?.connectSavedSshForTransfer(cand.savedSession);
    if (sid) {
      await syncRemoteSessions(sid);
      return;
    }
    cbs?.openConnectForTransfer({
      ip: cand.host,
      hostname: cand.hostname,
      port: cand.port,
      username: cand.username,
      isCustomHost: !cand.isTailscale,
    });
    return;
  }
  cbs?.openConnectForTransfer({
    ip: cand.host,
    hostname: cand.hostname,
    port: cand.port,
    username: cand.username,
    isCustomHost: !cand.isTailscale,
  });
}

async function handleHostProtocolClick(host: MergedTransferHost, protocol: "sftp" | "rustdesk") {
  const pool = protocol === "sftp" ? host.sftpCandidates : host.rustdeskCandidates;
  if (pool.length === 0) return;

  const pref = cbs?.getTransferDefault(host.hostKey);
  const matchedDefault = matchDefaultCandidate(host, pref, protocol);
  if (matchedDefault) {
    await executeCandidate(matchedDefault);
    return;
  }
  if (pool.length === 1) {
    await executeCandidate(pool[0]);
    return;
  }
  openChannelPickerModal(host, protocol);
}

function renderHostRowHtml(h: MergedTransferHost, ctx: "empty" | "modal"): string {
  const pref = cbs?.getTransferDefault(h.hostKey);
  const pills = h.addressPills
    .map(
      (p) => `<span class="home-addr-pill mono">${esc(p.tag)} ${esc(p.text)}</span>`
    )
    .join("");
  const defTag = pref
    ? `<span class="badge badge-muted ft-default-tag">${esc(t("ft.picker_default_tag"))}: ${esc(
        pref.protocol === "rustdesk" ? "RustDesk" : "SFTP"
      )} · ${esc(isTailscaleIp(pref.host) ? "TS" : "NET")}</span>`
    : "";
  const attr = ctx === "modal" ? "data-ftm-host" : "data-ft-host";
  return `
    <div class="ft-empty-row">
      <div class="ft-host-main">
        <div class="ft-host-title">
          <strong>${esc(h.displayName)}</strong>
          ${defTag}
        </div>
        <div class="ft-host-pills">${pills}</div>
      </div>
      <div class="toolbar ft-host-actions">
        ${
          h.sftpCandidates.length > 0
            ? `<button type="button" class="btn btn-sm btn-primary" ${attr}="${esc(h.hostKey)}" data-ft-proto="sftp">${esc(t("ft.btn_sftp"))}</button>`
            : ""
        }
        ${
          h.rustdeskCandidates.length > 0
            ? `<button type="button" class="btn btn-sm ${h.isHeadless ? "btn-warn-outline" : "btn-primary"}" ${attr}="${esc(h.hostKey)}" data-ft-proto="rustdesk" ${h.isHeadless ? `title="${esc(t("ft.rd_headless_tip"))}"` : ""}>${esc(t("ft.btn_rustdesk"))}</button>`
            : ""
        }
        <button type="button" class="icon-btn icon-btn-bordered" data-ft-edit-host="${esc(h.hostKey)}" data-ft-edit-ctx="${ctx}" title="${esc(t("ft.btn_edit_channel"))}">${FT_ICONS.edit}</button>
      </div>
    </div>
  `;
}

function openChannelPickerModal(host: MergedTransferHost, initialProto?: "sftp" | "rustdesk") {
  const root = cbs?.getModalRoot() ?? document.body;
  root.querySelector("#ft-picker-backdrop")?.remove();

  const existingPref = cbs?.getTransferDefault(host.hostKey);
  const availProtos: Array<"sftp" | "rustdesk"> = [];
  if (host.sftpCandidates.length > 0) availProtos.push("sftp");
  if (host.rustdeskCandidates.length > 0) availProtos.push("rustdesk");
  if (availProtos.length === 0) {
    cbs?.showToast(t("ft.picker_no_candidates"), true);
    return;
  }

  let activeProto: "sftp" | "rustdesk" =
    initialProto && availProtos.includes(initialProto)
      ? initialProto
      : existingPref && availProtos.includes(existingPref.protocol as "sftp" | "rustdesk")
      ? (existingPref.protocol as "sftp" | "rustdesk")
      : availProtos[0];

  let selectedKey = "";
  let testing = false;
  const latResults = new Map<string, { text: string; cls: string }>();

  const pickDefaultSelection = () => {
    const pool = activeProto === "sftp" ? host.sftpCandidates : host.rustdeskCandidates;
    const matched = matchDefaultCandidate(host, existingPref, activeProto);
    selectedKey = matched?.key ?? pool[0]?.key ?? "";
  };
  pickDefaultSelection();

  const wrap = document.createElement("div");
  wrap.id = "ft-picker-backdrop";
  wrap.className = "modal-backdrop";

  const seedCachedLatencies = () => {
    const allCands = [...host.sftpCandidates, ...host.rustdeskCandidates];
    for (const c of allCands) {
      const cached = cbs?.getEndpointProbe(c.host, c.port);
      if (cached) {
        if (cached.open) {
          latResults.set(c.key, {
            text: cached.latencyMs != null ? `${cached.latencyMs}ms ✓` : "✓",
            cls: "badge-ok",
          });
        } else {
          latResults.set(c.key, { text: t("ft.picker_unreachable"), cls: "badge-err" });
        }
      }
    }
  };
  seedCachedLatencies();

  const renderPicker = () => {
    const pool = activeProto === "sftp" ? host.sftpCandidates : host.rustdeskCandidates;
    const tabsHtml =
      availProtos.length > 1
        ? `<div class="ft-picker-tabs">
            ${availProtos
              .map(
                (p) =>
                  `<button type="button" class="btn btn-sm ${activeProto === p ? "btn-primary" : ""}" data-pk-proto="${p}">${esc(
                    p === "sftp" ? t("ft.btn_sftp") : t("ft.btn_rustdesk")
                  )}</button>`
              )
              .join("")}
          </div>`
        : "";

    const rowsHtml = pool
      .map((c) => {
        const lat = latResults.get(c.key);
        const latHtml = testing && !lat
          ? `<span class="badge badge-muted ft-lat-pill"><span class="spinner"></span> ${esc(t("ft.picker_testing"))}</span>`
          : lat
          ? `<span class="badge ${lat.cls} ft-lat-pill mono">${esc(lat.text)}</span>`
          : `<span class="badge badge-muted ft-lat-pill mono">—</span>`;
        const isDef = matchDefaultCandidate(host, existingPref, activeProto)?.key === c.key;
        const chanTag = c.isTailscale ? "TS" : "NET";
        return `
          <label class="ft-picker-card ${selectedKey === c.key ? "selected" : ""}">
            <input type="radio" name="ft-picker-cand" value="${esc(c.key)}" ${selectedKey === c.key ? "checked" : ""} />
            <div class="ft-picker-card-main">
              <div class="ft-picker-card-top">
                <span class="badge badge-muted mono" style="font-size:10px">${chanTag}</span>
                <strong class="mono" style="font-size:12.5px">${esc(c.label)}</strong>
                ${c.protocol === "rustdesk" && host.isHeadless ? `<span class="headless-chip" title="${esc(t("ft.rd_headless_tip"))}">${esc(t("dashboard.headless_badge"))}</span>` : ""}
                ${c.kind === "active_ssh" ? `<span class="badge badge-ok" style="font-size:10px">${esc(t("ft.picker_active_tag"))}</span>` : ""}
                ${isDef ? `<span class="badge badge-muted" style="font-size:10px">${esc(t("ft.picker_default_tag"))}</span>` : ""}
              </div>
            </div>
            ${latHtml}
          </label>
        `;
      })
      .join("");

    const defaultChecked =
      !!existingPref &&
      matchDefaultCandidate(host, existingPref, activeProto)?.key === selectedKey;

    wrap.innerHTML = `
      <div class="modal-dialog" style="width:min(520px,calc(100vw - 32px))">
        <div class="modal-head">
          <div>
            <h3 class="modal-title">${esc(t("ft.picker_title"))} — ${esc(host.displayName)}</h3>
          </div>
          <button type="button" class="icon-btn" data-pk-close>×</button>
        </div>
        <div class="modal-body" style="gap:10px">
          <div class="toolbar" style="justify-content:space-between">
            ${tabsHtml || "<div></div>"}
            <button type="button" class="btn btn-sm" id="ft-pk-retest" ${testing ? "disabled" : ""}>${
              testing ? `<span class="spinner"></span> ${esc(t("ft.picker_testing"))}` : esc(t("ft.picker_retest"))
            }</button>
          </div>
          <div class="ft-picker-list">${rowsHtml}</div>
          <label class="check-row" style="font-size:12.5px">
            <input type="checkbox" id="ft-pk-default" ${defaultChecked ? "checked" : ""} />
            <span>${esc(t("ft.picker_set_default"))}</span>
          </label>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn" data-pk-close>${esc(t("term.btn_cancel"))}</button>
          <button type="button" class="btn btn-primary" id="ft-pk-connect">${esc(t("ft.picker_connect"))}</button>
        </div>
      </div>
    `;

    wrap.querySelectorAll<HTMLElement>("[data-pk-close]").forEach((b) => {
      b.addEventListener("click", () => wrap.remove());
    });
    wrap.querySelectorAll<HTMLElement>("[data-pk-proto]").forEach((b) => {
      b.addEventListener("click", () => {
        activeProto = b.dataset.pkProto as "sftp" | "rustdesk";
        pickDefaultSelection();
        renderPicker();
      });
    });
    wrap.querySelectorAll<HTMLInputElement>('input[name="ft-picker-cand"]').forEach((r) => {
      r.addEventListener("change", () => {
        selectedKey = r.value;
        wrap.querySelectorAll(".ft-picker-card").forEach((c) => c.classList.remove("selected"));
        r.closest(".ft-picker-card")?.classList.add("selected");
        const defBox = wrap.querySelector<HTMLInputElement>("#ft-pk-default");
        if (defBox) {
          defBox.checked =
            !!existingPref &&
            matchDefaultCandidate(host, existingPref, activeProto)?.key === selectedKey;
        }
      });
    });
    wrap.querySelector("#ft-pk-retest")?.addEventListener("click", () => void runLatencyTests());
    wrap.querySelector("#ft-pk-connect")?.addEventListener("click", async () => {
      const poolNow = activeProto === "sftp" ? host.sftpCandidates : host.rustdeskCandidates;
      const chosen = poolNow.find((c) => c.key === selectedKey) ?? poolNow[0];
      if (!chosen) return;
      const setDef = wrap.querySelector<HTMLInputElement>("#ft-pk-default")?.checked ?? false;
      if (setDef) {
        await cbs?.setTransferDefault(host.hostKey, {
          protocol: chosen.protocol,
          host: chosen.host,
          port: chosen.port,
          savedSessionId: chosen.savedSession?.id ?? null,
          username: chosen.username ?? null,
        });
      } else if (existingPref && matchDefaultCandidate(host, existingPref, activeProto)?.key === chosen.key) {
        await cbs?.setTransferDefault(host.hostKey, null);
      }
      wrap.remove();
      document.querySelector("#ft-new-modal-backdrop")?.remove();
      render();
      await executeCandidate(chosen);
    });
  };

  const runLatencyTests = async () => {
    if (testing) return;
    testing = true;
    renderPicker();
    const allCands = [...host.sftpCandidates, ...host.rustdeskCandidates];
    const tcpTargets = allCands.map((c) => ({ host: c.host, port: c.port }));
    const tsIps: string[] = [];
    if (host.tailscaleIp) tsIps.push(host.tailscaleIp);

    const pingMap = new Map<string, PingResult>();
    const [tcpRes] = await Promise.all([
      invoke<Record<string, TcpEndpointProbeResult>>("probe_tcp_endpoints_detailed", {
        endpoints: tcpTargets,
      }).catch(() => ({} as Record<string, TcpEndpointProbeResult>)),
      ...tsIps.map(async (ip) => {
        try {
          const r = await invoke<PingResult>("ping_peer", { ip });
          pingMap.set(ip, r);
        } catch {
          // ignore
        }
      }),
    ]);

    for (const c of allCands) {
      const ep = tcpRes[`${c.host}:${c.port}`];
      const ping = pingMap.get(c.host);
      if (ep && !ep.open) {
        latResults.set(c.key, { text: t("ft.picker_unreachable"), cls: "badge-err" });
      } else if (ping && ping.reachable) {
        const modeTxt = ping.mode === "direct" ? "P2P" : "DERP";
        const msTxt = ping.latencyMs != null ? `${Math.round(ping.latencyMs)}ms` : ep?.latencyMs != null ? `${ep.latencyMs}ms` : "";
        latResults.set(c.key, {
          text: `${modeTxt}${msTxt ? ` ${msTxt}` : ""}`,
          cls: ping.mode === "direct" ? "badge-ok" : "badge-warn",
        });
      } else if (ep && ep.open) {
        latResults.set(c.key, {
          text: ep.latencyMs != null ? `${ep.latencyMs}ms ✓` : "✓",
          cls: "badge-ok",
        });
      }
    }
    testing = false;
    if (document.body.contains(wrap)) renderPicker();
  };

  wrap.addEventListener("click", (e) => {
    if (e.target === wrap) wrap.remove();
  });
  root.appendChild(wrap);
  renderPicker();
  void runLatencyTests();
}

function openNewTransferModal() {
  const root = cbs?.getModalRoot() ?? document.body;
  root.querySelector("#ft-new-modal-backdrop")?.remove();

  const activeList = cbs?.getActiveSshSessions() ?? [];
  const hosts = buildMergedTransferHosts();

  const activeHtml =
    activeList.length > 0
      ? `<div class="ft-modal-group">
          <div class="ft-modal-group-title">${esc(t("ft.new_modal_active_group"))}</div>
          <div class="ft-empty-list">
            ${activeList
              .map(
                (s) => `
              <div class="ft-empty-row">
                <div class="ft-host-main">
                  <strong>${esc(s.label)}</strong>
                  <span class="home-addr-pill mono" style="margin-left:6px">${esc(s.host)}:${s.port}</span>
                </div>
                <button type="button" class="btn btn-sm btn-primary" data-ftm-active="${esc(s.id)}">${esc(t("ft.btn_sftp"))}</button>
              </div>`
              )
              .join("")}
          </div>
        </div>`
      : "";

  const hostsHtml =
    hosts.length > 0
      ? `<div class="ft-modal-group">
          <div class="ft-modal-group-title">${esc(t("ft.new_modal_hosts_group"))}</div>
          <div class="ft-empty-list">${hosts.map((h) => renderHostRowHtml(h, "modal")).join("")}</div>
        </div>`
      : `<div class="muted-note" style="font-size:12.5px">${esc(t("diag.no_hosts"))}</div>`;

  const wrap = document.createElement("div");
  wrap.id = "ft-new-modal-backdrop";
  wrap.className = "modal-backdrop";
  wrap.innerHTML = `
    <div class="modal-dialog" style="width:min(620px,calc(100vw - 32px))">
      <div class="modal-head">
        <div>
          <h3 class="modal-title">${esc(t("ft.new_modal_title"))}</h3>
          <p class="modal-sub">${esc(t("ft.new_modal_desc"))}</p>
        </div>
        <button type="button" class="icon-btn" data-ftm-close>×</button>
      </div>
      <div class="modal-body" style="gap:14px;max-height:60vh;overflow-y:auto">
        ${activeHtml}
        ${hostsHtml}
      </div>
      <div class="modal-footer" style="justify-content:space-between">
        <span class="muted-note" style="font-size:12px">${esc(t("ft.new_modal_need_device"))}</span>
        <div class="toolbar" style="gap:6px">
          <button type="button" class="btn" id="ftm-go-connect">${esc(t("ft.new_modal_go_connect"))}</button>
          <button type="button" class="btn" data-ftm-close>${esc(t("term.btn_close"))}</button>
        </div>
      </div>
    </div>
  `;

  wrap.addEventListener("click", (e) => {
    if (e.target === wrap) wrap.remove();
  });
  wrap.querySelectorAll<HTMLElement>("[data-ftm-close]").forEach((b) => {
    b.addEventListener("click", () => wrap.remove());
  });
  wrap.querySelector("#ftm-go-connect")?.addEventListener("click", () => {
    wrap.remove();
    cbs?.openConnectForTransfer();
  });
  wrap.querySelectorAll<HTMLElement>("[data-ftm-active]").forEach((b) => {
    b.addEventListener("click", () => {
      const sid = b.dataset.ftmActive;
      wrap.remove();
      if (sid) {
        userDetached = false;
        void syncRemoteSessions(sid);
      }
    });
  });
  wrap.querySelectorAll<HTMLElement>("[data-ftm-host]").forEach((b) => {
    b.addEventListener("click", () => {
      const hk = b.dataset.ftmHost;
      const proto = b.dataset.ftProto as "sftp" | "rustdesk";
      const h = hosts.find((x) => x.hostKey === hk);
      if (!h) return;
      wrap.remove();
      void handleHostProtocolClick(h, proto);
    });
  });
  wrap.querySelectorAll<HTMLElement>("[data-ft-edit-host]").forEach((b) => {
    b.addEventListener("click", () => {
      const hk = b.dataset.ftEditHost;
      const h = hosts.find((x) => x.hostKey === hk);
      if (h) openChannelPickerModal(h);
    });
  });
  root.appendChild(wrap);
}

function askConflictModal(
  side: "local" | "remote",
  filename: string
): Promise<"overwrite" | "rename" | "skip"> {
  return new Promise((resolve) => {
    const root = cbs?.getModalRoot() ?? document.body;
    const wrap = document.createElement("div");
    wrap.className = "modal-backdrop";
    wrap.innerHTML = `
      <div class="modal-dialog" style="width:min(420px,calc(100vw - 32px))">
        <div class="modal-head">
          <h3 class="modal-title">${esc(
            side === "local" ? t("ft.conflict_download_title") : t("term.conflict_title")
          )}</h3>
          <button type="button" class="icon-btn" data-act="skip">×</button>
        </div>
        <div class="modal-body">
          <p class="panel-desc" style="margin:0">${esc(
            side === "local"
              ? t("ft.conflict_download_desc", { name: filename })
              : t("term.conflict_desc", { name: filename })
          )}</p>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn" data-act="skip">${esc(t("term.conflict_skip"))}</button>
          <button type="button" class="btn" data-act="rename">${esc(t("term.conflict_rename"))}</button>
          <button type="button" class="btn btn-primary" data-act="overwrite">${esc(t("term.conflict_overwrite"))}</button>
        </div>
      </div>
    `;
    const finish = (choice: "overwrite" | "rename" | "skip") => {
      wrap.remove();
      resolve(choice);
    };
    wrap.addEventListener("click", (e) => {
      if (e.target === wrap) finish("skip");
    });
    wrap.querySelectorAll<HTMLElement>("[data-act]").forEach((btn) => {
      btn.addEventListener("click", () => finish(btn.dataset.act as "overwrite" | "rename" | "skip"));
    });
    root.appendChild(wrap);
  });
}

async function loadLocalRoots() {
  try {
    localRoots = await invoke<LocalFsRoot[]>("local_fs_list_roots");
  } catch {
    localRoots = [];
  }
}

async function loadLocalDir(path?: string) {
  localLoading = true;
  render();
  try {
    const res = await invoke<LocalFsListResult>("local_fs_list_dir", { path: path ?? null });
    localCwd = res.cwd;
    localParent = res.parent;
    localEntries = res.entries;
    const valid = new Set(localEntries.map((e) => e.path));
    for (const p of Array.from(localSelected)) {
      if (!valid.has(p)) localSelected.delete(p);
    }
    if (localLastSelected && !valid.has(localLastSelected)) localLastSelected = null;
  } catch (err) {
    cbs?.showToast(String(err), true);
  } finally {
    localLoading = false;
    render();
  }
}

async function loadRemoteDir(path: string, silent = false) {
  if (!activeSessionId) return;
  if (!silent) {
    remoteLoading = true;
    render();
  }
  try {
    const reqPath = toRemoteRequestPath(path);
    const res = await invoke<SftpListResult>("sftp_list_dir", {
      sessionId: activeSessionId,
      path: reqPath,
    });
    remoteCwd = res.cwd;
    remoteEntries = res.entries;
    const valid = new Set(remoteEntries.map((e) => e.path));
    for (const p of Array.from(remoteSelected)) {
      if (!valid.has(p)) remoteSelected.delete(p);
    }
    if (remoteLastSelected && !valid.has(remoteLastSelected)) remoteLastSelected = null;
  } catch (err) {
    if (!silent) cbs?.showToast(String(err), true);
  } finally {
    remoteLoading = false;
    render();
  }
}

async function syncRemoteSessions(preferSessionId?: string, preferCwd?: string) {
  const list = cbs?.getActiveSshSessions() ?? [];
  if (preferSessionId && list.some((s) => s.id === preferSessionId)) {
    userDetached = false;
    const picked = list.find((s) => s.id === preferSessionId)!;
    activeSessionId = picked.id;
    remoteHome = picked.homeDir || picked.cwd || "/";
    await loadRemoteDir(preferCwd || picked.cwd || remoteHome);
    return;
  }
  if (activeSessionId && list.some((s) => s.id === activeSessionId)) {
    render();
    return;
  }
  if (!userDetached && list.length > 0) {
    const first = list[0];
    activeSessionId = first.id;
    remoteHome = first.homeDir || first.cwd || "/";
    await loadRemoteDir(first.cwd || remoteHome);
  } else {
    activeSessionId = null;
    remoteEntries = [];
    remoteCwd = "";
    remoteHome = "";
    remoteSelected.clear();
    remoteLastSelected = null;
    render();
  }
}

async function startUpload(item: TransferItem) {
  if (!activeSessionId || !remoteCwd) {
    cbs?.showToast(t("ft.remote_empty_title"), true);
    return;
  }
  let targetName = item.name;
  let remoteTarget = joinRemotePath(remoteCwd, targetName);
  try {
    const exists = await invoke<boolean>("sftp_exists", {
      sessionId: activeSessionId,
      path: remoteTarget,
    });
    if (exists) {
      const choice = await askConflictModal("remote", targetName);
      if (choice === "skip") return;
      if (choice === "rename") {
        const { stem, ext } = splitNameExt(targetName);
        for (let i = 1; i <= 50; i++) {
          const cand = `${stem} (${i})${ext}`;
          const candPath = joinRemotePath(remoteCwd, cand);
          const taken = await invoke<boolean>("sftp_exists", {
            sessionId: activeSessionId,
            path: candPath,
          });
          if (!taken) {
            targetName = cand;
            remoteTarget = candPath;
            break;
          }
        }
      }
    }
    await invoke<string>("sftp_start_transfer", {
      req: {
        sessionId: activeSessionId,
        direction: "upload",
        localPath: item.path,
        remotePath: remoteTarget,
        isDir: item.isDir,
      },
    });
  } catch (err) {
    cbs?.showToast(String(err), true);
  }
}

async function startDownload(item: TransferItem) {
  if (!activeSessionId || !localCwd) return;
  let targetName = item.name;
  let localTarget = joinLocalPath(localCwd, targetName);
  try {
    const exists = await invoke<boolean>("local_fs_exists", { path: localTarget });
    if (exists) {
      const choice = await askConflictModal("local", targetName);
      if (choice === "skip") return;
      if (choice === "rename") {
        const { stem, ext } = splitNameExt(targetName);
        for (let i = 1; i <= 50; i++) {
          const cand = `${stem} (${i})${ext}`;
          const candPath = joinLocalPath(localCwd, cand);
          const taken = await invoke<boolean>("local_fs_exists", { path: candPath });
          if (!taken) {
            targetName = cand;
            localTarget = candPath;
            break;
          }
        }
      }
    }
    await invoke<string>("sftp_start_transfer", {
      req: {
        sessionId: activeSessionId,
        direction: "download",
        localPath: localTarget,
        remotePath: item.path,
        isDir: item.isDir,
      },
    });
  } catch (err) {
    cbs?.showToast(String(err), true);
  }
}

function openFtContextMenu(
  x: number,
  y: number,
  side: "local" | "remote",
  entry: LocalFsEntry | SftpEntry
) {
  closeFtContextMenu();
  const selSet = side === "local" ? localSelected : remoteSelected;
  const listAll = side === "local" ? localEntries : remoteEntries;
  const targets = listAll.filter((e) => selSet.has(e.path));
  const isMulti = targets.length > 1 && selSet.has(entry.path);
  const batch = isMulti ? targets : [entry];

  const menu = document.createElement("div");
  menu.id = "ft-ctx-menu";
  menu.className = "sftp-ctx-menu";
  if (side === "local") {
    const sendLabel = isMulti
      ? t("ft.btn_send_count", { count: batch.length })
      : t("ft.ctx_upload");
    menu.innerHTML = `
      <button class="sftp-ctx-item" data-act="send">${FT_ICONS.send}<span>${esc(sendLabel)}</span></button>
      ${!isMulti ? `<button class="sftp-ctx-item" data-act="open-dir">${FT_ICONS.folderOpen}<span>${esc(t("ft.ctx_open_dir"))}</span></button>` : ""}
      <div class="sftp-ctx-sep"></div>
      <button class="sftp-ctx-item" data-act="mkdir">${FT_ICONS.mkdir}<span>${esc(t("ft.prompt_new_folder"))}</span></button>
      ${!isMulti ? `<button class="sftp-ctx-item" data-act="rename">${FT_ICONS.rename}<span>${esc(t("term.ctx_rename"))}</span></button>` : ""}
      <button class="sftp-ctx-item danger" data-act="delete">${FT_ICONS.trash}<span>${esc(t("term.ctx_delete"))}${isMulti ? ` (${batch.length})` : ""}</span></button>
    `;
  } else {
    const recvLabel = isMulti
      ? t("ft.btn_receive_count", { count: batch.length })
      : t("ft.ctx_download");
    menu.innerHTML = `
      <button class="sftp-ctx-item" data-act="recv">${FT_ICONS.recv}<span>${esc(recvLabel)}</span></button>
      <div class="sftp-ctx-sep"></div>
      <button class="sftp-ctx-item" data-act="mkdir">${FT_ICONS.mkdir}<span>${esc(t("ft.prompt_new_folder"))}</span></button>
      ${!isMulti ? `<button class="sftp-ctx-item" data-act="rename">${FT_ICONS.rename}<span>${esc(t("term.ctx_rename"))}</span></button>` : ""}
      <button class="sftp-ctx-item danger" data-act="delete">${FT_ICONS.trash}<span>${esc(t("term.ctx_delete"))}${isMulti ? ` (${batch.length})` : ""}</span></button>
    `;
  }
  document.body.appendChild(menu);
  const rect = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - rect.width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - rect.height - 8))}px`;

  menu.querySelectorAll<HTMLElement>("[data-act]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const act = btn.dataset.act;
      closeFtContextMenu();
      if (side === "local") {
        if (act === "send") {
          for (const item of batch) await startUpload(item);
        } else if (act === "open-dir") {
          await invoke("local_fs_open_folder", { path: entry.path });
        } else if (act === "mkdir") {
          const name = window.prompt(t("ft.prompt_new_folder"));
          if (!name?.trim()) return;
          try {
            await invoke("local_fs_mkdir", { path: joinLocalPath(localCwd, name.trim()) });
            await loadLocalDir(localCwd);
          } catch (err) {
            cbs?.showToast(String(err), true);
          }
        } else if (act === "rename") {
          const nextName = window.prompt(t("ft.prompt_rename"), entry.name);
          if (!nextName?.trim() || nextName.trim() === entry.name) return;
          try {
            await invoke("local_fs_rename", {
              oldPath: entry.path,
              newPath: joinLocalPath(localCwd, nextName.trim()),
            });
            await loadLocalDir(localCwd);
          } catch (err) {
            cbs?.showToast(String(err), true);
          }
        } else if (act === "delete") {
          const ok = isMulti
            ? window.confirm(t("ft.confirm_delete_multi", { count: batch.length }))
            : window.confirm(t("ft.confirm_delete_local", { name: entry.name }));
          if (!ok) return;
          for (const item of batch) {
            try {
              await invoke("local_fs_delete", { path: item.path, isDir: item.isDir });
              localSelected.delete(item.path);
            } catch (err) {
              cbs?.showToast(String(err), true);
            }
          }
          await loadLocalDir(localCwd);
        }
      } else if (activeSessionId) {
        if (act === "recv") {
          for (const item of batch) await startDownload(item);
        } else if (act === "mkdir") {
          const name = window.prompt(t("ft.prompt_new_folder"));
          if (!name?.trim()) return;
          try {
            await invoke("sftp_mkdir", {
              sessionId: activeSessionId,
              path: joinRemotePath(remoteCwd, name.trim()),
            });
            await loadRemoteDir(remoteCwd);
          } catch (err) {
            cbs?.showToast(String(err), true);
          }
        } else if (act === "rename") {
          const nextName = window.prompt(t("ft.prompt_rename"), entry.name);
          if (!nextName?.trim() || nextName.trim() === entry.name) return;
          try {
            await invoke("sftp_rename", {
              sessionId: activeSessionId,
              oldPath: entry.path,
              newPath: joinRemotePath(remoteCwd, nextName.trim()),
            });
            await loadRemoteDir(remoteCwd);
          } catch (err) {
            cbs?.showToast(String(err), true);
          }
        } else if (act === "delete") {
          const ok = isMulti
            ? window.confirm(t("ft.confirm_delete_multi", { count: batch.length }))
            : window.confirm(t("term.confirm_delete", { name: entry.name }));
          if (!ok) return;
          for (const item of batch) {
            try {
              await invoke("sftp_delete", {
                sessionId: activeSessionId,
                path: item.path,
                isDir: item.isDir,
              });
              remoteSelected.delete(item.path);
            } catch (err) {
              cbs?.showToast(String(err), true);
            }
          }
          await loadRemoteDir(remoteCwd);
        }
      }
    });
  });
}

function renderRemoteEmptyHtml(): string {
  const hosts = buildMergedTransferHosts();
  const cards = hosts.map((h) => renderHostRowHtml(h, "empty")).join("");
  return `
    <div class="ft-empty">
      <div class="ft-empty-title">${esc(t("ft.remote_empty_title"))}</div>
      <div class="muted-note" style="font-size:12.5px;margin-bottom:12px">${esc(t("ft.remote_empty_hint"))}</div>
      <div class="ft-empty-list">${cards || `<div class="muted-note" style="font-size:12px">${esc(t("diag.no_hosts"))}</div>`}</div>
    </div>
  `;
}

function renderQueueHtml(): string {
  const list = Array.from(transfers.values()).reverse();
  const hasDone = list.some(
    (x) => x.status === "done" || x.status === "cancelled" || x.status === "error"
  );
  const rows =
    list.length === 0
      ? `<div class="sftp-empty" style="padding:12px">${esc(t("ft.queue_empty"))}</div>`
      : list
          .map((item) => {
            const pct =
              item.totalBytes > 0
                ? Math.min(100, Math.round((item.transferredBytes / item.totalBytes) * 100))
                : item.status === "done"
                ? 100
                : 0;
            const statusText = t(`ft.status_${item.status}`);
            const badgeCls =
              item.status === "done"
                ? "badge-ok"
                : item.status === "error"
                ? "badge-err"
                : item.status === "paused"
                ? "badge-warn"
                : "badge-muted";
            const speed = item.status === "running" ? formatSpeed(item.speedBps) : "";
            const arrow = item.direction === "upload" ? "↑" : "↓";
            const route =
              item.direction === "upload"
                ? `${item.localPath} → ${formatRemoteDisplayPath(item.remotePath)}`
                : `${formatRemoteDisplayPath(item.remotePath)} → ${item.localPath}`;
            const isActive = item.status === "running" || item.status === "paused";
            return `
              <div class="ft-queue-row">
                <div class="ft-queue-main">
                  <div class="ft-queue-top">
                    <span class="ft-dir-badge ${item.direction}">${arrow}</span>
                    <strong class="ft-q-name" title="${esc(item.filename)}">${esc(item.filename)}</strong>
                    <span class="badge ${badgeCls}" style="font-size:10.5px">${esc(statusText)}</span>
                    ${speed ? `<span class="mono" style="font-size:11px;color:var(--text-muted)">${esc(speed)}</span>` : ""}
                    <span class="mono" style="font-size:11px;color:var(--text-muted);margin-left:auto">${esc(formatSize(item.transferredBytes))} / ${esc(formatSize(item.totalBytes))} (${pct}%)</span>
                  </div>
                  <div class="ft-progress-track"><div class="ft-progress-bar ${item.status}" style="width:${pct}%"></div></div>
                  <div class="ft-queue-sub mono" title="${esc(route)}">${esc(item.error ? item.error : route)}</div>
                </div>
                <div class="toolbar" style="gap:4px;flex-wrap:nowrap">
                  ${
                    item.status === "running"
                      ? `<button type="button" class="icon-btn icon-btn-bordered" data-xfer-pause="${esc(item.id)}" title="${esc(t("ft.btn_pause"))}">${FT_ICONS.pause}</button>`
                      : item.status === "paused"
                      ? `<button type="button" class="icon-btn icon-btn-bordered" data-xfer-resume="${esc(item.id)}" title="${esc(t("ft.btn_resume"))}">${FT_ICONS.play}</button>`
                      : ""
                  }
                  ${
                    isActive
                      ? `<button type="button" class="icon-btn icon-btn-bordered" data-xfer-cancel="${esc(item.id)}" title="${esc(t("ft.btn_cancel"))}">${FT_ICONS.close}</button>`
                      : `
                        ${item.direction === "download" && item.status === "done" ? `<button type="button" class="btn btn-sm" data-xfer-open="${esc(item.localPath)}">${esc(t("ft.btn_open_folder"))}</button>` : ""}
                        <button type="button" class="icon-btn icon-btn-bordered" data-xfer-dismiss="${esc(item.id)}" title="${esc(t("ft.btn_dismiss_item"))}">${FT_ICONS.close}</button>
                      `
                  }
                </div>
              </div>
            `;
          })
          .join("");

  return `
    <div class="ft-queue">
      <div class="ft-queue-head">
        <strong>${esc(t("ft.queue_title"))}</strong>
        ${hasDone ? `<button type="button" class="btn btn-sm" id="ft-clear-queue">${esc(t("ft.queue_clear"))}</button>` : ""}
      </div>
      <div class="ft-queue-list">${rows}</div>
    </div>
  `;
}

function sendBtnLabel(): string {
  return localSelected.size > 1
    ? t("ft.btn_send_count", { count: localSelected.size })
    : t("ft.btn_send");
}

function recvBtnLabel(): string {
  return remoteSelected.size > 1
    ? t("ft.btn_receive_count", { count: remoteSelected.size })
    : t("ft.btn_receive");
}

function syncSideSelectionDom(side: "local" | "remote", visible: Array<{ path: string }>) {
  if (!mountEl) return;
  const selSet = side === "local" ? localSelected : remoteSelected;
  const allBox = mountEl.querySelector<HTMLInputElement>(
    side === "local" ? "#ft-local-select-all" : "#ft-remote-select-all"
  );
  const visSel = visible.filter((e) => selSet.has(e.path)).length;
  if (allBox) {
    allBox.checked = visible.length > 0 && visSel === visible.length;
    allBox.indeterminate = visSel > 0 && visSel < visible.length;
  }
  mountEl.querySelectorAll<HTMLElement>(`.ft-row[data-ft-side="${side}"]`).forEach((r) => {
    const p = r.dataset.ftPath ?? "";
    const on = selSet.has(p);
    r.classList.toggle("selected", on);
    const chk = r.querySelector<HTMLInputElement>(".ft-check");
    if (chk) chk.checked = on;
  });
  const countEl = mountEl.querySelector<HTMLElement>(
    side === "local" ? "#ft-local-sel-count" : "#ft-remote-sel-count"
  );
  if (countEl) {
    countEl.textContent = selSet.size > 0 ? t("ft.selected_count", { count: selSet.size }) : "";
  }
  const sendBtn = mountEl.querySelector<HTMLButtonElement>("#ft-btn-send");
  const recvBtn = mountEl.querySelector<HTMLButtonElement>("#ft-btn-receive");
  if (sendBtn) {
    sendBtn.disabled = localSelected.size === 0 || !activeSessionId;
    sendBtn.textContent = sendBtnLabel();
  }
  if (recvBtn) {
    recvBtn.disabled = remoteSelected.size === 0 || !activeSessionId;
    recvBtn.textContent = recvBtnLabel();
  }
}

function render() {
  if (!mountEl || !isVisible) return;

  const sessionsList = cbs?.getActiveSshSessions() ?? [];
  const visibleLocal = sortFtEntries(
    localEntries.filter((e) => localShowHidden || !e.name.startsWith(".")),
    localSortKey,
    localSortAsc
  );
  const visibleRemote = sortFtEntries(
    remoteEntries.filter((e) => remoteShowHidden || !e.name.startsWith(".")),
    remoteSortKey,
    remoteSortAsc
  );
  const allLocalChecked =
    visibleLocal.length > 0 && visibleLocal.every((e) => localSelected.has(e.path));
  const allRemoteChecked =
    visibleRemote.length > 0 && visibleRemote.every((e) => remoteSelected.has(e.path));

  const localRowsHtml = localLoading
    ? `<div class="sftp-empty">...</div>`
    : visibleLocal.length === 0
    ? `<div class="sftp-empty">—</div>`
    : visibleLocal
        .map(
          (e, idx) => `
          <div class="ft-row ${localSelected.has(e.path) ? "selected" : ""}" data-ft-side="local" data-ft-idx="${idx}" data-ft-path="${esc(e.path)}" data-ft-name="${esc(e.name)}" data-ft-dir="${e.isDir ? "1" : "0"}">
            <input type="checkbox" class="ft-check" ${localSelected.has(e.path) ? "checked" : ""} />
            <span class="ft-row-icon ${e.isDir ? "dir" : ""}">${e.isDir ? FT_ICONS.folderOpen : FT_ICONS.file}</span>
            <span class="ft-row-name" title="${esc(e.name)}">${esc(e.name)}</span>
            <span class="ft-row-size mono">${e.isDir ? "" : esc(formatSize(e.size))}</span>
            <span class="ft-row-date mono">${esc(formatMtime(e.mtime))}</span>
          </div>`
        )
        .join("");

  const remoteBodyHtml = !activeSessionId
    ? renderRemoteEmptyHtml()
    : remoteLoading
    ? `<div class="sftp-empty">...</div>`
    : visibleRemote.length === 0
    ? `<div class="sftp-empty">—</div>`
    : visibleRemote
        .map(
          (e, idx) => `
          <div class="ft-row ${remoteSelected.has(e.path) ? "selected" : ""}" data-ft-side="remote" data-ft-idx="${idx}" data-ft-path="${esc(e.path)}" data-ft-name="${esc(e.name)}" data-ft-dir="${e.isDir ? "1" : "0"}">
            <input type="checkbox" class="ft-check" ${remoteSelected.has(e.path) ? "checked" : ""} />
            <span class="ft-row-icon ${e.isDir ? "dir" : ""}">${e.isDir ? FT_ICONS.folderOpen : FT_ICONS.file}</span>
            <span class="ft-row-name" title="${esc(e.name)}">${esc(e.name)}</span>
            <span class="ft-row-size mono">${e.isDir ? "" : esc(formatSize(e.size))}</span>
            <span class="ft-row-date mono">${esc(formatMtime(e.mtime))}</span>
          </div>`
        )
        .join("");

  const sessionOpts = [
    `<option value="">${esc(t("ft.remote_select_placeholder"))}</option>`,
    ...sessionsList.map(
      (s) =>
        `<option value="${esc(s.id)}" ${activeSessionId === s.id ? "selected" : ""}>${esc(s.label)} (${esc(s.host)}:${s.port})</option>`
    ),
  ].join("");

  const rootsHtml = localRoots
    .map(
      (r) =>
        `<button type="button" class="ft-root-pill ${localCwd.toLowerCase() === r.path.toLowerCase() ? "active" : ""}" data-ft-root="${esc(r.path)}">${esc(r.label)}</button>`
    )
    .join("");

  mountEl.innerHTML = `
    <div class="ft-shell">
      <div class="ft-topbar">
        <div class="toolbar" style="gap:10px">
          <h1 class="page-title" style="font-size:18px;margin:0">${esc(t("ft.title"))}</h1>
        </div>
        <div class="toolbar" style="gap:6px;flex-wrap:nowrap">
          <div class="ft-session-wrap">
            <select id="ft-session-select" class="ft-session-select">${sessionOpts}</select>
            ${
              activeSessionId
                ? `<button type="button" class="icon-btn icon-btn-bordered ft-close-session-btn" id="ft-btn-close-session" title="${esc(t("ft.btn_close_session"))}">${FT_ICONS.close}</button>`
                : ""
            }
          </div>
          <button type="button" class="btn btn-sm btn-primary" id="ft-btn-new-transfer">${esc(t("ft.btn_new_transfer"))}</button>
        </div>
      </div>

      <div class="ft-split">
        <div class="ft-pane" id="ft-pane-local" data-drop-target="local">
          <div class="ft-pane-head">
            <strong>${esc(t("ft.local_title"))}</strong>
            <button type="button" class="btn btn-sm btn-primary" id="ft-btn-send" ${localSelected.size === 0 || !activeSessionId ? "disabled" : ""}>${esc(sendBtnLabel())}</button>
          </div>
          <div class="ft-roots">${rootsHtml}</div>
          <div class="ft-pathbar">
            <button type="button" class="icon-btn icon-btn-bordered" id="ft-local-up" title="Up">${FT_ICONS.up}</button>
            <button type="button" class="icon-btn icon-btn-bordered" id="ft-local-home" title="Home">${FT_ICONS.home}</button>
            <input id="ft-local-path" class="mono" type="text" value="${esc(localCwd)}" />
            <button type="button" class="icon-btn icon-btn-bordered" id="ft-local-mkdir" title="${esc(t("ft.prompt_new_folder"))}">${FT_ICONS.mkdir}</button>
            <button type="button" class="icon-btn icon-btn-bordered" id="ft-local-open" title="${esc(t("ft.btn_open_local_dir"))}">${FT_ICONS.folderOpen}</button>
            <button type="button" class="icon-btn icon-btn-bordered" id="ft-local-hidden" title="Hidden">${localShowHidden ? FT_ICONS.eye : FT_ICONS.eyeOff}</button>
            <button type="button" class="icon-btn icon-btn-bordered" id="ft-local-refresh" title="Refresh">${FT_ICONS.refresh}</button>
          </div>
          <div class="ft-list-head ft-list-head-sortable">
            <label class="ft-sel-all-label">
              <input type="checkbox" class="ft-check" id="ft-local-select-all" ${allLocalChecked ? "checked" : ""} />
              <button type="button" class="ft-sort-hdr ${localSortKey === "name" ? "active" : ""}" data-ft-sort="local:name">${esc(t("ft.col_name"))}${localSortKey === "name" ? (localSortAsc ? " ↑" : " ↓") : ""}</button>
            </label>
            <span class="ft-sel-count" id="ft-local-sel-count">${localSelected.size > 0 ? esc(t("ft.selected_count", { count: localSelected.size })) : ""}</span>
            <button type="button" class="ft-sort-hdr ft-sort-size ${localSortKey === "size" ? "active" : ""}" data-ft-sort="local:size">${esc(t("ft.col_size"))}${localSortKey === "size" ? (localSortAsc ? " ↑" : " ↓") : ""}</button>
            <button type="button" class="ft-sort-hdr ft-sort-date ${localSortKey === "mtime" ? "active" : ""}" data-ft-sort="local:mtime">${esc(t("ft.col_mtime"))}${localSortKey === "mtime" ? (localSortAsc ? " ↑" : " ↓") : ""}</button>
          </div>
          <div class="ft-list" id="ft-local-list">
            ${localRowsHtml}
          </div>
        </div>

        <div class="ft-pane" id="ft-pane-remote" data-drop-target="remote">
          <div class="ft-pane-head">
            <strong>${esc(t("ft.remote_title"))}</strong>
            <button type="button" class="btn btn-sm btn-primary" id="ft-btn-receive" ${remoteSelected.size === 0 || !activeSessionId ? "disabled" : ""}>${esc(recvBtnLabel())}</button>
          </div>
          <div class="ft-pathbar" ${!activeSessionId ? 'style="opacity:0.55;pointer-events:none"' : ""}>
            <button type="button" class="icon-btn icon-btn-bordered" id="ft-remote-up" title="Up">${FT_ICONS.up}</button>
            <button type="button" class="icon-btn icon-btn-bordered" id="ft-remote-home" title="Home">${FT_ICONS.home}</button>
            <input id="ft-remote-path" class="mono" type="text" value="${esc(formatRemoteDisplayPath(remoteCwd))}" />
            <button type="button" class="icon-btn icon-btn-bordered" id="ft-remote-mkdir" title="${esc(t("ft.prompt_new_folder"))}">${FT_ICONS.mkdir}</button>
            <button type="button" class="icon-btn icon-btn-bordered" id="ft-remote-hidden" title="Hidden">${remoteShowHidden ? FT_ICONS.eye : FT_ICONS.eyeOff}</button>
            <button type="button" class="icon-btn icon-btn-bordered" id="ft-remote-refresh" title="Refresh">${FT_ICONS.refresh}</button>
          </div>
          ${
            activeSessionId
              ? `<div class="ft-list-head ft-list-head-sortable">
                  <label class="ft-sel-all-label">
                    <input type="checkbox" class="ft-check" id="ft-remote-select-all" ${allRemoteChecked ? "checked" : ""} />
                    <button type="button" class="ft-sort-hdr ${remoteSortKey === "name" ? "active" : ""}" data-ft-sort="remote:name">${esc(t("ft.col_name"))}${remoteSortKey === "name" ? (remoteSortAsc ? " ↑" : " ↓") : ""}</button>
                  </label>
                  <span class="ft-sel-count" id="ft-remote-sel-count">${remoteSelected.size > 0 ? esc(t("ft.selected_count", { count: remoteSelected.size })) : ""}</span>
                  <button type="button" class="ft-sort-hdr ft-sort-size ${remoteSortKey === "size" ? "active" : ""}" data-ft-sort="remote:size">${esc(t("ft.col_size"))}${remoteSortKey === "size" ? (remoteSortAsc ? " ↑" : " ↓") : ""}</button>
                  <button type="button" class="ft-sort-hdr ft-sort-date ${remoteSortKey === "mtime" ? "active" : ""}" data-ft-sort="remote:mtime">${esc(t("ft.col_mtime"))}${remoteSortKey === "mtime" ? (remoteSortAsc ? " ↑" : " ↓") : ""}</button>
                </div>`
              : ""
          }
          <div class="ft-list" id="ft-remote-list">
            ${remoteBodyHtml}
          </div>
        </div>
      </div>

      ${renderQueueHtml()}
    </div>
  `;

  // Set indeterminate states
  const locAllEl = mountEl.querySelector<HTMLInputElement>("#ft-local-select-all");
  if (locAllEl) {
    const n = visibleLocal.filter((e) => localSelected.has(e.path)).length;
    locAllEl.indeterminate = n > 0 && n < visibleLocal.length;
  }
  const remAllEl = mountEl.querySelector<HTMLInputElement>("#ft-remote-select-all");
  if (remAllEl) {
    const n = visibleRemote.filter((e) => remoteSelected.has(e.path)).length;
    remAllEl.indeterminate = n > 0 && n < visibleRemote.length;
  }

  bindEvents(visibleLocal, visibleRemote);
}

function bindEvents(visibleLocal: LocalFsEntry[], visibleRemote: SftpEntry[]) {
  if (!mountEl) return;

  mountEl.querySelector<HTMLSelectElement>("#ft-session-select")?.addEventListener("change", (ev) => {
    const sid = (ev.target as HTMLSelectElement).value;
    if (sid) {
      userDetached = false;
      void syncRemoteSessions(sid);
    } else {
      userDetached = true;
      activeSessionId = null;
      remoteEntries = [];
      remoteCwd = "";
      remoteHome = "";
      remoteSelected.clear();
      remoteLastSelected = null;
      render();
    }
  });
  mountEl.querySelector("#ft-btn-close-session")?.addEventListener("click", () => {
    userDetached = true;
    activeSessionId = null;
    remoteEntries = [];
    remoteCwd = "";
    remoteHome = "";
    remoteSelected.clear();
    remoteLastSelected = null;
    render();
  });
  mountEl.querySelector("#ft-btn-new-transfer")?.addEventListener("click", () => {
    openNewTransferModal();
  });

  // Merged host list buttons in empty state
  const hosts = buildMergedTransferHosts();
  mountEl.querySelectorAll<HTMLElement>("[data-ft-host]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const hk = btn.dataset.ftHost;
      const proto = btn.dataset.ftProto as "sftp" | "rustdesk";
      const h = hosts.find((x) => x.hostKey === hk);
      if (h) void handleHostProtocolClick(h, proto);
    });
  });
  mountEl.querySelectorAll<HTMLElement>("[data-ft-edit-host]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const hk = btn.dataset.ftEditHost;
      const h = hosts.find((x) => x.hostKey === hk);
      if (h) openChannelPickerModal(h);
    });
  });

  // Local toolbar & roots
  mountEl.querySelectorAll<HTMLElement>("[data-ft-root]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const p = btn.dataset.ftRoot;
      if (p) void loadLocalDir(p);
    });
  });
  mountEl.querySelector("#ft-local-up")?.addEventListener("click", () => {
    if (localParent) void loadLocalDir(localParent);
  });
  mountEl.querySelector("#ft-local-home")?.addEventListener("click", () => {
    const home = localRoots.find((r) => r.label === "Home")?.path;
    void loadLocalDir(home);
  });
  mountEl.querySelector("#ft-local-refresh")?.addEventListener("click", () => void loadLocalDir(localCwd));
  mountEl.querySelector("#ft-local-hidden")?.addEventListener("click", () => {
    localShowHidden = !localShowHidden;
    render();
  });
  mountEl.querySelector("#ft-local-open")?.addEventListener("click", () => {
    if (localCwd) void invoke("local_fs_open_folder", { path: localCwd });
  });
  mountEl.querySelector("#ft-local-mkdir")?.addEventListener("click", async () => {
    const name = window.prompt(t("ft.prompt_new_folder"));
    if (!name?.trim() || !localCwd) return;
    try {
      await invoke("local_fs_mkdir", { path: joinLocalPath(localCwd, name.trim()) });
      await loadLocalDir(localCwd);
    } catch (err) {
      cbs?.showToast(String(err), true);
    }
  });
  mountEl.querySelector<HTMLInputElement>("#ft-local-path")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void loadLocalDir((e.target as HTMLInputElement).value);
    }
  });

  // Select All checkboxes
  mountEl.querySelector<HTMLInputElement>("#ft-local-select-all")?.addEventListener("change", (ev) => {
    const checked = (ev.target as HTMLInputElement).checked;
    if (checked) {
      visibleLocal.forEach((e) => localSelected.add(e.path));
      if (visibleLocal.length > 0) localLastSelected = visibleLocal[0].path;
    } else {
      visibleLocal.forEach((e) => localSelected.delete(e.path));
      if (localSelected.size === 0) localLastSelected = null;
    }
    syncSideSelectionDom("local", visibleLocal);
  });
  mountEl.querySelector<HTMLInputElement>("#ft-remote-select-all")?.addEventListener("change", (ev) => {
    const checked = (ev.target as HTMLInputElement).checked;
    if (checked) {
      visibleRemote.forEach((e) => remoteSelected.add(e.path));
      if (visibleRemote.length > 0) remoteLastSelected = visibleRemote[0].path;
    } else {
      visibleRemote.forEach((e) => remoteSelected.delete(e.path));
      if (remoteSelected.size === 0) remoteLastSelected = null;
    }
    syncSideSelectionDom("remote", visibleRemote);
  });

  mountEl.querySelectorAll<HTMLElement>("[data-ft-sort]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const [side, key] = (btn.dataset.ftSort || "").split(":") as ["local" | "remote", "name" | "size" | "mtime"];
      if (!side || !key) return;
      if (side === "local") {
        if (localSortKey === key) localSortAsc = !localSortAsc;
        else {
          localSortKey = key;
          localSortAsc = key === "name";
        }
      } else {
        if (remoteSortKey === key) remoteSortAsc = !remoteSortAsc;
        else {
          remoteSortKey = key;
          remoteSortAsc = key === "name";
        }
      }
      render();
    });
  });

  // Remote toolbar
  mountEl.querySelector("#ft-remote-up")?.addEventListener("click", () => {
    if (remoteCwd) void loadRemoteDir(remoteParentDir(remoteCwd));
  });
  mountEl.querySelector("#ft-remote-home")?.addEventListener("click", () => {
    if (remoteHome) void loadRemoteDir(remoteHome);
  });
  mountEl.querySelector("#ft-remote-refresh")?.addEventListener("click", () => {
    if (remoteCwd) void loadRemoteDir(remoteCwd);
  });
  mountEl.querySelector("#ft-remote-hidden")?.addEventListener("click", () => {
    remoteShowHidden = !remoteShowHidden;
    render();
  });
  mountEl.querySelector("#ft-remote-mkdir")?.addEventListener("click", async () => {
    if (!activeSessionId || !remoteCwd) return;
    const name = window.prompt(t("ft.prompt_new_folder"));
    if (!name?.trim()) return;
    try {
      await invoke("sftp_mkdir", {
        sessionId: activeSessionId,
        path: joinRemotePath(remoteCwd, name.trim()),
      });
      await loadRemoteDir(remoteCwd);
    } catch (err) {
      cbs?.showToast(String(err), true);
    }
  });
  mountEl.querySelector<HTMLInputElement>("#ft-remote-path")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      const val = (e.target as HTMLInputElement).value;
      if (val.trim()) void loadRemoteDir(val);
    }
  });

  // Send / Receive buttons (batch)
  mountEl.querySelector("#ft-btn-send")?.addEventListener("click", async () => {
    const items = localEntries.filter((e) => localSelected.has(e.path));
    if (items.length === 0) {
      cbs?.showToast(t("ft.select_item_hint"), true);
      return;
    }
    for (const item of items) await startUpload(item);
  });
  mountEl.querySelector("#ft-btn-receive")?.addEventListener("click", async () => {
    const items = remoteEntries.filter((e) => remoteSelected.has(e.path));
    if (items.length === 0) {
      cbs?.showToast(t("ft.select_item_hint"), true);
      return;
    }
    for (const item of items) await startDownload(item);
  });

  // File rows: checkbox, click (single/ctrl/shift), dblclick, contextmenu
  mountEl.querySelectorAll<HTMLElement>(".ft-row").forEach((row) => {
    const side = row.dataset.ftSide as "local" | "remote";
    const idx = Number(row.dataset.ftIdx ?? "0");
    const path = row.dataset.ftPath ?? "";
    const isDir = row.dataset.ftDir === "1";
    const selSet = side === "local" ? localSelected : remoteSelected;
    const visList = side === "local" ? visibleLocal : visibleRemote;

    const chk = row.querySelector<HTMLInputElement>(".ft-check");
    chk?.addEventListener("click", (e) => e.stopPropagation());
    chk?.addEventListener("dblclick", (e) => e.stopPropagation());
    chk?.addEventListener("mousedown", (e) => e.stopPropagation());
    chk?.addEventListener("change", () => {
      if (chk.checked) {
        selSet.add(path);
        if (side === "local") localLastSelected = path;
        else remoteLastSelected = path;
      } else {
        selSet.delete(path);
      }
      syncSideSelectionDom(side, visList);
    });

    row.addEventListener("click", (e) => {
      if ((e.target as HTMLElement).closest('input[type="checkbox"]')) return;
      const anchorPath = side === "local" ? localLastSelected : remoteLastSelected;
      if (e.shiftKey && anchorPath) {
        const anchorIdx = visList.findIndex((x) => x.path === anchorPath);
        if (anchorIdx >= 0) {
          const [start, end] = anchorIdx < idx ? [anchorIdx, idx] : [idx, anchorIdx];
          if (!e.ctrlKey && !e.metaKey) selSet.clear();
          for (let i = start; i <= end; i++) {
            selSet.add(visList[i].path);
          }
          syncSideSelectionDom(side, visList);
          return;
        }
      }
      if (e.ctrlKey || e.metaKey) {
        if (selSet.has(path)) selSet.delete(path);
        else {
          selSet.add(path);
          if (side === "local") localLastSelected = path;
          else remoteLastSelected = path;
        }
      } else {
        selSet.clear();
        selSet.add(path);
        if (side === "local") localLastSelected = path;
        else remoteLastSelected = path;
      }
      syncSideSelectionDom(side, visList);
    });

    row.addEventListener("dblclick", (e) => {
      if ((e.target as HTMLElement).closest('input[type="checkbox"]')) return;
      if (!isDir) return;
      if (side === "local") void loadLocalDir(path);
      else void loadRemoteDir(path);
    });

    row.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!selSet.has(path)) {
        selSet.clear();
        selSet.add(path);
        if (side === "local") localLastSelected = path;
        else remoteLastSelected = path;
        syncSideSelectionDom(side, visList);
      }
      const entry =
        side === "local"
          ? localEntries.find((x) => x.path === path)
          : remoteEntries.find((x) => x.path === path);
      if (entry) openFtContextMenu(e.clientX, e.clientY, side, entry);
    });
  });

  // Queue controls
  mountEl.querySelector("#ft-clear-queue")?.addEventListener("click", () => {
    for (const [k, v] of Array.from(transfers.entries())) {
      if (v.status === "done" || v.status === "cancelled" || v.status === "error") {
        transfers.delete(k);
      }
    }
    render();
  });
  mountEl.querySelectorAll<HTMLElement>("[data-xfer-dismiss]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.xferDismiss;
      if (id) {
        transfers.delete(id);
        render();
      }
    });
  });
  mountEl.querySelectorAll<HTMLElement>("[data-xfer-pause]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.xferPause;
      if (id) void invoke("sftp_pause_transfer", { id, paused: true });
    });
  });
  mountEl.querySelectorAll<HTMLElement>("[data-xfer-resume]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.xferResume;
      if (id) void invoke("sftp_pause_transfer", { id, paused: false });
    });
  });
  mountEl.querySelectorAll<HTMLElement>("[data-xfer-cancel]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.xferCancel;
      if (id) void invoke("sftp_cancel_transfer", { id });
    });
  });
  mountEl.querySelectorAll<HTMLElement>("[data-xfer-open]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const p = btn.dataset.xferOpen;
      if (p) void invoke("local_fs_open_folder", { path: p });
    });
  });
}

export function initFileTransferWorkbench(container: HTMLElement, callbacks: TransferCallbacks) {
  if (initialized) return;
  initialized = true;
  mountEl = container;
  cbs = callbacks;

  document.addEventListener("click", () => closeFtContextMenu());

  void listen<TransferProgressEvent>("transfer-progress", (ev) => {
    const prev = transfers.get(ev.payload.id);
    transfers.set(ev.payload.id, ev.payload);
    notifyActiveCount();
    if (ev.payload.status === "done" && prev?.status !== "done") {
      if (ev.payload.direction === "download" && localCwd) {
        void loadLocalDir(localCwd);
      } else if (ev.payload.direction === "upload" && activeSessionId && remoteCwd) {
        void loadRemoteDir(remoteCwd, true);
      }
    }
    if (isVisible) render();
  });

  void loadLocalRoots().then(() => loadLocalDir());
  void syncRemoteSessions();
}

export function setFileTransferVisible(visible: boolean) {
  isVisible = visible;
  if (!mountEl) return;
  mountEl.classList.toggle("hidden", !visible);
  if (visible) {
    if (localRoots.length === 0) void loadLocalRoots();
    if (!localCwd) void loadLocalDir();
    void syncRemoteSessions();
    render();
  } else {
    closeFtContextMenu();
  }
}

export function refreshFileTransferSessions() {
  void syncRemoteSessions();
}

export function openFileTransferForSession(sessionId: string, cwd?: string) {
  userDetached = false;
  void syncRemoteSessions(sessionId, cwd);
}

export function updateFileTransferLocale() {
  if (isVisible) render();
}

export { isWindowsPath };
