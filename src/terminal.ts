import "@xterm/xterm/css/xterm.css";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getActiveLocaleCode, t } from "./i18n";
import { bindBackdropClose } from "./modal_utils";
import type {
  ActiveSshSessionSummary,
  DetachedTermHandoff,
  DetachedWindowInfo,
  LocalShellClosedEvent,
  LocalShellOutputEvent,
  LocalShellProfile,
  LocalShellStartResponse,
  PeerInfo,
  PeerProbeResult,
  SavedSession,
  SftpEntry,
  SftpEntryDetails,
  SftpExternalModifiedEvent,
  SftpExternalWatchInfo,
  SftpListResult,
  SftpSessionDownloadPref,
  SshClosedEvent,
  SshConfigCandidate,
  SshConfigHint,
  SshConnectRequest,
  SshConnectResponse,
  SshMetricsEvent,
  SshOutputEvent,
  SshTunnelInfo,
  TcpEndpointProbeResult,
  TunnelTemplate,
  VaultSnapshot,
} from "./types";

interface WorkbenchCallbacks {
  showToast: (text: string, isError?: boolean) => void;
  onSessionCountChange: (count: number) => void;
  onOpenTerminalTab: () => void;
  getModalRoot: () => HTMLElement | null;
  getSavedSshPrefs: (hostname: string) => { user?: string; port?: number };
  saveSshPrefs: (hostname: string, user: string, port: number, hostIp?: string) => void;
  getPeers: () => PeerInfo[];
  getVault: () => VaultSnapshot;
  setVault: (snap: VaultSnapshot) => void;
  getTerminalFontSize: () => number;
  getExternalEditorConfig: () => { preset: string; path: string };
  getRdpQuality: () => string;
  openVaultSettings: () => void;
  isPeerHeadless: (hostname: string) => boolean;
  togglePeerHeadless: (hostname: string) => void;
  onConnectDirect: (peer: PeerInfo) => void;
  onConnectDirectTarget: (targetIp: string, port: number) => void;
  onConnectRdp: (
    ip: string,
    port: number,
    credentialId?: string | null,
    username?: string | null,
    password?: string | null,
    quality?: string | null
  ) => void;
  getPeerPorts: (hostname: string) => { rustdesk: number; rdp: number; ssh: number };
  getPeerProbe: (ip: string) => PeerProbeResult | undefined;
  getEndpointProbe: (host: string, port: number) => boolean | undefined;
  getEndpointProbeDetail?: (host: string, port: number) => TcpEndpointProbeResult | undefined;
  onProbeEndpoints: () => void;
  onProbeSpecificEndpoints?: (endpoints: Array<{ host: string; port: number }>) => Promise<void>;
  getHostAlias: (key: string) => string;
  getHostDisplayName: (key: string, fallback: string) => string;
  setHostAlias: (key: string, alias: string, original?: string) => void;
  openHostAliasModal: (key: string, original: string) => void;
  onSshSessionsChanged?: () => void;
  onOpenFileTransferSession?: (sessionId: string, cwd: string) => void;
  getSftpDownloadPrefs?: () => {
    defaultDir: string;
    globalDir: string;
    globalNoPrompt: boolean;
    sessionPrefs: Record<string, SftpSessionDownloadPref>;
  };
  saveSftpSessionDownloadPref?: (sessionKey: string, pref: SftpSessionDownloadPref) => Promise<void>;
  onOpenFileTransfer?: (target: {
    host: string;
    hostname: string;
    port: number;
    isTailscale: boolean;
    sshOpen: boolean;
    rustdeskOpen: boolean;
    rustdeskPort: number;
  }) => void;
  detachedWindowLabel?: string | null;
}

const HOME_TAB_ID = "__home__";
const TUI_RESET_SEQ =
  "\x1b[?1049l\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?1015l\x1b[?1004l\x1b[?2004l\x1b[?25h\x1b[0m";

interface TermSession {
  id: string;
  kind: "ssh" | "local";
  label: string;
  hostname: string;
  host: string;
  port: number;
  username: string;
  closed: boolean;
  reconnecting: boolean;
  reconnectReq?: SshConnectRequest;
  autoReconnectTimer?: number | null;
  autoReconnectAttempts?: number;
  savedSessionId?: string;
  activeTunnelsSpec?: Array<{ localPort: number; remoteHost: string; remotePort: number; label: string }>;
  sftpReady: boolean;
  homeDir: string;
  cwd: string;
  entries: SftpEntry[];
  selectedPath: string | null;
  selectedPaths: Set<string>;
  lastSelectedPath: string | null;
  showHidden: boolean;
  followCwd: boolean;
  cwdTailBuf: string;
  cwdDebounceTimer: number | null;
  metrics: SshMetricsEvent | null;
  term: Terminal;
  fit: FitAddon;
  paneEl: HTMLDivElement;
  outputChunks: Uint8Array[];
  outputBytes: number;
}

type LineEnding = "crlf" | "lf" | "cr";

let localProfiles: LocalShellProfile[] = [];
let sshConfigAliases: SshConfigCandidate[] = [];
const extModifiedQueue: SftpExternalModifiedEvent[] = [];
let extPromptOpen = false;
const autosaveWatches = new Set<string>();
const autosaveSessions = new Set<string>();
let activeEditorBeforeClose: (() => boolean) | null = null;

let mountEl: HTMLElement | null = null;
let callbacks: WorkbenchCallbacks | null = null;
let initialized = false;
let sftpVisible = true;
let activeId: string | null = HOME_TAB_ID;
let showConnectModal = false;
let connecting = false;
let connectError = "";
let pendingOnConnected: ((sessionId: string) => void) | null = null;
let resizeObserver: ResizeObserver | null = null;
let homeSearch = "";
let homeSourceFilter: "all" | "tailscale" | "custom" = "all";
let homeProtoFilter: "all" | "ssh" | "rdp" | "direct" = "all";
let homeAvailFilter: "all" | "available" | "unavailable" = "all";
let homeSort: "online" | "recent" | "name" = "online";
const expandedHosts = new Set<string>();
const initializedCustomHosts = new Set<string>();
const refreshingCustomHosts = new Set<string>();
const hostChannelFilter = new Map<string, string>();
let sftpSortKey: "name" | "size" | "mtime" = "name";
let sftpSortAsc = true;
const MAX_OUTPUT_HISTORY_BYTES = 256 * 1024;
const detachedSessions = new Map<string, ActiveSshSessionSummary>();
const detachingIds = new Set<string>();
let detachedWindowLabel: string | null = null;
let sshAutoReconnectEnabled = false;

export function setTerminalSshAutoReconnect(enabled: boolean) {
  sshAutoReconnectEnabled = enabled;
}
let pendingPrefill: {
  protocol: "direct" | "rdp" | "ssh";
  hostname: string;
  host: string;
  port: number;
  username: string;
  label: string;
  startupShell: string;
  rdpQuality: string;
  targetOs: string;
  authType: "auto" | "key" | "password";
  keyPath: string;
  detectedKeys: string[];
  credentialId: string;
  deviceKeyId: string;
  isCustomHost: boolean;
  linkedHost: string | null;
  explicitStandalone: boolean;
  proxyJump: string;
  identitiesOnly: boolean;
  savedSessionId: string;
  fallbackSessionId: string;
  configCandidates: SshConfigCandidate[];
  knownUsers: string[];
} = {
  protocol: "ssh",
  hostname: "",
  host: "",
  port: 22,
  username: "",
  label: "",
  startupShell: "default",
  rdpQuality: "smooth",
  targetOs: "",
  authType: "auto",
  keyPath: "",
  detectedKeys: [],
  credentialId: "",
  deviceKeyId: "",
  isCustomHost: false,
  linkedHost: null,
  explicitStandalone: false,
  proxyJump: "",
  identitiesOnly: false,
  savedSessionId: "",
  fallbackSessionId: "",
  configCandidates: [],
  knownUsers: [],
};

interface KnownHostChoice {
  key: string;
  label: string;
  host: string;
  port: number;
  hostname: string;
  linkedHost: string | null;
  targetOs: string;
  isCustomHost: boolean;
}

function collectKnownHostChoices(protocol: "direct" | "rdp" | "ssh"): KnownHostChoice[] {
  const peers = callbacks?.getPeers() ?? [];
  const sessionsList = callbacks?.getVault()?.sessions ?? [];
  const choices: KnownHostChoice[] = [];
  const seen = new Set<string>();

  for (const p of peers) {
    const ports = callbacks?.getPeerPorts(p.hostname) ?? { rustdesk: 21118, rdp: 3389, ssh: 22 };
    const port = protocol === "direct" ? ports.rustdesk : protocol === "rdp" ? ports.rdp : ports.ssh;
    const displayName = callbacks?.getHostDisplayName(p.hostname, p.hostname) || p.hostname;
    const key = `ts:${p.tailscaleIp}:${port}`;
    if (seen.has(key)) continue;
    seen.add(key);
    choices.push({
      key,
      label: `${displayName} (TS ${p.tailscaleIp}:${port})`,
      host: p.tailscaleIp,
      port,
      hostname: p.hostname,
      linkedHost: p.hostname,
      targetOs: p.os,
      isCustomHost: false,
    });
  }

  // Prefer registered channel endpoints matching protocol, plus unique custom hosts.
  const customSessions = sessionsList.filter((s) => s.isCustomHost || !isTailscaleIp(s.host));
  const sortedCustom = [...customSessions].sort((a, b) => {
    const aProto = a.protocol === protocol ? 0 : 1;
    const bProto = b.protocol === protocol ? 0 : 1;
    if (aProto !== bProto) return aProto - bProto;
    return Number(isChannelEndpointSession(b)) - Number(isChannelEndpointSession(a));
  });
  for (const s of sortedCustom) {
    const isSameProto = s.protocol === protocol;
    const port = isSameProto ? s.port : protocol === "rdp" ? 3389 : 22;
    const ownerTag = s.linkedHost || s.hostname || s.host;
    const key = `net:${s.host}:${port}:${ownerTag}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const linkedPeer = s.linkedHost ? peers.find((p) => p.hostname === s.linkedHost) : undefined;
    const aliasKey = linkedPeer ? linkedPeer.hostname : s.hostname || s.host;
    const fallbackName = linkedPeer ? linkedPeer.hostname : s.hostname || s.host;
    const displayName = callbacks?.getHostDisplayName(aliasKey, fallbackName) || fallbackName;
    choices.push({
      key,
      label: `${displayName} (NET ${s.host}:${port})`,
      host: s.host,
      port,
      hostname: linkedPeer ? linkedPeer.hostname : s.hostname || s.host,
      linkedHost: linkedPeer ? linkedPeer.hostname : s.linkedHost ?? null,
      targetOs: linkedPeer?.os ?? "",
      isCustomHost: true,
    });
  }

  return choices;
}

function resolveHostOwnership(
  targetIp: string,
  targetPort: number,
  fallbackHostname: string,
  explicitLinkedHost: string | null | undefined,
  explicitStandalone = false
): { hostname: string; linkedHost: string | null; isCustomHost: boolean } {
  const ip = targetIp.trim();
  const peers = callbacks?.getPeers() ?? [];
  const sessionsList = callbacks?.getVault()?.sessions ?? [];

  const matchedPeer = peers.find((p) => p.tailscaleIp === ip);
  if (matchedPeer) {
    return { hostname: matchedPeer.hostname, linkedHost: matchedPeer.hostname, isCustomHost: false };
  }
  if (explicitLinkedHost) {
    return { hostname: explicitLinkedHost, linkedHost: explicitLinkedHost, isCustomHost: true };
  }
  if (explicitStandalone) {
    return {
      hostname: fallbackHostname || ip,
      linkedHost: null,
      isCustomHost: !isTailscaleIp(ip),
    };
  }
  // Exact (host, port) match first so distinct NAT hosts behind one public IP never collide.
  const exactPortMatches = sessionsList.filter((s) => s.host === ip && s.port === targetPort);
  if (exactPortMatches.length > 0) {
    const preferred =
      exactPortMatches.find((s) => !s.linkedHost && fallbackHostname && s.hostname === fallbackHostname) ||
      exactPortMatches.find((s) => !s.linkedHost) ||
      exactPortMatches[0];
    if (preferred.linkedHost) {
      return { hostname: preferred.linkedHost, linkedHost: preferred.linkedHost, isCustomHost: true };
    }
    return {
      hostname: preferred.hostname || fallbackHostname || ip,
      linkedHost: null,
      isCustomHost: !isTailscaleIp(ip),
    };
  }
  // Only inherit by bare IP when exactly one owner exists for that IP.
  const sameIp = sessionsList.filter((s) => s.host === ip);
  const uniqueOwners = new Set(
    sameIp.map((s) => (s.linkedHost ? `peer:${s.linkedHost}` : `custom:${s.hostname || s.host}`))
  );
  if (uniqueOwners.size === 1) {
    const only = sameIp[0];
    if (only.linkedHost) {
      return { hostname: only.linkedHost, linkedHost: only.linkedHost, isCustomHost: true };
    }
    return {
      hostname: only.hostname || fallbackHostname || ip,
      linkedHost: null,
      isCustomHost: !isTailscaleIp(ip),
    };
  }
  return {
    hostname: fallbackHostname || ip,
    linkedHost: null,
    isCustomHost: !isTailscaleIp(ip),
  };
}

function isSessionReachable(s: SavedSession): boolean {
  const peers = callbacks?.getPeers() ?? [];
  if (isTailscaleIp(s.host)) {
    const peer = peers.find((p) => p.tailscaleIp === s.host);
    if (peer) {
      if (!peer.online) return false;
      const ports = callbacks?.getPeerPorts(peer.hostname) ?? { rustdesk: 21118, rdp: 3389, ssh: 22 };
      const probe = callbacks?.getPeerProbe(peer.tailscaleIp);
      if (probe) {
        if (s.protocol === "direct" && s.port === ports.rustdesk) return probe.rustdeskOpen;
        if (s.protocol === "rdp" && s.port === ports.rdp) return probe.rdpOpen;
        if (s.protocol === "ssh" && s.port === ports.ssh) return probe.sshOpen;
      }
      const ep = callbacks?.getEndpointProbe(s.host, s.port);
      return ep !== false;
    }
  }
  const ep = callbacks?.getEndpointProbe(s.host, s.port);
  return ep !== false;
}

function buildLocalSshCommand(
  profile: LocalShellProfile,
  sess: SavedSession,
  keyPath?: string | null
): string {
  const parts: string[] = ["ssh"];
  if (sess.port && sess.port !== 22) {
    parts.push("-p", String(sess.port));
  }
  const kp = (keyPath ?? "").trim();
  if (kp) {
    if (profile.kind === "wsl") {
      const m = kp.match(/^([a-zA-Z]):[\\/](.*)$/);
      const wslPath = m ? `/mnt/${m[1].toLowerCase()}/${m[2].replace(/\\/g, "/")}` : kp;
      parts.push("-i", `'${wslPath.replace(/'/g, "'\\''")}'`);
    } else if (profile.kind === "cmd") {
      parts.push("-i", `"${kp.replace(/"/g, '""')}"`);
    } else if (profile.kind === "powershell" || profile.kind === "pwsh") {
      parts.push("-i", `'${kp.replace(/'/g, "''")}'`);
    } else {
      parts.push("-i", `'${kp.replace(/'/g, "'\\''")}'`);
    }
  }
  const target = `${sess.username ? `${sess.username}@` : ""}${sess.host}`;
  parts.push(target);
  return parts.join(" ");
}

function isChannelEndpointSession(s: SavedSession): boolean {
  return !s.username.trim() && !s.credentialId && !s.deviceKeyId;
}

function buildShellOptionsHtml(targetOs: string, selected: string): string {
  const os = (targetOs || "").toLowerCase();
  const opt = (val: string, label: string) =>
    `<option value="${val}" ${selected === val ? "selected" : ""}>${esc(label)}</option>`;
  const winOpts = [
    opt("powershell", "PowerShell"),
    opt("pwsh", "PowerShell 7"),
    opt("cmd", "CMD"),
  ].join("");
  const posixOpts = [
    opt("bash", "Bash"),
    opt("zsh", "Zsh"),
    opt("fish", "Fish"),
    opt("sh", "Sh"),
  ].join("");
  if (os.includes("win")) {
    return opt("default", t("term.shell_default")) + winOpts;
  }
  if (os.includes("linux") || os.includes("mac") || os.includes("darwin") || os.includes("bsd")) {
    return opt("default", t("term.shell_default")) + posixOpts;
  }
  return (
    opt("default", t("term.shell_default")) +
    `<optgroup label="Linux / macOS">${posixOpts}</optgroup>` +
    `<optgroup label="Windows">${winOpts}</optgroup>`
  );
}

function formatAutoLabel(
  username: string,
  host: string,
  hostname: string,
  port: number,
  defaultPort: number,
  customLabel?: string
): string {
  const custom = (customLabel ?? "").trim();
  if (custom) return custom;
  const base = (hostname || host).trim();
  const portSuffix = port && port !== defaultPort ? `:${port}` : "";
  const u = username.trim();
  return `${u ? `${u}@` : ""}${base}${portSuffix}`;
}

function matchConfigKeyForUser(candidates: SshConfigCandidate[], username: string): string {
  const u = username.trim().toLowerCase();
  const exact = candidates.find(
    (c) => c.identityFile && c.user && u && c.user.trim().toLowerCase() === u
  );
  if (exact?.identityFile) return exact.identityFile;
  const unpinned = candidates.find((c) => c.identityFile && !c.user);
  return unpinned?.identityFile ?? "";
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

const isMac = /mac/i.test(navigator.platform || navigator.userAgent);

const SFTP_ICONS = {
  up: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5"/><polyline points="5 12 12 5 19 12"/></svg>`,
  home: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5L12 3l9 7.5"/><path d="M5 9.5V20h14V9.5"/></svg>`,
  refresh: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><polyline points="21 3 21 8 16 8"/></svg>`,
  mkdir: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/><line x1="12" y1="11" x2="12" y2="17"/><line x1="9" y1="14" x2="15" y2="14"/></svg>`,
  upload: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>`,
  download: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`,
  eye: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>`,
  eyeOff: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.94 10.94 0 0 1 12 19c-7 0-11-7-11-7a21.77 21.77 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a21.7 21.7 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>`,
  folder: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>`,
  file: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>`,
  link: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>`,
  trash: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>`,
  rename: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>`,
  copy: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`,
  terminal: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>`,
  info: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>`,
  sliders: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/></svg>`,
  paste: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><rect x="8" y="2" width="8" height="4" rx="1"/></svg>`,
  clear: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M8 6V4h8v2"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>`,
  chevronLeft: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>`,
  chevronRight: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>`,
  popOut: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>`,
  mergeIn: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 14 10 14 10 20"/><line x1="3" y1="21" x2="10" y2="14"/><path d="M20 10V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v5"/></svg>`,
  chevronDown: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>`,
  plus: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>`,
  tunnel: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg>`,
  monitor: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>`,
  search: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>`,
  filePlus: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="12" y1="18" x2="12" y2="12"/><line x1="9" y1="15" x2="15" y2="15"/></svg>`,
  edit: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>`,
  externalLink: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>`,
  osWin: `<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M2 5.4l8.3-1.2v8H2V5.4zm9.3-1.3L22 2.5v9.7H11.3V4.1zM2 13.2h8.3v8L2 20v-6.8zm9.3 0H22v9.7l-10.7-1.6v-8.1z"/></svg>`,
  osLinux: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2a4 4 0 0 0-4 4v3c-1.8 1.8-3 4.2-3 6.5 0 2.5 1.5 3.5 3 3.5 1 0 2 .8 4 .8s3-.8 4-.8c1.5 0 3-1 3-3.5 0-2.3-1.2-4.7-3-6.5V6a4 4 0 0 0-4-4z"/><circle cx="10.5" cy="7" r=".6" fill="currentColor"/><circle cx="13.5" cy="7" r=".6" fill="currentColor"/></svg>`,
  osMac: `<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M16.4 12.6c0-2.3 1.9-3.4 2-3.5-1.1-1.6-2.8-1.8-3.4-1.8-1.4-.1-2.8.8-3.5.8-.7 0-1.9-.8-3-.8-1.6 0-3 .9-3.8 2.3-1.6 2.8-.4 7 1.2 9.2.8 1.1 1.7 2.3 2.9 2.3 1.2 0 1.6-.8 3-.8 1.4 0 1.8.8 3 .8 1.3 0 2.1-1.1 2.9-2.2.9-1.3 1.3-2.6 1.3-2.7-.1 0-2.6-1-2.6-3.6zM14.1 5.8c.6-.8 1.1-1.9 1-3-.9 0-2.1.6-2.7 1.4-.6.7-1.1 1.8-1 2.9 1 .1 2.1-.5 2.7-1.3z"/></svg>`,
  laptop: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="12" rx="2"/><line x1="2" y1="20" x2="22" y2="20"/></svg>`,
  transfer: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="16 3 21 3 21 8"/><line x1="4" y1="20" x2="21" y2="3"/><polyline points="21 16 21 21 16 21"/><line x1="15" y1="15" x2="21" y2="21"/><line x1="4" y1="4" x2="9" y2="9"/></svg>`,
};

function detectLineEnding(text: string): LineEnding {
  let crlf = 0;
  let lf = 0;
  let cr = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (ch === 13) {
      if (text.charCodeAt(i + 1) === 10) {
        crlf++;
        i++;
      } else {
        cr++;
      }
    } else if (ch === 10) {
      lf++;
    }
  }
  if (crlf > lf && crlf >= cr) return "crlf";
  if (cr > lf && cr > crlf) return "cr";
  return "lf";
}

function applyLineEnding(text: string, eol: LineEnding): string {
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (eol === "crlf") return normalized.replace(/\n/g, "\r\n");
  if (eol === "cr") return normalized.replace(/\n/g, "\r");
  return normalized;
}

function writeToSession(s: TermSession, data: string) {
  if (s.closed) return;
  if (s.kind === "local") {
    void invoke("local_shell_write", { sessionId: s.id, data });
  } else {
    void invoke("ssh_write", { sessionId: s.id, data });
  }
}

function writeBinaryToSession(s: TermSession, data: string) {
  if (s.closed || !data) return;
  const bytes = new Array<number>(data.length);
  for (let i = 0; i < data.length; i++) {
    bytes[i] = data.charCodeAt(i) & 0xff;
  }
  if (s.kind === "local") {
    void invoke("local_shell_write_bytes", { sessionId: s.id, data: bytes });
  } else {
    void invoke("ssh_write_bytes", { sessionId: s.id, data: bytes });
  }
}

const sessions = new Map<string, TermSession>();
// Buffers early ssh-output chunks (e.g. PAM /etc/motd banners) arriving before xterm mounts.
const earlyOutputQueue = new Map<string, string[]>();

function esc(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function appendSessionOutputHistory(s: TermSession, chunk: Uint8Array) {
  if (!chunk || chunk.length === 0) return;
  s.outputChunks.push(chunk);
  s.outputBytes += chunk.length;
  while (s.outputBytes > MAX_OUTPUT_HISTORY_BYTES && s.outputChunks.length > 1) {
    const dropped = s.outputChunks.shift();
    if (dropped) s.outputBytes -= dropped.length;
  }
}

function serializeOutputHistoryB64(s: TermSession): string {
  if (s.outputBytes === 0) return "";
  const combined = new Uint8Array(s.outputBytes);
  let offset = 0;
  for (const c of s.outputChunks) {
    combined.set(c, offset);
    offset += c.length;
  }
  return bytesToBase64(combined);
}

function buildHandoffFromSession(s: TermSession): DetachedTermHandoff {
  const dlPrefs = callbacks?.getSftpDownloadPrefs?.();
  return {
    sessionId: s.id,
    kind: s.kind,
    label: s.label,
    hostname: s.hostname,
    host: s.host,
    port: s.port,
    username: s.username,
    closed: s.closed,
    sftpReady: s.sftpReady,
    homeDir: s.homeDir,
    cwd: s.cwd,
    showHidden: s.showHidden,
    followCwd: s.followCwd,
    serializedBufferB64: serializeOutputHistoryB64(s),
    reconnectReq: s.reconnectReq ? { ...s.reconnectReq } : null,
    theme: document.documentElement.dataset.theme || null,
    language: getActiveLocaleCode() || null,
    terminalFontSize: callbacks?.getTerminalFontSize() || 13,
    defaultDownloadDir: dlPrefs?.defaultDir || null,
    sftpDownloadDir: dlPrefs?.globalDir || null,
    sftpDownloadNoPrompt: dlPrefs?.globalNoPrompt ?? null,
  };
}

function moveSessionTab(id: string, delta: number) {
  const entries = Array.from(sessions.entries());
  const idx = entries.findIndex(([k]) => k === id);
  if (idx < 0) return;
  const target = idx + delta;
  if (target < 0 || target >= entries.length) return;
  const [item] = entries.splice(idx, 1);
  entries.splice(target, 0, item);
  sessions.clear();
  for (const [k, v] of entries) sessions.set(k, v);
  renderTabs();
}

function reorderSessionsFromDom() {
  const tabsEl = mountEl?.querySelector<HTMLElement>("#term-tabs");
  if (!tabsEl) return;
  const orderedIds = Array.from(tabsEl.querySelectorAll<HTMLElement>("[data-term-tab]"))
    .map((el) => el.dataset.termTab || "")
    .filter((id) => sessions.has(id));
  if (orderedIds.length !== sessions.size) return;
  const nextEntries: Array<[string, TermSession]> = orderedIds.map((id) => [id, sessions.get(id)!]);
  sessions.clear();
  for (const [k, v] of nextEntries) sessions.set(k, v);
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatModeSymbolic(mode: number | null): string {
  if (mode === null) return "—";
  const perm = mode & 0o777;
  const bits = [0o400, 0o200, 0o100, 0o040, 0o020, 0o010, 0o004, 0o002, 0o001];
  const chars = "rwxrwxrwx";
  let sym = "";
  for (let i = 0; i < 9; i++) {
    sym += perm & bits[i] ? chars[i] : "-";
  }
  return `${sym} (${perm.toString(8).padStart(3, "0")})`;
}

function formatMtime(mtime: number | null): string {
  if (!mtime) return "—";
  return new Date(mtime * 1000).toLocaleString();
}

function isWindowsSftpPath(p: string): boolean {
  return /^\/[A-Za-z]:(\/|$)/.test(p) || /^[A-Za-z]:[\\/]/.test(p);
}

function formatDisplayRemotePath(p: string): string {
  const raw = p.trim();
  if (!raw) return "/";
  const winMatch = raw.match(/^\/?([A-Za-z]):(?:\/(.*))?$/);
  if (winMatch) {
    const drive = winMatch[1].toUpperCase();
    const rest = (winMatch[2] ?? "").replace(/\/+/g, "\\").replace(/\\+$/, "");
    return rest ? `${drive}:\\${rest}` : `${drive}:\\`;
  }
  if (/^[A-Za-z]:\\/.test(raw)) {
    const drive = raw[0].toUpperCase();
    const rest = raw.slice(2).replace(/\\+/g, "\\").replace(/\\+$/, "");
    return rest ? `${drive}:${rest}` : `${drive}:\\`;
  }
  return raw.length > 1 ? raw.replace(/\/+$/, "") : raw;
}

function toSftpRequestPath(input: string): string {
  const raw = input.trim();
  if (!raw) return "/";
  const winMatch = raw.match(/^([A-Za-z]):(?:[\\/](.*))?$/);
  if (winMatch) {
    const drive = winMatch[1].toUpperCase();
    const rest = (winMatch[2] ?? "").replace(/\\+/g, "/").replace(/^\/+|\/+$/g, "");
    return rest ? `/${drive}:/${rest}` : `/${drive}:/`;
  }
  return raw;
}

function joinRemotePath(dir: string, name: string): string {
  const clean = dir.replace(/\/+$/, "");
  if (/^\/[A-Za-z]:$/.test(clean)) {
    return `${clean}/${name}`;
  }
  return clean ? `${clean}/${name}` : `/${name}`;
}

function shellQuotePath(path: string): string {
  if (isWindowsSftpPath(path)) {
    const winPath = formatDisplayRemotePath(path);
    if (/[\s&|<>^%()]/.test(winPath)) {
      return `"${winPath.replace(/"/g, '\\"')}"`;
    }
    return winPath;
  }
  if (/^[A-Za-z0-9._/@:+-]+$/.test(path)) {
    return path;
  }
  return `'${path.replace(/'/g, "'\\''")}'`;
}

function splitNameExt(filename: string): { stem: string; ext: string } {
  const dot = filename.lastIndexOf(".");
  if (dot <= 0) return { stem: filename, ext: "" };
  return { stem: filename.slice(0, dot), ext: filename.slice(dot) };
}

function parentDir(path: string): string {
  const cleaned = path.replace(/\/+$/, "");
  if (/^\/[A-Za-z]:$/.test(cleaned)) return `${cleaned}/`;
  if (!cleaned || cleaned === "/") return "/";
  const idx = cleaned.lastIndexOf("/");
  if (idx <= 0) return "/";
  const parent = cleaned.slice(0, idx);
  return /^\/[A-Za-z]:$/.test(parent) ? `${parent}/` : parent;
}

function normalizeRemotePath(raw: string, homeDir: string): string | null {
  let p = raw.trim().replace(/[)\],;]+$/, "");
  if (!p || p.length > 300 || /[\x00-\x1f"'`<>]/.test(p)) return null;
  if (/^[A-Za-z]:[\\/]/.test(p) || /^[A-Za-z]:$/.test(p)) {
    return toSftpRequestPath(p);
  }
  if (p === "~") {
    p = homeDir || "/";
  } else if (p.startsWith("~/")) {
    const base = (homeDir || "/").replace(/\/+$/, "");
    p = `${base}${p.slice(1)}`;
  }
  if (!p.startsWith("/")) return null;
  if (/^\/[A-Za-z]:\/?$/.test(p)) return `${p.slice(0, 3)}/`;
  return p.length > 1 ? p.replace(/\/+$/, "") : p;
}

function extractTerminalCwd(combined: string, homeDir: string): string | null {
  // Tier 1: OSC 7 (file://host/path)
  const osc7Matches = Array.from(combined.matchAll(/\x1b\]7;file:\/\/[^/]*(\/[^\x07\x1b]*)(?:\x07|\x1b\\)/g));
  if (osc7Matches.length > 0) {
    const raw = osc7Matches[osc7Matches.length - 1][1];
    try {
      const dec = normalizeRemotePath(decodeURIComponent(raw), homeDir);
      if (dec) return dec;
    } catch {
      const fallback = normalizeRemotePath(raw, homeDir);
      if (fallback) return fallback;
    }
  }

  // Tier 2: OSC 0 / OSC 2 window title (e.g. "user@host: ~/projects")
  const titleMatches = Array.from(combined.matchAll(/\x1b\](?:0|2);([^\x07\x1b]*)(?:\x07|\x1b\\)/g));
  if (titleMatches.length > 0) {
    const title = titleMatches[titleMatches.length - 1][1];
    const tm = title.match(/:\s*(~(?:\/[^\r\n]*)?|\/[^\r\n]*)\s*$/);
    if (tm) {
      const fromTitle = normalizeRemotePath(tm[1], homeDir);
      if (fromTitle) return fromTitle;
    }
  }

  // Tier 3: Standard POSIX or Windows CMD/PowerShell prompt
  const stripped = combined
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");
  const lines = stripped.split(/\r?\n/);
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 3); i--) {
    const line = lines[i].trimEnd();
    if (!line) continue;
    const winPm = line.match(/(?:^|\s)(?:PS\s+)?([A-Za-z]:\\[^>*?"<>|\r\n]*)>\s*$/);
    if (winPm) {
      return normalizeRemotePath(winPm[1], homeDir);
    }
    const pm = line.match(/(?:^|\s)[A-Za-z0-9._-]+@[A-Za-z0-9._-]+:(~(?:\/[^$#\r\n]*)?|\/[^$#\r\n]*)\s*[$#]\s*$/);
    if (pm) {
      return normalizeRemotePath(pm[1], homeDir);
    }
    break;
  }

  return null;
}

function notifyCount() {
  let alive = 0;
  sessions.forEach((s) => {
    if (!s.closed) alive++;
  });
  callbacks?.onSessionCountChange(alive + detachedSessions.size);
}

function fitActiveSession() {
  if (!activeId || !mountEl || mountEl.classList.contains("hidden")) return;
  const s = sessions.get(activeId);
  if (!s) return;
  requestAnimationFrame(() => {
    try {
      s.fit.fit();
      if (!s.closed) {
        if (s.kind === "local") {
          void invoke("local_shell_resize", {
            sessionId: s.id,
            cols: s.term.cols,
            rows: s.term.rows,
          });
        } else {
          void invoke("ssh_resize", {
            sessionId: s.id,
            cols: s.term.cols,
            rows: s.term.rows,
          });
        }
      }
    } catch {
      // Ignore layout fit errors while hidden
    }
  });
}

function getModalContainer(): HTMLElement | null {
  return callbacks?.getModalRoot() ?? mountEl;
}

function closeContextMenu() {
  mountEl?.querySelector("#sftp-ctx-menu")?.remove();
  mountEl?.querySelector("#sftp-ctx-submenu")?.remove();
  document.querySelector("#sftp-ctx-menu")?.remove();
  document.querySelector("#sftp-ctx-submenu")?.remove();
}

function closeSubModal(force = false) {
  if (!force && activeEditorBeforeClose && !activeEditorBeforeClose()) {
    return;
  }
  activeEditorBeforeClose = null;
  const host = getModalContainer()?.querySelector<HTMLElement>("#term-sub-modal");
  if (host) {
    host.classList.add("hidden");
    host.innerHTML = "";
  }
}

function showSubModal(html: string): HTMLElement | null {
  activeEditorBeforeClose = null;
  const host = getModalContainer()?.querySelector<HTMLElement>("#term-sub-modal");
  if (!host) return null;
  host.innerHTML = `<div class="modal-backdrop" id="term-sub-backdrop">${html}</div>`;
  host.classList.remove("hidden");
  bindBackdropClose(host.querySelector<HTMLElement>("#term-sub-backdrop"), () => closeSubModal());
  host.querySelectorAll("[data-sub-close]").forEach((el) => {
    el.addEventListener("click", () => closeSubModal());
  });
  return host;
}

function sendPathToTerminal(s: TermSession, remotePath: string) {
  if (s.closed) return;
  const quoted = shellQuotePath(remotePath);
  writeToSession(s, `${quoted} `);
  s.term.focus();
  callbacks?.showToast(t("term.sftp_path_sent"));
}

function placeContextMenu(menu: HTMLElement, x: number, y: number) {
  if (!mountEl) return;
  mountEl.appendChild(menu);
  const rect = menu.getBoundingClientRect();
  const left = Math.min(x, window.innerWidth - rect.width - 8);
  const top = Math.min(y, window.innerHeight - rect.height - 8);
  menu.style.left = `${Math.max(8, left)}px`;
  menu.style.top = `${Math.max(8, top)}px`;
}

function openTerminalContextMenu(s: TermSession, x: number, y: number) {
  closeContextMenu();
  const hasSel = s.term.hasSelection();
  const copyKbd = isMac ? "Cmd+C" : "Ctrl+Shift+C";
  const pasteKbd = isMac ? "Cmd+V" : "Ctrl+Shift+V";
  const menu = document.createElement("div");
  menu.id = "sftp-ctx-menu";
  menu.className = "sftp-ctx-menu";
  menu.innerHTML = `
    ${
      s.kind === "ssh" && s.closed && s.reconnectReq
        ? `<button class="sftp-ctx-item" data-tctx="reconnect" ${s.reconnecting ? "disabled" : ""}>${SFTP_ICONS.refresh}<span>${esc(t("term.reconnect_btn"))}</span><span class="sftp-ctx-kbd">R</span></button><div class="sftp-ctx-sep"></div>`
        : ""
    }
    <button class="sftp-ctx-item" data-tctx="copy" ${hasSel ? "" : "disabled"}>${SFTP_ICONS.copy}<span>${esc(t("term.ctx_copy"))}</span><span class="sftp-ctx-kbd">${copyKbd}</span></button>
    <button class="sftp-ctx-item" data-tctx="paste" ${s.closed ? "disabled" : ""}>${SFTP_ICONS.paste}<span>${esc(t("term.ctx_paste"))}</span><span class="sftp-ctx-kbd">${pasteKbd}</span></button>
    <div class="sftp-ctx-sep"></div>
    <button class="sftp-ctx-item" data-tctx="select-all">${SFTP_ICONS.info}<span>${esc(t("term.ctx_select_all"))}</span></button>
    <button class="sftp-ctx-item" data-tctx="clear">${SFTP_ICONS.clear}<span>${esc(t("term.ctx_clear"))}</span></button>
    <button class="sftp-ctx-item" data-tctx="reset">${SFTP_ICONS.refresh}<span>${esc(t("term.ctx_reset"))}</span></button>
  `;
  placeContextMenu(menu, x, y);

  menu.querySelectorAll<HTMLElement>("[data-tctx]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const act = btn.dataset.tctx;
      closeContextMenu();
      if (act === "reconnect") {
        void reconnectSession(s);
        return;
      }
      if (act === "copy") {
        const txt = s.term.getSelection();
        if (txt) {
          await navigator.clipboard.writeText(txt);
          s.term.clearSelection();
          callbacks?.showToast(t("msg.copied_text"));
        }
      } else if (act === "paste") {
        if (!s.closed) {
          try {
            const txt = await navigator.clipboard.readText();
            if (txt) writeToSession(s, txt);
          } catch {
            // Ignore clipboard read error
          }
        }
      } else if (act === "select-all") {
        s.term.selectAll();
      } else if (act === "clear") {
        s.term.write("\x1b[2J\x1b[3J\x1b[H");
        s.term.clear();
      } else if (act === "reset") {
        s.term.write(TUI_RESET_SEQ);
        s.term.reset();
      }
      s.term.focus();
    });
  });
}

function openSftpBlankContextMenu(s: TermSession, x: number, y: number) {
  closeContextMenu();
  const menu = document.createElement("div");
  menu.id = "sftp-ctx-menu";
  menu.className = "sftp-ctx-menu";
  menu.innerHTML = `
    <button class="sftp-ctx-item" data-bctx="refresh">${SFTP_ICONS.refresh}<span>${esc(t("term.sftp_refresh"))}</span></button>
    <button class="sftp-ctx-item" data-bctx="new-file">${SFTP_ICONS.filePlus}<span>${esc(t("term.sftp_new_file"))}</span></button>
    <button class="sftp-ctx-item" data-bctx="mkdir">${SFTP_ICONS.mkdir}<span>${esc(t("term.sftp_mkdir"))}</span></button>
    <button class="sftp-ctx-item" data-bctx="upload">${SFTP_ICONS.upload}<span>${esc(t("term.sftp_upload"))}</span></button>
    <div class="sftp-ctx-sep"></div>
    <button class="sftp-ctx-item" data-bctx="copy-cwd">${SFTP_ICONS.copy}<span>${esc(t("term.ctx_copy_cwd"))}</span></button>
    <button class="sftp-ctx-item" data-bctx="copy-cwd-term">${SFTP_ICONS.terminal}<span>${esc(t("term.ctx_copy_cwd_to_term"))}</span></button>
  `;
  placeContextMenu(menu, x, y);

  menu.querySelectorAll<HTMLElement>("[data-bctx]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const act = btn.dataset.bctx;
      closeContextMenu();
      if (act === "refresh") {
        await loadSftpDir(s.id, s.cwd);
      } else if (act === "new-file") {
        await promptCreateNewFile(s, s.cwd);
      } else if (act === "mkdir") {
        const name = window.prompt(t("term.sftp_mkdir_prompt"));
        if (!name || !name.trim()) return;
        const target = joinRemotePath(s.cwd, name.trim());
        try {
          await invoke("sftp_mkdir", { sessionId: s.id, path: target });
          await loadSftpDir(s.id, s.cwd);
        } catch (err) {
          callbacks?.showToast(String(err), true);
        }
      } else if (act === "upload") {
        mountEl?.querySelector<HTMLInputElement>("#sftp-file-input")?.click();
      } else if (act === "copy-cwd") {
        await navigator.clipboard.writeText(formatDisplayRemotePath(s.cwd));
        callbacks?.showToast(t("term.sftp_path_copied"));
      } else if (act === "copy-cwd-term") {
        sendPathToTerminal(s, s.cwd);
      }
    });
  });
}

function openContextMenu(s: TermSession, entry: SftpEntry, x: number, y: number) {
  closeContextMenu();
  const multiEntries = s.entries.filter((e) => s.selectedPaths.has(e.path));
  const isMulti = multiEntries.length > 1 && s.selectedPaths.has(entry.path);
  const menu = document.createElement("div");
  menu.id = "sftp-ctx-menu";
  menu.className = "sftp-ctx-menu";
  if (isMulti) {
    const dlLabel = t("ft.btn_receive_count", { count: multiEntries.length }).replace(/^←\s*/, "");
    menu.innerHTML = `
    <button class="sftp-ctx-item" data-ctx="download">${SFTP_ICONS.download}<span>${esc(dlLabel)}</span></button>
    <div class="sftp-ctx-sep"></div>
    <button class="sftp-ctx-item danger" data-ctx="delete">${SFTP_ICONS.trash}<span>${esc(t("term.ctx_delete"))} (${multiEntries.length})</span></button>
  `;
  } else {
    menu.innerHTML = entry.isDir
      ? `
    <button class="sftp-ctx-item" data-ctx="open">${SFTP_ICONS.folder}<span>${esc(t("term.ctx_open"))}</span></button>
    <button class="sftp-ctx-item" data-ctx="new-file">${SFTP_ICONS.filePlus}<span>${esc(t("term.sftp_new_file"))}</span></button>
    <button class="sftp-ctx-item" data-ctx="download">${SFTP_ICONS.download}<span>${esc(t("term.ctx_download"))}</span></button>
    <div class="sftp-ctx-sep"></div>
    <button class="sftp-ctx-item danger" data-ctx="delete">${SFTP_ICONS.trash}<span>${esc(t("term.ctx_delete"))}</span></button>
    <button class="sftp-ctx-item" data-ctx="rename">${SFTP_ICONS.rename}<span>${esc(t("term.ctx_rename"))}</span></button>
    <div class="sftp-ctx-sep"></div>
    <button class="sftp-ctx-item" data-ctx="copy-path">${SFTP_ICONS.copy}<span>${esc(t("term.ctx_copy_path"))}</span></button>
    <button class="sftp-ctx-item" data-ctx="copy-term">${SFTP_ICONS.terminal}<span>${esc(t("term.ctx_copy_to_term"))}</span></button>
    <div class="sftp-ctx-sep"></div>
    <button class="sftp-ctx-item" data-ctx="props">${SFTP_ICONS.info}<span>${esc(t("term.ctx_properties"))}</span></button>
    <button class="sftp-ctx-item" data-ctx="perms">${SFTP_ICONS.sliders}<span>${esc(t("term.ctx_permissions"))}</span></button>
  `
      : `
    <button class="sftp-ctx-item" data-ctx="open">${SFTP_ICONS.eye}<span>${esc(t("term.ctx_preview"))}</span></button>
    <button class="sftp-ctx-item" data-ctx="edit-builtin">${SFTP_ICONS.edit}<span>${esc(t("term.ctx_edit_builtin"))}</span></button>
    <button class="sftp-ctx-item" data-ctx="edit-external">${SFTP_ICONS.externalLink}<span>${esc(t("term.ctx_edit_external"))}</span></button>
    <button class="sftp-ctx-item" data-ctx="download">${SFTP_ICONS.download}<span>${esc(t("term.ctx_download"))}</span></button>
    <div class="sftp-ctx-sep"></div>
    <button class="sftp-ctx-item danger" data-ctx="delete">${SFTP_ICONS.trash}<span>${esc(t("term.ctx_delete"))}</span></button>
    <button class="sftp-ctx-item" data-ctx="rename">${SFTP_ICONS.rename}<span>${esc(t("term.ctx_rename"))}</span></button>
    <div class="sftp-ctx-sep"></div>
    <button class="sftp-ctx-item" data-ctx="copy-path">${SFTP_ICONS.copy}<span>${esc(t("term.ctx_copy_path"))}</span></button>
    <button class="sftp-ctx-item" data-ctx="copy-term">${SFTP_ICONS.terminal}<span>${esc(t("term.ctx_copy_to_term"))}</span></button>
    <div class="sftp-ctx-sep"></div>
    <button class="sftp-ctx-item" data-ctx="props">${SFTP_ICONS.info}<span>${esc(t("term.ctx_properties"))}</span></button>
    <button class="sftp-ctx-item" data-ctx="perms">${SFTP_ICONS.sliders}<span>${esc(t("term.ctx_permissions"))}</span></button>
  `;
  }
  placeContextMenu(menu, x, y);

  menu.querySelectorAll<HTMLElement>("[data-ctx]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const act = btn.dataset.ctx;
      closeContextMenu();
      if (act === "open") {
        await openSftpEntry(s, entry);
      } else if (act === "new-file") {
        await promptCreateNewFile(s, entry.path);
      } else if (act === "edit-builtin") {
        await openBuiltinEditor(s, entry.path, entry.name);
      } else if (act === "edit-external") {
        await openExternalEditor(s, entry.path);
      } else if (act === "download") {
        const targets = isMulti ? multiEntries : [entry];
        await downloadRemoteEntries(s, targets);
      } else if (act === "delete") {
        const targets = isMulti ? multiEntries : [entry];
        const ok =
          targets.length > 1
            ? window.confirm(t("term.sftp_delete_multi_confirm", { count: targets.length }))
            : window.confirm(t("term.sftp_delete_confirm", { name: entry.name }));
        if (!ok) return;
        for (const item of targets) {
          try {
            await invoke("sftp_delete", { sessionId: s.id, path: item.path, isDir: item.isDir });
            s.selectedPaths.delete(item.path);
            if (s.selectedPath === item.path) s.selectedPath = null;
          } catch (err) {
            callbacks?.showToast(String(err), true);
          }
        }
        await loadSftpDir(s.id, s.cwd);
      } else if (act === "rename") {
        const nextName = window.prompt(t("term.sftp_rename_prompt"), entry.name);
        if (!nextName || !nextName.trim() || nextName.trim() === entry.name) return;
        const target = joinRemotePath(parentDir(entry.path), nextName.trim());
        try {
          await invoke("sftp_rename", { sessionId: s.id, oldPath: entry.path, newPath: target });
          s.selectedPaths.delete(entry.path);
          s.selectedPaths.add(target);
          s.selectedPath = target;
          s.lastSelectedPath = target;
          await loadSftpDir(s.id, s.cwd);
        } catch (err) {
          callbacks?.showToast(String(err), true);
        }
      } else if (act === "copy-path") {
        await navigator.clipboard.writeText(formatDisplayRemotePath(entry.path));
        callbacks?.showToast(t("term.sftp_path_copied"));
      } else if (act === "copy-term") {
        sendPathToTerminal(s, entry.path);
      } else if (act === "props") {
        await showPropertiesModal(s, entry);
      } else if (act === "perms") {
        await showPermissionsModal(s, entry);
      }
    });
  });
}

async function openSftpEntry(s: TermSession, entry: SftpEntry) {
  if (entry.isDir) {
    await loadSftpDir(s.id, entry.path);
    return;
  }
  try {
    const content = await invoke<string>("sftp_read_text", {
      sessionId: s.id,
      path: entry.path,
    });
    showSubModal(`
      <div class="modal-dialog" style="width:min(720px,calc(100vw - 32px))">
        <div class="modal-head">
          <div>
            <h3 class="modal-title">${esc(t("term.preview_title"))} — ${esc(entry.name)}</h3>
            <p class="modal-sub mono">${esc(entry.path)}</p>
          </div>
          <button class="icon-btn" data-sub-close>×</button>
        </div>
        <div class="modal-body">
          <pre class="preview-pre">${esc(content)}</pre>
        </div>
        <div class="modal-footer">
          <button class="btn" id="preview-ext">${SFTP_ICONS.externalLink}<span>${esc(t("term.editor_open_external"))}</span></button>
          <button class="btn" id="preview-edit">${SFTP_ICONS.edit}<span>${esc(t("term.editor_btn_edit"))}</span></button>
          <button class="btn" id="preview-dl">${esc(t("term.ctx_download"))}</button>
          <button class="btn btn-primary" data-sub-close>${esc(t("term.btn_close"))}</button>
        </div>
      </div>
    `);
    const previewHost = getModalContainer();
    previewHost?.querySelector("#preview-ext")?.addEventListener("click", () => {
      closeSubModal(true);
      void openExternalEditor(s, entry.path);
    });
    previewHost?.querySelector("#preview-edit")?.addEventListener("click", () => {
      closeSubModal(true);
      void openBuiltinEditor(s, entry.path, entry.name, content);
    });
    previewHost?.querySelector("#preview-dl")?.addEventListener("click", () => {
      closeSubModal(true);
      void downloadRemoteEntries(s, [entry]);
    });
  } catch (err) {
    callbacks?.showToast(String(err), true);
  }
}

async function promptCreateNewFile(s: TermSession, targetDir: string) {
  const name = window.prompt(t("term.sftp_new_file_prompt"));
  if (!name || !name.trim()) return;
  const cleanName = name.trim();
  const remotePath = joinRemotePath(targetDir, cleanName);
  try {
    const exists = await invoke<boolean>("sftp_exists", {
      sessionId: s.id,
      path: remotePath,
    });
    if (exists && !window.confirm(t("term.sftp_new_file_exists_confirm", { name: cleanName }))) {
      return;
    }
    await invoke("sftp_write_text", {
      sessionId: s.id,
      path: remotePath,
      content: "",
    });
    if (targetDir === s.cwd) {
      await loadSftpDir(s.id, s.cwd);
    }
    await openBuiltinEditor(s, remotePath, cleanName, "");
  } catch (err) {
    callbacks?.showToast(String(err), true);
  }
}

async function openBuiltinEditor(
  s: TermSession,
  remotePath: string,
  filename: string,
  initialContent?: string
) {
  let content = initialContent;
  if (content === undefined) {
    try {
      content = await invoke<string>("sftp_read_text", {
        sessionId: s.id,
        path: remotePath,
      });
    } catch (err) {
      callbacks?.showToast(String(err), true);
      return;
    }
  }

  let eol: LineEnding = detectLineEnding(content);
  const initialNormalized = content.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  let savedNormalized = initialNormalized;
  let savedEol: LineEnding = eol;
  let dirty = false;

  const host = showSubModal(`
    <div class="modal-dialog editor-dialog">
      <div class="modal-head editor-head">
        <div class="editor-title-wrap">
          <h3 class="modal-title"><span id="ed-dirty-dot" class="editor-dirty hidden">●</span> ${esc(filename)}</h3>
          <p class="modal-sub mono">${esc(remotePath)}</p>
        </div>
        <div class="editor-head-actions">
          <div class="eol-group" role="group" aria-label="Line endings">
            <button type="button" class="eol-btn ${eol === "crlf" ? "active" : ""}" data-eol="crlf" title="Windows (CRLF)">${SFTP_ICONS.osWin}<span>CRLF</span></button>
            <button type="button" class="eol-btn ${eol === "lf" ? "active" : ""}" data-eol="lf" title="Linux / Unix (LF)">${SFTP_ICONS.osLinux}<span>LF</span></button>
            <button type="button" class="eol-btn ${eol === "cr" ? "active" : ""}" data-eol="cr" title="macOS Legacy (CR)">${SFTP_ICONS.osMac}<span>CR</span></button>
          </div>
          <button type="button" class="btn btn-sm" id="ed-open-ext" title="${esc(t("term.editor_open_external"))}">${SFTP_ICONS.externalLink}</button>
          <button type="button" class="icon-btn" id="ed-close-x">×</button>
        </div>
      </div>
      <div class="modal-body editor-body">
        <textarea id="rt-editor-area" class="editor-textarea mono" spellcheck="false"></textarea>
      </div>
      <div class="modal-footer editor-footer">
        <span class="editor-status mono" id="ed-status"></span>
        <div class="toolbar" style="gap:8px">
          <button type="button" class="btn" id="ed-cancel">${esc(t("term.btn_cancel"))}</button>
          <button type="button" class="btn btn-primary" id="ed-save">${esc(t("term.editor_save"))}</button>
        </div>
      </div>
    </div>
  `);
  if (!host) return;

  const textarea = host.querySelector<HTMLTextAreaElement>("#rt-editor-area");
  const dirtyDot = host.querySelector<HTMLElement>("#ed-dirty-dot");
  const statusEl = host.querySelector<HTMLElement>("#ed-status");
  if (!textarea) return;
  textarea.value = initialNormalized;

  const updateStatus = () => {
    dirty = textarea.value !== savedNormalized || eol !== savedEol;
    dirtyDot?.classList.toggle("hidden", !dirty);
    const lines = textarea.value.length === 0 ? 1 : textarea.value.split("\n").length;
    const eolLabel = eol === "crlf" ? "CRLF (Win)" : eol === "cr" ? "CR (Mac)" : "LF (Linux)";
    if (statusEl) {
      statusEl.textContent = t("term.editor_status", {
        lines: String(lines),
        chars: String(textarea.value.length),
        eol: eolLabel,
      });
    }
  };
  updateStatus();

  activeEditorBeforeClose = () => {
    if (!dirty) return true;
    return window.confirm(t("term.editor_unsaved_confirm"));
  };

  const doSave = async () => {
    const out = applyLineEnding(textarea.value, eol);
    try {
      await invoke("sftp_write_text", {
        sessionId: s.id,
        path: remotePath,
        content: out,
      });
      savedNormalized = textarea.value;
      savedEol = eol;
      updateStatus();
      callbacks?.showToast(t("term.editor_saved", { name: filename }));
      await loadSftpDir(s.id, s.cwd);
    } catch (err) {
      callbacks?.showToast(String(err), true);
    }
  };

  host.querySelectorAll<HTMLButtonElement>("[data-eol]").forEach((btn) => {
    btn.addEventListener("click", () => {
      eol = (btn.dataset.eol as LineEnding) || "lf";
      host.querySelectorAll("[data-eol]").forEach((b) => b.classList.toggle("active", b === btn));
      updateStatus();
    });
  });

  textarea.addEventListener("input", updateStatus);
  textarea.addEventListener("keydown", (ev) => {
    const mod = isMac ? ev.metaKey : ev.ctrlKey;
    if (mod && ev.key.toLowerCase() === "s") {
      ev.preventDefault();
      void doSave();
      return;
    }
    if (ev.key === "Tab") {
      ev.preventDefault();
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      textarea.value = textarea.value.slice(0, start) + "  " + textarea.value.slice(end);
      textarea.selectionStart = textarea.selectionEnd = start + 2;
      updateStatus();
    }
  });

  host.querySelector("#ed-save")?.addEventListener("click", () => void doSave());
  host.querySelector("#ed-cancel")?.addEventListener("click", () => closeSubModal());
  host.querySelector("#ed-close-x")?.addEventListener("click", () => closeSubModal());
  host.querySelector("#ed-open-ext")?.addEventListener("click", () => {
    if (!dirty || window.confirm(t("term.editor_unsaved_confirm"))) {
      closeSubModal(true);
      void openExternalEditor(s, remotePath);
    }
  });
  textarea.focus();
}

async function openExternalEditor(s: TermSession, remotePath: string) {
  const cfg = callbacks?.getExternalEditorConfig() ?? { preset: "system", path: "" };
  try {
    const info = await invoke<SftpExternalWatchInfo>("sftp_open_external_edit", {
      sessionId: s.id,
      remotePath,
      editorPreset: cfg.preset,
      editorPath: cfg.path,
    });
    callbacks?.showToast(t("term.ext_edit_opened", { name: info.filename }));
  } catch (err) {
    callbacks?.showToast(String(err), true);
  }
}

async function uploadExtWatch(ev: SftpExternalModifiedEvent) {
  try {
    await invoke("sftp_upload_external_edit", {
      sessionId: ev.sessionId,
      watchId: ev.watchId,
      remotePath: ev.remotePath,
      tempPath: ev.tempPath,
    });
    callbacks?.showToast(t("term.ext_edit_uploaded", { name: ev.filename }));
    const s = sessions.get(ev.sessionId);
    if (s && s.cwd === parentDir(ev.remotePath)) {
      void loadSftpDir(s.id, s.cwd);
    }
  } catch (err) {
    callbacks?.showToast(String(err), true);
  }
}

function processExtModifiedQueue() {
  if (extPromptOpen || extModifiedQueue.length === 0) return;
  const ev = extModifiedQueue.shift()!;
  if (autosaveWatches.has(ev.watchId) || autosaveSessions.has(ev.sessionId)) {
    void uploadExtWatch(ev).finally(() => processExtModifiedQueue());
    return;
  }

  extPromptOpen = true;
  const finish = () => {
    extPromptOpen = false;
    closeSubModal(true);
    processExtModifiedQueue();
  };

  const host = showSubModal(`
    <div class="modal-dialog" style="width:min(540px,calc(100vw - 32px))">
      <div class="modal-head">
        <h3 class="modal-title">${esc(t("term.ext_mod_title"))}</h3>
        <button class="icon-btn" id="extm-no-x">×</button>
      </div>
      <div class="modal-body">
        <p style="margin:0;font-size:13px;line-height:1.55">${esc(t("term.ext_mod_desc", { name: ev.filename, host: ev.host }))}</p>
        <p class="mono" style="margin:8px 0 0;font-size:11.5px;color:var(--text-muted);word-break:break-all">${esc(ev.remotePath)}</p>
      </div>
      <div class="modal-footer ext-confirm-actions">
        <button class="btn btn-primary btn-sm" id="extm-yes">${esc(t("term.ext_mod_yes"))}</button>
        <button class="btn btn-sm" id="extm-yes-all">${esc(t("term.ext_mod_yes_all"))}</button>
        <button class="btn btn-sm" id="extm-autosave">${esc(t("term.ext_mod_autosave"))}</button>
        <button class="btn btn-sm" id="extm-no">${esc(t("term.ext_mod_no"))}</button>
        <button class="btn btn-sm" id="extm-cancel">${esc(t("term.ext_mod_cancel"))}</button>
      </div>
    </div>
  `);
  if (!host) {
    extPromptOpen = false;
    return;
  }

  host.querySelector("#extm-yes")?.addEventListener("click", async () => {
    await uploadExtWatch(ev);
    finish();
  });
  host.querySelector("#extm-yes-all")?.addEventListener("click", async () => {
    await uploadExtWatch(ev);
    const sameSession = extModifiedQueue.filter((x) => x.sessionId === ev.sessionId);
    for (let i = extModifiedQueue.length - 1; i >= 0; i--) {
      if (extModifiedQueue[i].sessionId === ev.sessionId) {
        extModifiedQueue.splice(i, 1);
      }
    }
    for (const item of sameSession) {
      await uploadExtWatch(item);
    }
    finish();
  });
  host.querySelector("#extm-autosave")?.addEventListener("click", async () => {
    autosaveWatches.add(ev.watchId);
    await uploadExtWatch(ev);
    finish();
  });
  host.querySelector("#extm-no")?.addEventListener("click", () => finish());
  host.querySelector("#extm-no-x")?.addEventListener("click", () => finish());
  host.querySelector("#extm-cancel")?.addEventListener("click", async () => {
    autosaveWatches.delete(ev.watchId);
    try {
      await invoke("sftp_stop_external_watch", { watchId: ev.watchId });
    } catch {
      // Ignore cleanup error
    }
    callbacks?.showToast(t("term.ext_mod_cancelled"));
    finish();
  });
}

async function showPropertiesModal(s: TermSession, entry: SftpEntry) {
  try {
    const d = await invoke<SftpEntryDetails>("sftp_stat", {
      sessionId: s.id,
      path: entry.path,
    });
    const typeText = d.isSymlink
      ? t("term.prop_type_link")
      : d.isDir
      ? t("term.prop_type_dir")
      : t("term.prop_type_file");
    showSubModal(`
      <div class="modal-dialog" style="width:min(460px,calc(100vw - 32px))">
        <div class="modal-head">
          <h3 class="modal-title">${esc(t("term.prop_title"))}</h3>
          <button class="icon-btn" data-sub-close>×</button>
        </div>
        <div class="modal-body">
          <div class="prop-grid">
            <span class="prop-label">${esc(t("term.prop_name"))}</span><span class="mono">${esc(d.name)}</span>
            <span class="prop-label">${esc(t("term.prop_path"))}</span><span class="mono" style="word-break:break-all">${esc(d.path)}</span>
            <span class="prop-label">${esc(t("term.prop_type"))}</span><span>${esc(typeText)}</span>
            <span class="prop-label">${esc(t("term.prop_size"))}</span><span class="mono">${esc(formatSize(d.size))} (${d.size} B)</span>
            <span class="prop-label">${esc(t("term.prop_modified"))}</span><span class="mono">${esc(formatMtime(d.mtime))}</span>
            <span class="prop-label">${esc(t("term.prop_owner"))}</span><span class="mono">${d.uid ?? "—"} / ${d.gid ?? "—"}</span>
            <span class="prop-label">${esc(t("term.prop_mode"))}</span><span class="mono">${esc(formatModeSymbolic(d.permissions))}</span>
            ${d.linkTarget ? `<span class="prop-label">${esc(t("term.prop_target"))}</span><span class="mono" style="word-break:break-all">${esc(d.linkTarget)}</span>` : ""}
          </div>
        </div>
        <div class="modal-footer">
          <button class="btn btn-primary" data-sub-close>${esc(t("term.btn_close"))}</button>
        </div>
      </div>
    `);
  } catch (err) {
    callbacks?.showToast(String(err), true);
  }
}

async function showPermissionsModal(s: TermSession, entry: SftpEntry) {
  try {
    const d = await invoke<SftpEntryDetails>("sftp_stat", {
      sessionId: s.id,
      path: entry.path,
    });
    const initialMode = (d.permissions ?? 0o644) & 0o777;
    const host = showSubModal(`
      <div class="modal-dialog" style="width:min(420px,calc(100vw - 32px))">
        <div class="modal-head">
          <div>
            <h3 class="modal-title">${esc(t("term.perm_title"))}</h3>
            <p class="modal-sub mono">${esc(entry.name)}</p>
          </div>
          <button class="icon-btn" data-sub-close>×</button>
        </div>
        <div class="modal-body">
          <div class="chmod-grid">
            <span></span>
            <span class="chmod-head">${esc(t("term.perm_read"))}</span>
            <span class="chmod-head">${esc(t("term.perm_write"))}</span>
            <span class="chmod-head">${esc(t("term.perm_exec"))}</span>

            <span>${esc(t("term.perm_owner"))}</span>
            <label class="chmod-cell"><input type="checkbox" data-bit="256" ${initialMode & 0o400 ? "checked" : ""} /></label>
            <label class="chmod-cell"><input type="checkbox" data-bit="128" ${initialMode & 0o200 ? "checked" : ""} /></label>
            <label class="chmod-cell"><input type="checkbox" data-bit="64" ${initialMode & 0o100 ? "checked" : ""} /></label>

            <span>${esc(t("term.perm_group"))}</span>
            <label class="chmod-cell"><input type="checkbox" data-bit="32" ${initialMode & 0o040 ? "checked" : ""} /></label>
            <label class="chmod-cell"><input type="checkbox" data-bit="16" ${initialMode & 0o020 ? "checked" : ""} /></label>
            <label class="chmod-cell"><input type="checkbox" data-bit="8" ${initialMode & 0o010 ? "checked" : ""} /></label>

            <span>${esc(t("term.perm_other"))}</span>
            <label class="chmod-cell"><input type="checkbox" data-bit="4" ${initialMode & 0o004 ? "checked" : ""} /></label>
            <label class="chmod-cell"><input type="checkbox" data-bit="2" ${initialMode & 0o002 ? "checked" : ""} /></label>
            <label class="chmod-cell"><input type="checkbox" data-bit="1" ${initialMode & 0o001 ? "checked" : ""} /></label>
          </div>
          <div class="field" style="max-width:140px;margin-top:8px">
            <label for="chmod-octal">${esc(t("term.perm_octal"))}</label>
            <input id="chmod-octal" class="mono" type="text" maxlength="4" value="${initialMode.toString(8).padStart(3, "0")}" />
          </div>
        </div>
        <div class="modal-footer">
          <button class="btn" data-sub-close>${esc(t("term.btn_cancel"))}</button>
          <button class="btn btn-primary" id="chmod-apply">${esc(t("term.perm_apply"))}</button>
        </div>
      </div>
    `);
    if (!host) return;
    const octalInput = host.querySelector<HTMLInputElement>("#chmod-octal");
    const checks = Array.from(host.querySelectorAll<HTMLInputElement>("[data-bit]"));
    const readMode = () => checks.reduce((acc, c) => acc | (c.checked ? Number(c.dataset.bit) : 0), 0);
    const applyModeToChecks = (mode: number) => {
      checks.forEach((c) => {
        c.checked = !!(mode & Number(c.dataset.bit));
      });
    };
    checks.forEach((c) => {
      c.addEventListener("change", () => {
        if (octalInput) octalInput.value = readMode().toString(8).padStart(3, "0");
      });
    });
    octalInput?.addEventListener("input", () => {
      const cleaned = octalInput.value.replace(/[^0-7]/g, "");
      if (cleaned.length >= 3) {
        applyModeToChecks(parseInt(cleaned.slice(-3), 8));
      }
    });
    host.querySelector("#chmod-apply")?.addEventListener("click", async () => {
      const mode = readMode();
      try {
        await invoke("sftp_chmod", { sessionId: s.id, path: entry.path, mode });
        closeSubModal();
        callbacks?.showToast(t("term.perm_updated"));
        await loadSftpDir(s.id, s.cwd);
      } catch (err) {
        callbacks?.showToast(String(err), true);
      }
    });
  } catch (err) {
    callbacks?.showToast(String(err), true);
  }
}

function askUploadConflict(
  filename: string,
  dir: string
): Promise<"overwrite" | "keep" | "skip"> {
  return new Promise((resolve) => {
    const host = showSubModal(`
      <div class="modal-dialog" style="width:min(440px,calc(100vw - 32px))">
        <div class="modal-head">
          <h3 class="modal-title">${esc(t("term.conflict_title"))}</h3>
          <button class="icon-btn" id="conf-skip-x">×</button>
        </div>
        <div class="modal-body">
          <p style="margin:0;font-size:13px">${esc(t("term.conflict_desc", { name: filename, dir }))}</p>
        </div>
        <div class="modal-footer">
          <button class="btn" id="conf-skip">${esc(t("term.conflict_skip"))}</button>
          <button class="btn" id="conf-keep">${esc(t("term.conflict_keep_both"))}</button>
          <button class="btn btn-primary" id="conf-overwrite">${esc(t("term.conflict_overwrite"))}</button>
        </div>
      </div>
    `);
    const finish = (choice: "overwrite" | "keep" | "skip") => {
      closeSubModal();
      resolve(choice);
    };
    if (!host) {
      resolve("skip");
      return;
    }
    host.querySelector("#conf-skip-x")?.addEventListener("click", () => finish("skip"));
    host.querySelector("#conf-skip")?.addEventListener("click", () => finish("skip"));
    host.querySelector("#conf-keep")?.addEventListener("click", () => finish("keep"));
    host.querySelector("#conf-overwrite")?.addEventListener("click", () => finish("overwrite"));
  });
}

function sortFileEntries<T extends { name: string; isDir: boolean; size: number; mtime: number | null }>(
  list: T[],
  key: "name" | "size" | "mtime",
  asc: boolean
): T[] {
  return [...list].sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    let cmp = 0;
    if (key === "size") {
      cmp = a.size - b.size;
    } else if (key === "mtime") {
      cmp = (a.mtime ?? 0) - (b.mtime ?? 0);
    }
    if (cmp === 0) {
      cmp = a.name.toLowerCase().localeCompare(b.name.toLowerCase());
    }
    return asc ? cmp : -cmp;
  });
}

async function requestCloseSession(id: string) {
  const s = sessions.get(id);
  if (s && s.kind === "ssh" && !s.closed) {
    try {
      const tunnels = await invoke<SshTunnelInfo[]>("ssh_list_tunnels", { sessionId: id });
      if (tunnels.length > 0) {
        if (!window.confirm(t("term.tab_tunnel_confirm", { count: tunnels.length }))) {
          return;
        }
      }
    } catch {
      // Proceed if tunnel listing fails
    }
  }
  await closeSession(id);
}

function openTabContextMenu(s: TermSession, x: number, y: number) {
  closeContextMenu();
  const order = Array.from(sessions.keys());
  const idx = order.indexOf(s.id);
  const canReconnect = s.kind === "ssh" && s.closed && !!s.reconnectReq;
  const connText = s.kind === "local" ? s.label : `${s.username ? `${s.username}@` : ""}${s.host}:${s.port}`;
  const canDetach = !detachedWindowLabel || sessions.size > 1;
  const detachOrMergeHtml = detachedWindowLabel
    ? `<button class="sftp-ctx-item" data-tabctx="merge-main">${SFTP_ICONS.mergeIn}<span>${esc(t("term.tab_merge_main"))}</span></button>${
        canDetach
          ? `<button class="sftp-ctx-item" data-tabctx="detach">${SFTP_ICONS.popOut}<span>${esc(t("term.tab_detach"))}</span></button>`
          : ""
      }`
    : `<button class="sftp-ctx-item" data-tabctx="detach">${SFTP_ICONS.popOut}<span>${esc(t("term.tab_detach"))}</span></button>`;
  const menu = document.createElement("div");
  menu.id = "sftp-ctx-menu";
  menu.className = "sftp-ctx-menu";
  menu.innerHTML = `
    ${
      canReconnect
        ? `<button class="sftp-ctx-item" data-tabctx="reconnect" ${s.reconnecting ? "disabled" : ""}>${SFTP_ICONS.refresh}<span>${esc(t("term.reconnect_btn"))}</span><span class="sftp-ctx-kbd">R</span></button>`
        : ""
    }
    ${detachOrMergeHtml}
    <div id="tabctx-merge-targets"></div>
    <button class="sftp-ctx-item" data-tabctx="copy-info">${SFTP_ICONS.copy}<span>${esc(t("term.tab_copy_info"))}</span></button>
    <div class="sftp-ctx-sep"></div>
    <button class="sftp-ctx-item" data-tabctx="close-others" ${order.length <= 1 ? "disabled" : ""}><span>${esc(t("term.tab_close_others"))}</span></button>
    <button class="sftp-ctx-item" data-tabctx="close-right" ${idx < 0 || idx >= order.length - 1 ? "disabled" : ""}><span>${esc(t("term.tab_close_right"))}</span></button>
    <button class="sftp-ctx-item danger" data-tabctx="close"><span>${esc(t("term.tab_close"))}</span></button>
  `;
  placeContextMenu(menu, x, y);
  menu.querySelectorAll<HTMLElement>("[data-tabctx]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const act = btn.dataset.tabctx;
      closeContextMenu();
      if (act === "reconnect") {
        void reconnectSession(s);
      } else if (act === "detach") {
        void detachSessionToWindow(s.id);
      } else if (act === "merge-main") {
        void mergeSessionToWindow(s.id, "main");
      } else if (act === "copy-info") {
        try {
          await navigator.clipboard.writeText(connText);
          callbacks?.showToast(t("msg.copied_text"));
        } catch {
          // Ignore clipboard write failure
        }
      } else if (act === "close-others") {
        for (const tid of order) {
          if (tid !== s.id) await requestCloseSession(tid);
        }
      } else if (act === "close-right") {
        if (idx >= 0) {
          for (const tid of order.slice(idx + 1)) {
            await requestCloseSession(tid);
          }
        }
      } else if (act === "close") {
        await requestCloseSession(s.id);
      }
    });
  });

  const selfLabel = detachedWindowLabel ?? "main";
  void invoke<DetachedWindowInfo[]>("list_terminal_windows", { excludeLabel: selfLabel })
    .then((wins) => {
      if (document.getElementById("sftp-ctx-menu") !== menu) return;
      const others = wins.filter((w) => w.label.startsWith("term-"));
      if (others.length === 0) return;
      const host = menu.querySelector<HTMLElement>("#tabctx-merge-targets");
      if (!host) return;
      host.innerHTML = others
        .map((w) => {
          const shortTitle = w.title.replace(/\s+—\s+RustDeskTailscale$/, "");
          return `<button class="sftp-ctx-item" data-tabctx-merge="${esc(w.label)}">${SFTP_ICONS.mergeIn}<span>${esc(t("term.tab_merge_into_window", { title: shortTitle }))}</span></button>`;
        })
        .join("");
      host.querySelectorAll<HTMLElement>("[data-tabctx-merge]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const targetWin = btn.dataset.tabctxMerge;
          closeContextMenu();
          if (targetWin) void mergeSessionToWindow(s.id, targetWin);
        });
      });
    })
    .catch(() => {});
}

function renderTabs() {
  const tabsEl = mountEl?.querySelector<HTMLElement>("#term-tabs");
  if (!tabsEl) return;
  const homeTabHtml = detachedWindowLabel
    ? ""
    : `
    <button class="term-home-tab ${activeId === HOME_TAB_ID ? "active" : ""}" id="term-tab-home" title="${esc(t("term.home_tab"))}">
      ${SFTP_ICONS.home}
      <span>${esc(t("term.home_tab"))}</span>
    </button>
  `;
  const sessionList = Array.from(sessions.values());
  const sessionTabsHtml = sessionList
    .map((s, idx) => {
      const multi = sessionList.length > 1;
      const hoverActions = detachedWindowLabel
        ? `<span class="term-tab-hover-actions">
            ${multi ? `<button type="button" class="term-tab-micro" data-term-move="${esc(s.id)}:-1" title="${esc(t("term.tab_move_left"))}" ${idx === 0 ? "disabled" : ""}>${SFTP_ICONS.chevronLeft}</button>` : ""}
            ${multi ? `<button type="button" class="term-tab-micro" data-term-move="${esc(s.id)}:1" title="${esc(t("term.tab_move_right"))}" ${idx === sessionList.length - 1 ? "disabled" : ""}>${SFTP_ICONS.chevronRight}</button>` : ""}
            ${multi ? `<button type="button" class="term-tab-micro" data-term-detach="${esc(s.id)}" title="${esc(t("term.tab_detach"))}">${SFTP_ICONS.popOut}</button>` : ""}
            <button type="button" class="term-tab-micro" data-term-merge="${esc(s.id)}" title="${esc(t("term.tab_merge_main"))}">${SFTP_ICONS.mergeIn}</button>
          </span>`
        : `<span class="term-tab-hover-actions">
            <button type="button" class="term-tab-micro" data-term-move="${esc(s.id)}:-1" title="${esc(t("term.tab_move_left"))}" ${idx === 0 ? "disabled" : ""}>${SFTP_ICONS.chevronLeft}</button>
            <button type="button" class="term-tab-micro" data-term-move="${esc(s.id)}:1" title="${esc(t("term.tab_move_right"))}" ${idx === sessionList.length - 1 ? "disabled" : ""}>${SFTP_ICONS.chevronRight}</button>
            <button type="button" class="term-tab-micro" data-term-detach="${esc(s.id)}" title="${esc(t("term.tab_detach"))}">${SFTP_ICONS.popOut}</button>
          </span>`;
      return `
      <div class="term-tab ${s.id === activeId ? "active" : ""}" data-term-tab="${esc(s.id)}" title="${esc(s.kind === "local" ? s.label : `${s.username}@${s.host}:${s.port}`)}">
        <span class="term-tab-dot ${s.closed ? "closed" : s.kind === "local" ? "local" : "open"}"></span>
        <span class="term-tab-label">${esc(s.label)}</span>
        ${hoverActions}
        <button class="term-tab-close" data-term-close="${esc(s.id)}" aria-label="Close">×</button>
      </div>`;
    })
    .join("");
  tabsEl.innerHTML = homeTabHtml + sessionTabsHtml;

  tabsEl.querySelector("#term-tab-home")?.addEventListener("click", () => {
    switchToSession(HOME_TAB_ID);
  });

  tabsEl.querySelectorAll<HTMLElement>("[data-term-move]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const raw = btn.dataset.termMove || "";
      const sep = raw.lastIndexOf(":");
      if (sep <= 0) return;
      const id = raw.slice(0, sep);
      const delta = Number(raw.slice(sep + 1));
      if (id && (delta === -1 || delta === 1)) moveSessionTab(id, delta);
    });
  });

  tabsEl.querySelectorAll<HTMLElement>("[data-term-detach]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const id = btn.dataset.termDetach;
      if (id) void detachSessionToWindow(id);
    });
  });

  tabsEl.querySelectorAll<HTMLElement>("[data-term-merge]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const id = btn.dataset.termMerge;
      if (id) void mergeSessionBackToMain(id);
    });
  });

  tabsEl.querySelectorAll<HTMLElement>("[data-term-tab]").forEach((el) => {
    let dragActive = false;
    let didReorder = false;
    let tearOffReady = false;
    let startX = 0;
    let startY = 0;
    let dragPill: HTMLElement | null = null;
    let suppressClick = false;

    const cleanupDrag = () => {
      dragPill?.remove();
      dragPill = null;
      el.classList.remove("dragging");
      dragActive = false;
      tearOffReady = false;
    };

    el.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      const target = e.target as HTMLElement;
      if (target.closest(".term-tab-close") || target.closest(".term-tab-micro")) return;
      e.preventDefault();
      startX = e.clientX;
      startY = e.clientY;
      didReorder = false;
      tearOffReady = false;
      dragActive = false;

      const onMove = (me: PointerEvent) => {
        const dx = me.clientX - startX;
        const dy = me.clientY - startY;
        if (!dragActive && Math.hypot(dx, dy) > 6) {
          dragActive = true;
          suppressClick = true;
          el.classList.add("dragging");
          try {
            el.setPointerCapture(me.pointerId);
          } catch {
            // Ignore capture errors
          }
        }
        if (!dragActive) return;

        const outOfBar =
          Math.abs(dy) > 40 ||
          me.clientY < 0 ||
          me.clientY > window.innerHeight ||
          me.clientX < 0 ||
          me.clientX > window.innerWidth;
        if (outOfBar) {
          tearOffReady = true;
          if (!dragPill) {
            dragPill = document.createElement("div");
            dragPill.className = "term-drag-pill";
            dragPill.textContent = t("term.drag_detach_or_merge_hint");
            document.body.appendChild(dragPill);
          }
          dragPill.style.left = `${Math.max(8, Math.min(window.innerWidth - 260, me.clientX + 12))}px`;
          dragPill.style.top = `${Math.max(8, Math.min(window.innerHeight - 36, me.clientY + 12))}px`;
          return;
        }
        tearOffReady = false;
        if (dragPill) {
          dragPill.remove();
          dragPill = null;
        }
        if (sessions.size > 1) {
          const siblings = Array.from(tabsEl.querySelectorAll<HTMLElement>("[data-term-tab]"));
          const myIdx = siblings.indexOf(el);
          if (myIdx > 0) {
            const prev = siblings[myIdx - 1];
            const prevRect = prev.getBoundingClientRect();
            if (me.clientX < prevRect.left + prevRect.width * 0.5) {
              tabsEl.insertBefore(el, prev);
              didReorder = true;
            }
          }
          const siblings2 = Array.from(tabsEl.querySelectorAll<HTMLElement>("[data-term-tab]"));
          const myIdx2 = siblings2.indexOf(el);
          if (myIdx2 >= 0 && myIdx2 < siblings2.length - 1) {
            const next = siblings2[myIdx2 + 1];
            const nextRect = next.getBoundingClientRect();
            if (me.clientX > nextRect.left + nextRect.width * 0.5) {
              tabsEl.insertBefore(next, el);
              didReorder = true;
            }
          }
        }
      };

      const removeListeners = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
      };

      const releaseCapture = (pointerId: number) => {
        try {
          if (el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId);
        } catch {
          // Ignore
        }
      };

      const onCancel = (ce: PointerEvent) => {
        removeListeners();
        releaseCapture(ce.pointerId);
        cleanupDrag();
        window.setTimeout(() => {
          suppressClick = false;
        }, 0);
      };

      const onUp = (ue: PointerEvent) => {
        removeListeners();
        releaseCapture(ue.pointerId);
        const shouldTearOff = dragActive && tearOffReady;
        const shouldCommitOrder = dragActive && didReorder && !shouldTearOff;
        const id = el.dataset.termTab;
        cleanupDrag();
        if (shouldTearOff && id) {
          void transferTabByDrop(id, ue.screenX, ue.screenY);
        } else if (shouldCommitOrder) {
          reorderSessionsFromDom();
          renderTabs();
        }
        window.setTimeout(() => {
          suppressClick = false;
        }, 0);
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
    });

    el.addEventListener("click", (e) => {
      if (suppressClick) return;
      if ((e.target as HTMLElement).closest("[data-term-close]") || (e.target as HTMLElement).closest(".term-tab-micro")) return;
      const id = el.dataset.termTab;
      if (id && sessions.has(id)) switchToSession(id);
    });
    el.addEventListener("mousedown", (e) => {
      if (e.button === 1) e.preventDefault();
    });
    el.addEventListener("auxclick", (e) => {
      if (e.button === 1) {
        e.preventDefault();
        const id = el.dataset.termTab;
        if (id) void requestCloseSession(id);
      }
    });
    el.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const id = el.dataset.termTab;
      const s = id ? sessions.get(id) : undefined;
      if (s) openTabContextMenu(s, e.clientX, e.clientY);
    });
  });

  tabsEl.querySelectorAll<HTMLElement>("[data-term-close]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const id = btn.dataset.termClose;
      if (id) void requestCloseSession(id);
    });
  });
}

function renderToolbar() {
  const btnMerge = mountEl?.querySelector<HTMLButtonElement>("#term-btn-merge-main");
  const btnReconnect = mountEl?.querySelector<HTMLButtonElement>("#term-btn-reconnect");
  const btnLocal = mountEl?.querySelector<HTMLButtonElement>("#term-btn-local");
  const btnNew = mountEl?.querySelector<HTMLElement>("#term-btn-new");
  const btnSftp = mountEl?.querySelector<HTMLElement>("#term-btn-sftp");
  const btnTun = mountEl?.querySelector<HTMLButtonElement>("#term-btn-tunnels");
  const activeSession = activeId && activeId !== HOME_TAB_ID ? sessions.get(activeId) : null;
  const isSsh = !!activeSession && activeSession.kind === "ssh";
  if (btnMerge) {
    const showMerge = Boolean(detachedWindowLabel && activeSession);
    btnMerge.classList.toggle("hidden", !showMerge);
    btnMerge.style.display = showMerge ? "inline-flex" : "none";
    btnMerge.style.alignItems = "center";
    btnMerge.style.gap = "5px";
    btnMerge.innerHTML = `${SFTP_ICONS.mergeIn}<span>${esc(t("term.btn_merge_main"))}</span>`;
  }
  if (btnLocal) btnLocal.classList.toggle("hidden", Boolean(detachedWindowLabel));
  if (btnNew) btnNew.classList.toggle("hidden", Boolean(detachedWindowLabel));
  if (btnReconnect) {
    const showReconnect = isSsh && activeSession.closed && !!activeSession.reconnectReq;
    btnReconnect.classList.toggle("hidden", !showReconnect);
    btnReconnect.style.display = showReconnect ? "inline-flex" : "none";
    btnReconnect.style.alignItems = "center";
    btnReconnect.style.gap = "5px";
    btnReconnect.disabled = !!activeSession?.reconnecting;
    btnReconnect.innerHTML = activeSession?.reconnecting
      ? `<span class="spinner"></span><span>${esc(t("term.reconnecting"))}</span>`
      : `${SFTP_ICONS.refresh}<span>${esc(t("term.reconnect_btn"))}</span>`;
  }
  if (btnLocal) {
    btnLocal.innerHTML = `${SFTP_ICONS.laptop}<span>${esc(t("term.local_shell_btn"))}</span>`;
  }
  if (btnNew) btnNew.textContent = t("term.new_session");
  if (btnSftp) {
    btnSftp.textContent = t("term.toggle_sftp");
    btnSftp.classList.toggle("active", sftpVisible && isSsh);
    (btnSftp as HTMLButtonElement).disabled = !isSsh;
  }
  if (btnTun) {
    btnTun.innerHTML = `${SFTP_ICONS.tunnel}<span>${esc(t("term.tunnels_btn"))}</span>`;
    btnTun.disabled = !isSsh || activeSession.closed;
  }
}

function renderSftp() {
  const sftpWrap = mountEl?.querySelector<HTMLElement>("#term-sftp-pane");
  if (!sftpWrap) return;
  const s = activeId && activeId !== HOME_TAB_ID ? sessions.get(activeId) : null;
  const showSftp = sftpVisible && !!s && s.kind === "ssh";
  sftpWrap.classList.toggle("hidden", !showSftp);
  if (!s || !showSftp) return;

  if (!s.sftpReady) {
    sftpWrap.innerHTML = `<div class="sftp-empty">${esc(t("term.sftp_unavailable"))}</div>`;
    return;
  }

  const filteredEntries = s.showHidden
    ? s.entries
    : s.entries.filter((e) => !e.name.startsWith("."));
  const visibleEntries = sortFileEntries(filteredEntries, sftpSortKey, sftpSortAsc);

  const visibleSelectedCount = visibleEntries.filter((e) => s.selectedPaths.has(e.path)).length;
  const allVisibleSelected =
    visibleEntries.length > 0 && visibleSelectedCount === visibleEntries.length;

  const listHtml =
    visibleEntries.length === 0
      ? `<div class="sftp-empty">${esc(t("term.sftp_empty"))}</div>`
      : visibleEntries
          .map(
            (e, idx) => {
              const checked = s.selectedPaths.has(e.path);
              return `
          <div class="sftp-row ${checked ? "selected" : ""}" data-sftp-idx="${idx}" title="${esc(e.path)}">
            <input type="checkbox" class="sftp-check" data-sftp-check="${idx}" ${checked ? "checked" : ""} />
            <span class="sftp-icon ${e.isDir ? "is-dir" : e.isSymlink ? "is-link" : ""}">${e.isDir ? SFTP_ICONS.folder : e.isSymlink ? SFTP_ICONS.link : SFTP_ICONS.file}</span>
            <span class="sftp-name">${esc(e.name)}</span>
            <span class="sftp-size mono">${e.isDir ? "" : esc(formatSize(e.size))}</span>
            <span class="sftp-row-actions">
              <button class="sftp-mini-btn" data-sftp-dl="${idx}" title="${esc(t("term.ctx_download"))}">${SFTP_ICONS.download}</button>
              <button class="sftp-mini-btn danger" data-sftp-del="${idx}" title="${esc(t("term.ctx_delete"))}">${SFTP_ICONS.trash}</button>
            </span>
          </div>`;
            }
          )
          .join("");

  sftpWrap.innerHTML = `
    <div class="sftp-toolbar">
      <button class="sftp-tool-btn" id="sftp-up" title="${esc(t("term.sftp_up"))}">${SFTP_ICONS.up}</button>
      <button class="sftp-tool-btn" id="sftp-home" title="${esc(t("term.sftp_home"))}">${SFTP_ICONS.home}</button>
      <button class="sftp-tool-btn" id="sftp-refresh" title="${esc(t("term.sftp_refresh"))}">${SFTP_ICONS.refresh}</button>
      <button class="sftp-tool-btn" id="sftp-new-file" title="${esc(t("term.sftp_new_file"))}">${SFTP_ICONS.filePlus}</button>
      <button class="sftp-tool-btn" id="sftp-mkdir" title="${esc(t("term.sftp_mkdir"))}">${SFTP_ICONS.mkdir}</button>
      <button class="sftp-tool-btn" id="sftp-upload" title="${esc(t("term.sftp_upload"))}">${SFTP_ICONS.upload}</button>
      <button class="sftp-tool-btn" id="sftp-download" title="${esc(t("term.sftp_download"))}">${SFTP_ICONS.download}</button>
      <button class="sftp-tool-btn" id="sftp-open-transfer" title="${esc(t("term.sftp_open_transfer"))}">${SFTP_ICONS.transfer}</button>
      <button class="sftp-tool-btn ${s.showHidden ? "active" : ""}" id="sftp-hidden" title="${esc(t("term.sftp_hidden"))}">${s.showHidden ? SFTP_ICONS.eye : SFTP_ICONS.eyeOff}</button>
      <input type="file" id="sftp-file-input" multiple class="hidden" />
    </div>
    <input class="sftp-path mono" id="sftp-path-input" value="${esc(formatDisplayRemotePath(s.cwd))}" />
    <div class="sftp-list-head">
      <label class="sftp-select-all-wrap">
        <input type="checkbox" class="sftp-check" id="sftp-select-all" ${allVisibleSelected ? "checked" : ""} />
        <span>${esc(t("term.sftp_select_all"))}</span>
      </label>
      <div class="sftp-sort-chips">
        ${(["name", "size", "mtime"] as const)
          .map((k) => {
            const label = t(`term.sftp_sort_${k}`);
            const arrow = sftpSortKey === k ? (sftpSortAsc ? "↑" : "↓") : "";
            return `<button type="button" class="sftp-sort-btn ${sftpSortKey === k ? "active" : ""}" data-sftp-sort="${k}">${esc(label)}${arrow}</button>`;
          })
          .join("")}
      </div>
      ${s.selectedPaths.size > 0 ? `<span class="sftp-sel-count">${esc(t("term.sftp_selected_count", { count: s.selectedPaths.size }))}</span>` : ""}
    </div>
    <div class="sftp-list" id="sftp-drop-zone">${listHtml}</div>
    <label class="sftp-follow">
      <input type="checkbox" id="sftp-follow-cwd" ${s.followCwd ? "checked" : ""} />
      <span>${esc(t("term.sftp_follow_cwd"))}</span>
    </label>
  `;

  const syncSftpSelectionDom = () => {
    const selAll = sftpWrap.querySelector<HTMLInputElement>("#sftp-select-all");
    const visSel = visibleEntries.filter((e) => s.selectedPaths.has(e.path)).length;
    if (selAll) {
      selAll.checked = visibleEntries.length > 0 && visSel === visibleEntries.length;
      selAll.indeterminate = visSel > 0 && visSel < visibleEntries.length;
    }
    const countEl = sftpWrap.querySelector<HTMLElement>(".sftp-sel-count");
    if (s.selectedPaths.size > 0) {
      if (countEl) {
        countEl.textContent = t("term.sftp_selected_count", { count: s.selectedPaths.size });
      } else {
        const head = sftpWrap.querySelector(".sftp-list-head");
        if (head) {
          const span = document.createElement("span");
          span.className = "sftp-sel-count";
          span.textContent = t("term.sftp_selected_count", { count: s.selectedPaths.size });
          head.appendChild(span);
        }
      }
    } else if (countEl) {
      countEl.remove();
    }
    sftpWrap.querySelectorAll<HTMLElement>("[data-sftp-idx]").forEach((r) => {
      const idx = Number(r.dataset.sftpIdx);
      const entry = visibleEntries[idx];
      if (!entry) return;
      const on = s.selectedPaths.has(entry.path);
      r.classList.toggle("selected", on);
      const chk = r.querySelector<HTMLInputElement>(".sftp-check");
      if (chk) chk.checked = on;
    });
  };

  sftpWrap.querySelectorAll<HTMLElement>("[data-sftp-sort]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const k = btn.dataset.sftpSort as "name" | "size" | "mtime";
      if (!k) return;
      if (sftpSortKey === k) {
        sftpSortAsc = !sftpSortAsc;
      } else {
        sftpSortKey = k;
        sftpSortAsc = k === "name";
      }
      renderSftp();
    });
  });

  const selAllEl = sftpWrap.querySelector<HTMLInputElement>("#sftp-select-all");
  if (selAllEl) {
    selAllEl.indeterminate = visibleSelectedCount > 0 && visibleSelectedCount < visibleEntries.length;
    selAllEl.addEventListener("change", () => {
      if (selAllEl.checked) {
        visibleEntries.forEach((e) => s.selectedPaths.add(e.path));
        if (visibleEntries.length > 0) {
          s.selectedPath = visibleEntries[0].path;
          s.lastSelectedPath = visibleEntries[0].path;
        }
      } else {
        visibleEntries.forEach((e) => s.selectedPaths.delete(e.path));
        s.selectedPath = Array.from(s.selectedPaths)[0] ?? null;
        if (!s.selectedPath) s.lastSelectedPath = null;
      }
      syncSftpSelectionDom();
    });
  }

  sftpWrap.querySelector("#sftp-up")?.addEventListener("click", () => void loadSftpDir(s.id, parentDir(s.cwd)));
  sftpWrap.querySelector("#sftp-home")?.addEventListener("click", () => void loadSftpDir(s.id, s.homeDir || "~"));
  sftpWrap.querySelector("#sftp-refresh")?.addEventListener("click", () => void loadSftpDir(s.id, s.cwd));
  sftpWrap.querySelector("#sftp-hidden")?.addEventListener("click", () => {
    s.showHidden = !s.showHidden;
    renderSftp();
  });
  sftpWrap.querySelector<HTMLInputElement>("#sftp-follow-cwd")?.addEventListener("change", (ev) => {
    s.followCwd = (ev.target as HTMLInputElement).checked;
  });
  const pathInput = sftpWrap.querySelector<HTMLInputElement>("#sftp-path-input");
  pathInput?.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") void loadSftpDir(s.id, toSftpRequestPath(pathInput.value));
  });
  sftpWrap.querySelector("#sftp-new-file")?.addEventListener("click", () => void promptCreateNewFile(s, s.cwd));
  sftpWrap.querySelector("#sftp-mkdir")?.addEventListener("click", async () => {
    const name = window.prompt(t("term.sftp_mkdir_prompt"));
    if (!name || !name.trim()) return;
    const target = joinRemotePath(s.cwd, name.trim());
    try {
      await invoke("sftp_mkdir", { sessionId: s.id, path: target });
      await loadSftpDir(s.id, s.cwd);
    } catch (err) {
      callbacks?.showToast(String(err), true);
    }
  });
  sftpWrap.querySelector("#sftp-download")?.addEventListener("click", async () => {
    const selectedList = s.entries.filter((e) => s.selectedPaths.has(e.path));
    if (selectedList.length === 0) {
      callbacks?.showToast(t("term.sftp_select_first"), true);
      return;
    }
    await downloadRemoteEntries(s, selectedList);
  });
  sftpWrap.querySelector("#sftp-open-transfer")?.addEventListener("click", () => {
    callbacks?.onOpenFileTransferSession?.(s.id, s.cwd);
  });

  const fileInput = sftpWrap.querySelector<HTMLInputElement>("#sftp-file-input");
  sftpWrap.querySelector("#sftp-upload")?.addEventListener("click", () => fileInput?.click());
  fileInput?.addEventListener("change", async () => {
    if (!fileInput.files) return;
    for (const file of Array.from(fileInput.files)) {
      await uploadLocalFile(s, file);
    }
    fileInput.value = "";
  });

  const dropZone = sftpWrap.querySelector<HTMLElement>("#sftp-drop-zone");
  dropZone?.addEventListener("scroll", closeContextMenu);
  dropZone?.addEventListener("mousedown", (e) => {
    if (e.button === 1 && !(e.target as HTMLElement).closest(".sftp-row")) {
      e.preventDefault();
    }
  });
  dropZone?.addEventListener("auxclick", (e) => {
    if (e.button === 1 && !(e.target as HTMLElement).closest(".sftp-row")) {
      e.preventDefault();
      sendPathToTerminal(s, s.cwd);
    }
  });
  dropZone?.addEventListener("contextmenu", (e) => {
    if ((e.target as HTMLElement).closest(".sftp-row")) return;
    e.preventDefault();
    e.stopPropagation();
    openSftpBlankContextMenu(s, e.clientX, e.clientY);
  });

  sftpWrap.querySelectorAll<HTMLElement>("[data-sftp-idx]").forEach((row) => {
    const idx = Number(row.dataset.sftpIdx);
    const entry = visibleEntries[idx];
    if (!entry) return;

    const chk = row.querySelector<HTMLInputElement>("[data-sftp-check]");
    chk?.addEventListener("click", (e) => e.stopPropagation());
    chk?.addEventListener("dblclick", (e) => e.stopPropagation());
    chk?.addEventListener("change", () => {
      if (chk.checked) {
        s.selectedPaths.add(entry.path);
        s.selectedPath = entry.path;
        s.lastSelectedPath = entry.path;
      } else {
        s.selectedPaths.delete(entry.path);
        if (s.selectedPath === entry.path) {
          s.selectedPath = Array.from(s.selectedPaths)[0] ?? null;
        }
      }
      syncSftpSelectionDom();
    });

    row.addEventListener("click", (e) => {
      if ((e.target as HTMLElement).closest('input[type="checkbox"], button')) return;
      if (e.shiftKey && s.lastSelectedPath) {
        const anchorIdx = visibleEntries.findIndex((x) => x.path === s.lastSelectedPath);
        if (anchorIdx >= 0) {
          const [start, end] = anchorIdx < idx ? [anchorIdx, idx] : [idx, anchorIdx];
          if (!e.ctrlKey && !e.metaKey) s.selectedPaths.clear();
          for (let i = start; i <= end; i++) {
            s.selectedPaths.add(visibleEntries[i].path);
          }
          s.selectedPath = entry.path;
          syncSftpSelectionDom();
          return;
        }
      }
      if (e.ctrlKey || e.metaKey) {
        if (s.selectedPaths.has(entry.path)) {
          s.selectedPaths.delete(entry.path);
          if (s.selectedPath === entry.path) s.selectedPath = Array.from(s.selectedPaths)[0] ?? null;
        } else {
          s.selectedPaths.add(entry.path);
          s.selectedPath = entry.path;
          s.lastSelectedPath = entry.path;
        }
      } else {
        s.selectedPaths.clear();
        s.selectedPaths.add(entry.path);
        s.selectedPath = entry.path;
        s.lastSelectedPath = entry.path;
      }
      syncSftpSelectionDom();
    });

    row.addEventListener("mousedown", (e) => {
      if (e.button === 1) e.preventDefault();
    });

    row.addEventListener("auxclick", (e) => {
      if (e.button === 1) {
        e.preventDefault();
        sendPathToTerminal(s, entry.path);
      }
    });

    row.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!s.selectedPaths.has(entry.path)) {
        s.selectedPaths.clear();
        s.selectedPaths.add(entry.path);
        s.selectedPath = entry.path;
        s.lastSelectedPath = entry.path;
        syncSftpSelectionDom();
      }
      openContextMenu(s, entry, e.clientX, e.clientY);
    });

    row.addEventListener("dblclick", async (e) => {
      if ((e.target as HTMLElement).closest('button, input[type="checkbox"]')) return;
      await openSftpEntry(s, entry);
    });
  });

  sftpWrap.querySelectorAll<HTMLElement>("[data-sftp-dl]").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const entry = visibleEntries[Number(btn.dataset.sftpDl)];
      if (entry) await downloadRemoteEntries(s, [entry]);
    });
  });

  sftpWrap.querySelectorAll<HTMLElement>("[data-sftp-del]").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const entry = visibleEntries[Number(btn.dataset.sftpDel)];
      if (!entry) return;
      if (!window.confirm(t("term.sftp_delete_confirm", { name: entry.name }))) return;
      try {
        await invoke("sftp_delete", { sessionId: s.id, path: entry.path, isDir: entry.isDir });
        s.selectedPaths.delete(entry.path);
        if (s.selectedPath === entry.path) s.selectedPath = Array.from(s.selectedPaths)[0] ?? null;
        await loadSftpDir(s.id, s.cwd);
      } catch (err) {
        callbacks?.showToast(String(err), true);
      }
    });
  });
}

function renderMonitor() {
  const bar = mountEl?.querySelector<HTMLElement>("#term-monitor-bar");
  if (!bar) return;
  const s = activeId && activeId !== HOME_TAB_ID ? sessions.get(activeId) : null;
  if (!s || s.kind === "local") {
    bar.classList.add("hidden");
    return;
  }
  bar.classList.remove("hidden");
  const m = s.metrics;
  if (!m) {
    bar.innerHTML = `<span class="mon-chip mono">${esc(s.label)}</span><span class="mon-muted">${esc(s.closed ? t("term.disconnected") : t("term.monitor_waiting"))}</span>`;
    return;
  }

  const cpu = m.cpuPct !== null ? `${m.cpuPct.toFixed(0)}%` : "—";
  const mem =
    m.memUsedGb !== null && m.memTotalGb !== null
      ? `${m.memUsedGb.toFixed(1)} / ${m.memTotalGb.toFixed(1)} GB`
      : "—";
  const rx = m.netRxMbps !== null ? `${m.netRxMbps.toFixed(2)}` : "—";
  const tx = m.netTxMbps !== null ? `${m.netTxMbps.toFixed(2)}` : "—";

  const diskHtml = m.disks
    .map((d) => {
      const cls = d.usedPct >= 90 ? "mon-disk crit" : d.usedPct >= 80 ? "mon-disk warn" : "mon-disk";
      return `<span class="${cls} mono">${esc(d.mount)}: ${d.usedPct}%</span>`;
    })
    .join("");

  bar.innerHTML = `
    <span class="mon-chip mono">${esc(m.hostname || s.label)}</span>
    <span class="mon-item mono">CPU ${esc(cpu)}</span>
    <span class="mon-item mono">MEM ${esc(mem)}</span>
    <span class="mon-item mono">↑${esc(tx)} ↓${esc(rx)} MB/s</span>
    ${m.uptime ? `<span class="mon-item mono">UP ${esc(m.uptime)}</span>` : ""}
    ${m.users ? `<span class="mon-item">${esc(m.users)}</span>` : ""}
    <span class="mon-disks">${diskHtml}</span>
  `;
}

function renderEmptyState() {
  const empty = mountEl?.querySelector<HTMLElement>("#term-empty");
  if (empty) empty.classList.add("hidden");
  renderHomePane();
}

function renderHomePane() {
  const pane = mountEl?.querySelector<HTMLElement>("#term-home-pane");
  if (!pane) return;
  const isHome = activeId === HOME_TAB_ID || !activeId;
  pane.classList.toggle("hidden", !isHome);
  if (!isHome) return;

  const q = homeSearch.trim().toLowerCase();
  const peers = callbacks?.getPeers() ?? [];
  const vault = callbacks?.getVault();
  const sessionsList = vault?.sessions ?? [];

  const matchQuery = (...parts: (string | undefined | null)[]) => {
    if (!q) return true;
    return parts.some((p) => (p ?? "").toLowerCase().includes(q));
  };

  const matchesAvail = (reachable: boolean) =>
    homeAvailFilter === "all" || (homeAvailFilter === "available" ? reachable : !reachable);

  const renderSavedEntryRow = (s: SavedSession) => {
    const chanIsTs = isTailscaleIp(s.host);
    const chanLabel = chanIsTs ? "TS" : "NET";
    const reachable = isSessionReachable(s);
    if (!matchesAvail(reachable)) return "";
    const addrText =
      s.protocol === "direct"
        ? `${s.host}:${s.port}`
        : `${s.username ? `${s.username}@` : ""}${s.host}:${s.port}`;
    const protoCls = s.protocol === "rdp" ? "rdp" : s.protocol === "direct" ? "direct" : "ssh";
    return `
      <div class="home-entry-row">
        <div class="home-entry-left">
          <span class="home-chan-tag ${chanIsTs ? "ts" : "net"}">${chanLabel}</span>
          <span class="home-proto-tag ${protoCls}">${esc(s.protocol)}</span>
          <span>${esc(s.label || addrText)}</span>
          <span class="home-addr-pill mono">${esc(addrText)}</span>
          ${s.protocol === "ssh" && s.proxyJump ? `<span class="badge badge-muted mono" style="font-size:10.5px">${esc(t("term.proxy_jump_badge", { jump: s.proxyJump }))}</span>` : ""}
        </div>
        <div class="toolbar" style="gap:5px">
          <button class="btn btn-sm ${reachable ? "btn-primary" : ""}" data-home-launch-sess="${esc(s.id)}" ${reachable ? "" : "disabled"}>${esc(t("term.btn_connect"))}</button>
          <button class="btn btn-sm" data-home-edit-sess="${esc(s.id)}" title="${esc(t("vault.btn_edit"))}">${SFTP_ICONS.rename}</button>
          <button class="btn btn-sm" data-home-del-sess="${esc(s.id)}" title="${esc(t("term.ctx_delete"))}">${SFTP_ICONS.trash}</button>
        </div>
      </div>`;
  };

  const renderChannelEndpointRow = (s: SavedSession, titleText: string) => {
    const chanIsTs = isTailscaleIp(s.host);
    const reachable = isSessionReachable(s);
    if (!matchesAvail(reachable)) return "";
    const protoCls = s.protocol === "rdp" ? "rdp" : s.protocol === "direct" ? "direct" : "ssh";
    return `
      <div class="home-entry-row">
        <div class="home-entry-left">
          <span class="home-chan-tag ${chanIsTs ? "ts" : "net"}">${chanIsTs ? "TS" : "NET"}</span>
          <span class="home-proto-tag ${protoCls}">${esc(s.protocol)}</span>
          <span>${esc(titleText)}</span>
          <span class="home-addr-pill mono">${esc(s.host)}:${s.port}</span>
        </div>
        <div class="toolbar" style="gap:5px">
          <button class="btn btn-sm ${reachable ? "btn-primary" : ""}" data-home-launch-sess="${esc(s.id)}" ${reachable ? "" : "disabled"}>${esc(t("term.btn_connect"))}</button>
          <button class="btn btn-sm" data-home-edit-sess="${esc(s.id)}" title="${esc(t("vault.btn_edit"))}">${SFTP_ICONS.rename}</button>
          <button class="btn btn-sm" data-home-del-sess="${esc(s.id)}" title="${esc(t("term.ctx_delete"))}">${SFTP_ICONS.trash}</button>
        </div>
      </div>`;
  };

  const protoVisible = (proto: "ssh" | "rdp" | "direct") =>
    homeProtoFilter === "all" || homeProtoFilter === proto;

  const isLinkedToPeer = (s: SavedSession, p: PeerInfo) =>
    s.linkedHost === p.hostname || (!s.isCustomHost && (s.host === p.tailscaleIp || s.hostname === p.hostname));

  const filteredPeers = peers.filter((p) => {
    const peerSessions = sessionsList.filter((s) => isLinkedToPeer(s, p));
    const hasNet = peerSessions.some((s) => !isTailscaleIp(s.host));
    if (homeSourceFilter === "custom" && !hasNet) return false;
    if (homeProtoFilter !== "all" && !protoVisible(homeProtoFilter)) return false;
    const displayName = callbacks?.getHostDisplayName(p.hostname, p.hostname) ?? p.hostname;
    return (
      matchQuery(displayName, p.hostname, p.tailscaleIp, p.os, p.dnsName) ||
      peerSessions.some((s) => matchQuery(s.username, s.label, s.host, s.protocol))
    );
  });

  const sortedPeers = [...filteredPeers].sort((a, b) => {
    if (homeSort === "name") {
      const aName = callbacks?.getHostDisplayName(a.hostname, a.hostname) ?? a.hostname;
      const bName = callbacks?.getHostDisplayName(b.hostname, b.hostname) ?? b.hostname;
      return aName.localeCompare(bName);
    }
    if (homeSort === "recent") {
      const aMax = Math.max(
        0,
        ...sessionsList
          .filter((s) => s.linkedHost === a.hostname || s.host === a.tailscaleIp || s.hostname === a.hostname)
          .map((s) => s.updatedAt || 0)
      );
      const bMax = Math.max(
        0,
        ...sessionsList
          .filter((s) => s.linkedHost === b.hostname || s.host === b.tailscaleIp || s.hostname === b.hostname)
          .map((s) => s.updatedAt || 0)
      );
      if (bMax !== aMax) return bMax - aMax;
    }
    return Number(b.online) - Number(a.online) || a.hostname.localeCompare(b.hostname);
  });

  const tsCardsHtml = sortedPeers
    .map((p) => {
      const key = `ts:${p.tailscaleIp}`;
      const expanded = expandedHosts.has(key);
      const ports = callbacks?.getPeerPorts(p.hostname) ?? { rustdesk: 21118, rdp: 3389, ssh: 22 };
      const probe = callbacks?.getPeerProbe(p.tailscaleIp);
      const headless = callbacks?.isPeerHeadless(p.hostname) ?? false;
      const displayName = callbacks?.getHostDisplayName(p.hostname, p.hostname) ?? p.hostname;
      const hasAlias = displayName !== p.hostname;
      const allPeerLinked = sessionsList.filter((s) => isLinkedToPeer(s, p));
      const activeChan = hostChannelFilter.get(key) ?? "";

      const chanAllowsTs =
        homeSourceFilter !== "custom" && (!activeChan || activeChan === "ts");
      const chanAllowsNet = (ip: string) =>
        homeSourceFilter !== "tailscale" && (!activeChan || activeChan === `net:${ip}`);
      const chanAllowsSession = (s: SavedSession) =>
        isTailscaleIp(s.host) ? chanAllowsTs : chanAllowsNet(s.host);

      const peerVisibleSessions = allPeerLinked.filter(
        (s) => chanAllowsSession(s) && (homeProtoFilter === "all" || s.protocol === homeProtoFilter)
      );

      // Account-less NET endpoints move into the unified top 3 protocol slots.
      const topNetDirect = peerVisibleSessions.filter(
        (s) => !isTailscaleIp(s.host) && s.protocol === "direct" && isChannelEndpointSession(s)
      );
      const topNetRdp = peerVisibleSessions.filter(
        (s) => !isTailscaleIp(s.host) && s.protocol === "rdp" && isChannelEndpointSession(s)
      );
      const topNetSsh = peerVisibleSessions.filter(
        (s) => !isTailscaleIp(s.host) && s.protocol === "ssh" && isChannelEndpointSession(s)
      );
      const topIds = new Set([...topNetDirect, ...topNetRdp, ...topNetSsh].map((s) => s.id));
      const accountSessions = peerVisibleSessions.filter((s) => !topIds.has(s.id));

      const sortSessions = (arr: SavedSession[]) =>
        [...arr].sort((a, b) => {
          const aTs = isTailscaleIp(a.host) ? 0 : 1;
          const bTs = isTailscaleIp(b.host) ? 0 : 1;
          if (aTs !== bTs) return aTs - bTs;
          if (a.port !== b.port) return a.port - b.port;
          return (a.username || a.label).localeCompare(b.username || b.label);
        });
      const rdpSavedHtml = sortSessions(accountSessions.filter((s) => s.protocol === "rdp"))
        .map(renderSavedEntryRow)
        .join("");
      const sshSavedHtml = sortSessions(accountSessions.filter((s) => s.protocol === "ssh"))
        .map(renderSavedEntryRow)
        .join("");
      const directSavedHtml = sortSessions(accountSessions.filter((s) => s.protocol === "direct"))
        .map(renderSavedEntryRow)
        .join("");
      const savedRows = [
        directSavedHtml
          ? `<div class="home-sub-divider">Direct</div>${directSavedHtml}`
          : "",
        rdpSavedHtml
          ? `<div class="home-sub-divider">${esc(t("term.home_group_rdp"))}</div>${rdpSavedHtml}`
          : "",
        sshSavedHtml
          ? `<div class="home-sub-divider">${esc(t("term.home_group_ssh"))}</div>${sshSavedHtml}`
          : "",
      ].join("");

      // Build clickable header address pills (no parentheses around ports).
      const tsParts: string[] = [];
      if (ports.rustdesk > 0 && (probe?.rustdeskOpen || true)) tsParts.push(`RD:${ports.rustdesk}`);
      if (probe?.sshOpen || allPeerLinked.some((s) => isTailscaleIp(s.host) && s.protocol === "ssh")) {
        tsParts.push(`SSH:${ports.ssh}`);
      }
      if (probe?.rdpOpen || allPeerLinked.some((s) => isTailscaleIp(s.host) && s.protocol === "rdp")) {
        tsParts.push(`RDP:${ports.rdp}`);
      }
      const tsPillHtml =
        homeSourceFilter !== "custom"
          ? `<button type="button" class="home-addr-pill home-filter-pill mono ${activeChan === "ts" ? "active" : ""}" data-host-filter-key="${esc(key)}" data-host-filter-val="ts" title="${esc(t("term.filter_channel_tip"))}">TS ${esc(p.tailscaleIp)}${tsParts.length ? ` ${esc(tsParts.join(" / "))}` : ""}</button>`
          : "";

      const netSessions = allPeerLinked.filter((s) => !isTailscaleIp(s.host));
      const netMap = new Map<string, { rd: Set<number>; ssh: Set<number>; rdp: Set<number> }>();
      for (const ns of netSessions) {
        const entry = netMap.get(ns.host) ?? {
          rd: new Set<number>(),
          ssh: new Set<number>(),
          rdp: new Set<number>(),
        };
        if (ns.protocol === "direct") entry.rd.add(ns.port);
        else if (ns.protocol === "rdp") entry.rdp.add(ns.port);
        else entry.ssh.add(ns.port);
        netMap.set(ns.host, entry);
      }
      const hasNetLinks = netMap.size > 0;
      const netBadgesHtml =
        homeSourceFilter !== "tailscale"
          ? Array.from(netMap.entries())
              .map(([ip, ps]) => {
                const rdPorts = Array.from(ps.rd).sort((a, b) => a - b);
                const sshPorts = Array.from(ps.ssh).sort((a, b) => a - b);
                const rdpPorts = Array.from(ps.rdp).sort((a, b) => a - b);
                const parts: string[] = [];
                if (rdPorts.length > 0) parts.push(`RD:${rdPorts.join(",")}`);
                if (sshPorts.length > 0) parts.push(`SSH:${sshPorts.join(",")}`);
                if (rdpPorts.length > 0) parts.push(`RDP:${rdpPorts.join(",")}`);
                const fval = `net:${ip}`;
                return `<button type="button" class="home-addr-pill home-filter-pill mono ${activeChan === fval ? "active" : ""}" data-host-filter-key="${esc(key)}" data-host-filter-val="${esc(fval)}" title="${esc(t("term.filter_channel_tip"))}">NET ${esc(ip)}${parts.length ? ` ${esc(parts.join(" / "))}` : ""}</button>`;
              })
              .join("")
          : "";
      const rdpStatus = probe?.rdpOpen
        ? `<span class="badge badge-ok" style="font-size:10.5px">RDP</span>`
        : "";
      const sshStatus = probe?.sshOpen
        ? `<span class="badge badge-ok" style="font-size:10.5px">SSH</span>`
        : "";

      const rdReady = p.online && (probe ? probe.rustdeskOpen : true);
      const rdpReady = p.online && !!probe?.rdpOpen;
      const sshReady = p.online && !!probe?.sshOpen;

      const directRow = protoVisible("direct")
        ? `${
            chanAllowsTs && matchesAvail(rdReady)
              ? `<div class="home-entry-row">
                  <div class="home-entry-left">
                    <span class="home-chan-tag ts">TS</span>
                    <span class="home-proto-tag direct">Direct</span>
                    <span>RustDesk</span>
                    <span class="home-addr-pill mono">${esc(p.tailscaleIp)}:${ports.rustdesk}</span>
                    ${headless ? `<span class="headless-chip">${esc(t("dashboard.headless_badge"))}</span>` : ""}
                  </div>
                  <div class="toolbar" style="gap:6px">
                    <button class="btn btn-sm ${headless ? "btn-warn-outline" : ""}" data-home-headless="${esc(p.hostname)}" title="${esc(t("term.headless_toggle_tip"))}">${esc(headless ? t("term.headless_on") : t("term.headless_off"))}</button>
                    <button class="btn btn-sm ${rdReady ? (headless ? "btn-warn-outline" : "btn-primary") : ""}" data-home-direct="${esc(p.tailscaleIp)}" ${rdReady ? "" : "disabled"}>${esc(t("term.btn_connect"))}</button>
                  </div>
                </div>`
              : ""
          }${topNetDirect.map((s) => renderChannelEndpointRow(s, "RustDesk")).join("")}`
        : "";
      const rdpRow = protoVisible("rdp")
        ? `${
            chanAllowsTs && matchesAvail(rdpReady)
              ? `<div class="home-entry-row">
                  <div class="home-entry-left">
                    <span class="home-chan-tag ts">TS</span>
                    <span class="home-proto-tag rdp">RDP</span>
                    <span>${esc(t("dashboard.btn.rdp"))}</span>
                    <span class="home-addr-pill mono">${esc(p.tailscaleIp)}:${ports.rdp}</span>
                  </div>
                  <button class="btn btn-sm ${rdpReady ? "btn-primary" : ""}" data-home-rdp="${esc(p.tailscaleIp)}" data-home-rdp-port="${ports.rdp}" ${rdpReady ? "" : "disabled"}>${esc(t("term.btn_connect"))}</button>
                </div>`
              : ""
          }${topNetRdp.map((s) => renderChannelEndpointRow(s, t("dashboard.btn.rdp"))).join("")}`
        : "";
      const sshRow = protoVisible("ssh")
        ? `${
            chanAllowsTs && matchesAvail(sshReady)
              ? `<div class="home-entry-row">
                  <div class="home-entry-left">
                    <span class="home-chan-tag ts">TS</span>
                    <span class="home-proto-tag ssh">SSH</span>
                    <span>${esc(t("term.quick_ssh"))}</span>
                    <span class="home-addr-pill mono">${esc(p.tailscaleIp)}:${ports.ssh}</span>
                  </div>
                  <button class="btn btn-sm ${sshReady ? "btn-primary" : ""}" data-home-ssh-host="${esc(p.tailscaleIp)}" data-home-ssh-name="${esc(p.hostname)}" data-home-ssh-port="${ports.ssh}" ${sshReady ? "" : "disabled"}>${esc(t("term.btn_connect"))}</button>
                </div>`
              : ""
          }${topNetSsh.map((s) => renderChannelEndpointRow(s, t("term.quick_ssh"))).join("")}`
        : "";

      const allRowsHtml = directRow + rdpRow + sshRow + savedRows;
      if (homeAvailFilter !== "all" && !allRowsHtml.trim()) {
        return "";
      }

      return `
        <div class="home-device-card">
          <div class="home-device-head" data-home-toggle="${esc(key)}">
            <div class="home-device-title" style="flex-wrap:wrap">
              ${expanded ? SFTP_ICONS.chevronDown : SFTP_ICONS.chevronRight}
              <span class="term-tab-dot ${p.online ? "open" : "closed"}"></span>
              <span class="home-chan-tag ts">TS</span>
              ${hasNetLinks && homeSourceFilter !== "tailscale" ? `<span class="home-chan-tag net">NET</span>` : ""}
              <span>${esc(displayName)}</span>
              ${hasAlias ? `<span class="home-orig-name mono">${esc(p.hostname)}</span>` : ""}
              <button type="button" class="host-alias-btn" data-home-edit-alias-key="${esc(p.hostname)}" data-home-edit-alias-orig="${esc(p.hostname)}" title="${esc(t("host.alias_edit_tip"))}">${SFTP_ICONS.rename}</button>
              <button type="button" class="host-alias-btn" data-home-ft-ts="${esc(p.tailscaleIp)}" title="${esc(t("nav.transfer"))}">${SFTP_ICONS.tunnel}</button>
              ${headless ? `<span class="headless-chip">${esc(t("dashboard.headless_badge"))}</span>` : ""}
              ${tsPillHtml}
              ${netBadgesHtml}
            </div>
            <div class="toolbar" style="gap:6px">
              ${rdpStatus}${sshStatus}
              <span class="badge badge-muted" style="font-size:10.5px">${esc(p.os)}</span>
            </div>
          </div>
          ${expanded ? `<div class="home-entry-list">${allRowsHtml}</div>` : ""}
        </div>`;
    })
    .join("");

  // Standalone custom hosts (not linked to an existing Tailscale device), grouped by host identity
  const customMap = new Map<string, SavedSession[]>();
  if (homeSourceFilter !== "tailscale") {
    for (const s of sessionsList) {
      if (!s.isCustomHost) continue;
      if (s.linkedHost && peers.some((p) => p.hostname === s.linkedHost)) continue;
      if (homeProtoFilter !== "all" && s.protocol !== homeProtoFilter) continue;
      const groupKey = (s.hostname || s.host).trim();
      const cAlias = callbacks?.getHostDisplayName(groupKey, groupKey) ?? groupKey;
      if (!matchQuery(cAlias, s.host, s.hostname, s.label, s.username, s.protocol)) continue;
      const arr = customMap.get(groupKey) ?? [];
      arr.push(s);
      customMap.set(groupKey, arr);
    }
  }
  const sortedCustomEntries = Array.from(customMap.entries()).sort((a, b) => {
    if (homeSort === "name") {
      const aName = callbacks?.getHostDisplayName(a[0], a[0]) ?? a[0];
      const bName = callbacks?.getHostDisplayName(b[0], b[0]) ?? b[0];
      return aName.localeCompare(bName);
    }
    const aMax = Math.max(0, ...a[1].map((s) => s.updatedAt || 0));
    const bMax = Math.max(0, ...b[1].map((s) => s.updatedAt || 0));
    return bMax - aMax;
  });
  const customHtml = sortedCustomEntries
    .map(([groupKey, items]) => {
      const key = `custom:${groupKey}`;
      if (!initializedCustomHosts.has(key)) {
        initializedCustomHosts.add(key);
        if (sortedCustomEntries.length <= 3) expandedHosts.add(key);
      }
      const expanded = expandedHosts.has(key);
      const primaryHost = items[0]?.host || groupKey;
      const fallback = groupKey;
      const displayName =
        callbacks?.getHostDisplayName(groupKey, groupKey === primaryHost ? fallback : groupKey) ?? fallback;
      const displayFinal =
        displayName === groupKey && groupKey === primaryHost
          ? callbacks?.getHostAlias(primaryHost) || fallback
          : displayName;
      const hasAlias = displayFinal !== fallback && fallback !== primaryHost;
      const chanIsTs = isTailscaleIp(primaryHost);
      const activeChan = hostChannelFilter.get(key) ?? "";
      const ipGroups = new Map<string, { rd: Set<number>; ssh: Set<number>; rdp: Set<number> }>();
      let hasOpenDirect = false;
      let hasOpenRdp = false;
      let hasOpenSsh = false;
      let detectedOs = items.find((i) => i.osHint && i.osHint.trim())?.osHint?.trim() || "";
      for (const it of items) {
        const entry = ipGroups.get(it.host) ?? {
          rd: new Set<number>(),
          ssh: new Set<number>(),
          rdp: new Set<number>(),
        };
        if (it.protocol === "direct") entry.rd.add(it.port);
        else if (it.protocol === "rdp") entry.rdp.add(it.port);
        else entry.ssh.add(it.port);
        ipGroups.set(it.host, entry);

        const detail = callbacks?.getEndpointProbeDetail?.(it.host, it.port);
        const isOpen = detail ? detail.open : callbacks?.getEndpointProbe(it.host, it.port);
        if (isOpen === true) {
          if (it.protocol === "direct") hasOpenDirect = true;
          else if (it.protocol === "rdp") hasOpenRdp = true;
          else hasOpenSsh = true;
        }
        if (!detectedOs && detail?.osHint) {
          detectedOs = detail.osHint;
        }
      }
      const addrPillsHtml = Array.from(ipGroups.entries())
        .map(([ip, ps]) => {
          const rdP = Array.from(ps.rd).sort((a, b) => a - b);
          const sshP = Array.from(ps.ssh).sort((a, b) => a - b);
          const rdpP = Array.from(ps.rdp).sort((a, b) => a - b);
          const parts: string[] = [];
          if (rdP.length > 0) parts.push(`RD:${rdP.join(",")}`);
          if (sshP.length > 0) parts.push(`SSH:${sshP.join(",")}`);
          if (rdpP.length > 0) parts.push(`RDP:${rdpP.join(",")}`);
          const tag = isTailscaleIp(ip) ? "TS" : "NET";
          const fval = `ip:${ip}`;
          return `<button type="button" class="home-addr-pill home-filter-pill mono ${activeChan === fval ? "active" : ""}" data-host-filter-key="${esc(key)}" data-host-filter-val="${esc(fval)}" title="${esc(t("term.filter_channel_tip"))}">${tag} ${esc(ip)}${parts.length ? ` ${esc(parts.join(" / "))}` : ""}</button>`;
        })
        .join("");

      const visibleCustomItems = items.filter((it) => !activeChan || activeChan === `ip:${it.host}`);
      const primaryItems = visibleCustomItems.filter((it) => isChannelEndpointSession(it));
      const savedItems = visibleCustomItems.filter((it) => !isChannelEndpointSession(it));
      const sortByPort = (arr: SavedSession[]) =>
        [...arr].sort((a, b) => a.port - b.port || (a.username || a.label).localeCompare(b.username || b.label));

      const primaryRowsHtml = [
        ...sortByPort(primaryItems.filter((i) => i.protocol === "direct")).map((it) =>
          renderChannelEndpointRow(it, "RustDesk")
        ),
        ...sortByPort(primaryItems.filter((i) => i.protocol === "rdp")).map((it) =>
          renderChannelEndpointRow(it, t("dashboard.btn.rdp"))
        ),
        ...sortByPort(primaryItems.filter((i) => i.protocol === "ssh")).map((it) =>
          renderChannelEndpointRow(it, t("term.quick_ssh"))
        ),
      ].join("");

      const directSavedHtml = sortByPort(savedItems.filter((i) => i.protocol === "direct"))
        .map(renderSavedEntryRow)
        .join("");
      const rdpSavedHtml = sortByPort(savedItems.filter((i) => i.protocol === "rdp"))
        .map(renderSavedEntryRow)
        .join("");
      const sshSavedHtml = sortByPort(savedItems.filter((i) => i.protocol === "ssh"))
        .map(renderSavedEntryRow)
        .join("");

      const savedRowsHtml = [
        directSavedHtml ? `<div class="home-sub-divider">Direct</div>${directSavedHtml}` : "",
        rdpSavedHtml ? `<div class="home-sub-divider">${esc(t("term.home_group_rdp"))}</div>${rdpSavedHtml}` : "",
        sshSavedHtml ? `<div class="home-sub-divider">${esc(t("term.home_group_ssh"))}</div>${sshSavedHtml}` : "",
      ].join("");

      const rowsHtml = primaryRowsHtml + savedRowsHtml;
      if (homeAvailFilter !== "all" && !rowsHtml.trim()) {
        return "";
      }
      const isRefreshingHost = refreshingCustomHosts.has(groupKey);
      const statusPillsHtml = [
        hasOpenDirect ? `<span class="badge badge-ok" style="font-size:10.5px">DIRECT</span>` : "",
        hasOpenRdp ? `<span class="badge badge-ok" style="font-size:10.5px">RDP</span>` : "",
        hasOpenSsh ? `<span class="badge badge-ok" style="font-size:10.5px">SSH</span>` : "",
        detectedOs ? `<span class="badge badge-muted" style="font-size:10.5px">${esc(detectedOs)}</span>` : "",
      ].join("");
      return `
        <div class="home-device-card">
          <div class="home-device-head" data-home-toggle="${esc(key)}">
            <div class="home-device-title" style="flex-wrap:wrap">
              ${expanded ? SFTP_ICONS.chevronDown : SFTP_ICONS.chevronRight}
              ${SFTP_ICONS.monitor}
              <span class="home-chan-tag ${chanIsTs ? "ts" : "net"}">${chanIsTs ? "TS" : "NET"}</span>
              <span>${esc(displayFinal)}</span>
              ${hasAlias ? `<span class="home-orig-name mono">${esc(fallback)}</span>` : ""}
              <button type="button" class="host-alias-btn" data-home-edit-alias-key="${esc(groupKey)}" data-home-edit-alias-orig="${esc(fallback)}" title="${esc(t("host.alias_edit_tip"))}">${SFTP_ICONS.rename}</button>
              <button type="button" class="host-alias-btn ${isRefreshingHost ? "spin" : ""}" data-home-refresh-custom="${esc(groupKey)}" title="${esc(t("term.refresh_host_tip"))}">${SFTP_ICONS.refresh}</button>
              <button type="button" class="host-alias-btn" data-home-ft-custom="${esc(groupKey)}" title="${esc(t("nav.transfer"))}">${SFTP_ICONS.tunnel}</button>
              ${addrPillsHtml}
            </div>
            <div class="toolbar" style="gap:6px">
              ${statusPillsHtml}
              <span class="badge badge-muted" style="font-size:10.5px">${items.length}</span>
            </div>
          </div>
          ${expanded ? `<div class="home-entry-list">${rowsHtml}</div>` : ""}
        </div>`;
    })
    .join("");

  const emptyHint =
    !tsCardsHtml && !customHtml
      ? `<div class="sftp-empty" style="text-align:left;padding:12px 2px">${esc(t("term.home_custom_empty"))}</div>`
      : "";

  const isSoftLocked = vault?.status.lockState === "softLocked";
  const isHardLocked = Boolean(vault?.status.masterProtected && !vault?.status.canLaunchSaved);
  const homeBannerHtml = isSoftLocked
    ? `<div class="vault-banner ok" style="padding:8px 12px"><span>${esc(t("vault.home_soft_locked_hint"))}</span><button type="button" class="btn btn-sm" id="home-open-vault">${esc(t("vault.btn_open_settings"))}</button></div>`
    : isHardLocked
    ? `<div class="vault-banner warn" style="padding:8px 12px"><span>${esc(t("vault.locked_home_hint"))}</span><button type="button" class="btn btn-sm" id="home-open-vault">${esc(t("vault.btn_open_settings"))}</button></div>`
    : "";
  pane.innerHTML = `
    <div class="home-header">
      <div class="home-search">
        <input id="home-search-input" type="text" value="${esc(homeSearch)}" placeholder="${esc(t("term.home_search"))}" />
      </div>
      <div class="toolbar">
        <button class="btn btn-sm" id="home-add-custom">${SFTP_ICONS.plus}<span>${esc(t("term.home_add_host"))}</span></button>
      </div>
    </div>
    <div class="home-filters">
      <div class="filter-pill-group">
        ${(["all", "tailscale", "custom"] as const)
          .map(
            (src) =>
              `<button class="filter-pill ${homeSourceFilter === src ? "active" : ""}" data-home-src="${src}">${esc(t(`term.filter_src_${src}`))}</button>`
          )
          .join("")}
      </div>
      <div class="filter-pill-group">
        ${(["all", "ssh", "rdp", "direct"] as const)
          .map(
            (pr) =>
              `<button class="filter-pill ${homeProtoFilter === pr ? "active" : ""}" data-home-proto="${pr}">${esc(pr === "all" ? t("term.filter_src_all") : pr.toUpperCase())}</button>`
          )
          .join("")}
      </div>
      <div class="filter-pill-group">
        ${(["all", "available", "unavailable"] as const)
          .map(
            (av) =>
              `<button class="filter-pill ${homeAvailFilter === av ? "active" : ""}" data-home-avail="${av}">${esc(t(`term.filter_avail_${av}`))}</button>`
          )
          .join("")}
      </div>
      <select id="home-sort-select" style="width:auto;padding:4px 8px;font-size:12px">
        <option value="online" ${homeSort === "online" ? "selected" : ""}>${esc(t("term.sort_online"))}</option>
        <option value="recent" ${homeSort === "recent" ? "selected" : ""}>${esc(t("term.sort_recent"))}</option>
        <option value="name" ${homeSort === "name" ? "selected" : ""}>${esc(t("term.sort_name"))}</option>
      </select>
    </div>
    ${homeBannerHtml}
    <div class="home-device-grid">${tsCardsHtml}${customHtml}${emptyHint}</div>
  `;

  const searchInput = pane.querySelector<HTMLInputElement>("#home-search-input");
  searchInput?.addEventListener("input", () => {
    const pos = searchInput.selectionStart ?? searchInput.value.length;
    homeSearch = searchInput.value;
    renderHomePane();
    const next = pane.querySelector<HTMLInputElement>("#home-search-input");
    if (next) {
      next.focus();
      next.setSelectionRange(pos, pos);
    }
  });
  pane.querySelectorAll<HTMLElement>("[data-home-src]").forEach((btn) => {
    btn.addEventListener("click", () => {
      homeSourceFilter = btn.dataset.homeSrc as "all" | "tailscale" | "custom";
      renderHomePane();
    });
  });
  pane.querySelectorAll<HTMLElement>("[data-home-proto]").forEach((btn) => {
    btn.addEventListener("click", () => {
      homeProtoFilter = btn.dataset.homeProto as "all" | "ssh" | "rdp" | "direct";
      renderHomePane();
    });
  });
  pane.querySelectorAll<HTMLElement>("[data-home-avail]").forEach((btn) => {
    btn.addEventListener("click", () => {
      homeAvailFilter = btn.dataset.homeAvail as "all" | "available" | "unavailable";
      renderHomePane();
    });
  });
  pane.querySelector<HTMLSelectElement>("#home-sort-select")?.addEventListener("change", (ev) => {
    homeSort = (ev.target as HTMLSelectElement).value as "online" | "recent" | "name";
    renderHomePane();
  });
  pane.querySelector("#home-open-vault")?.addEventListener("click", () => {
    callbacks?.openVaultSettings();
  });
  pane.querySelector("#home-add-custom")?.addEventListener("click", () => {
    void openAddOrEditSessionModal(null);
  });
  pane.querySelectorAll<HTMLElement>("[data-home-edit-alias-key]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const k = btn.dataset.homeEditAliasKey;
      const orig = btn.dataset.homeEditAliasOrig || k;
      if (k && orig) callbacks?.openHostAliasModal(k, orig);
    });
  });
  pane.querySelectorAll<HTMLElement>("[data-home-ft-ts]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const ip = btn.dataset.homeFtTs;
      const peer = peers.find((x) => x.tailscaleIp === ip);
      if (!peer) return;
      const ports = callbacks?.getPeerPorts(peer.hostname) ?? { rustdesk: 21118, rdp: 3389, ssh: 22 };
      const probe = callbacks?.getPeerProbe(peer.tailscaleIp);
      callbacks?.onOpenFileTransfer?.({
        host: peer.tailscaleIp,
        hostname: peer.hostname,
        port: ports.ssh,
        isTailscale: true,
        sshOpen: peer.online && probe?.sshOpen === true,
        rustdeskOpen: peer.online && (probe ? probe.rustdeskOpen : true),
        rustdeskPort: ports.rustdesk,
      });
    });
  });
  pane.querySelectorAll<HTMLElement>("[data-home-refresh-custom]").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const groupKey = btn.dataset.homeRefreshCustom;
      if (!groupKey || refreshingCustomHosts.has(groupKey)) return;
      const items = customMap.get(groupKey) ?? [];
      const endpoints = items.map((it) => ({ host: it.host, port: it.port }));
      if (endpoints.length === 0) return;
      refreshingCustomHosts.add(groupKey);
      renderHomePane();
      try {
        if (callbacks?.onProbeSpecificEndpoints) {
          await callbacks.onProbeSpecificEndpoints(endpoints);
        } else {
          callbacks?.onProbeEndpoints();
        }
      } finally {
        refreshingCustomHosts.delete(groupKey);
        renderHomePane();
      }
    });
  });
  pane.querySelectorAll<HTMLElement>("[data-home-ft-custom]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const groupKey = btn.dataset.homeFtCustom;
      if (!groupKey) return;
      const items = customMap.get(groupKey) ?? [];
      const sshItem = items.find((i) => i.protocol === "ssh");
      const rdItem = items.find((i) => i.protocol === "direct");
      const ip = sshItem?.host || rdItem?.host || items[0]?.host || groupKey;
      callbacks?.onOpenFileTransfer?.({
        host: ip,
        hostname: groupKey,
        port: sshItem?.port ?? 22,
        isTailscale: isTailscaleIp(ip),
        sshOpen: Boolean(sshItem),
        rustdeskOpen: Boolean(rdItem),
        rustdeskPort: rdItem?.port ?? 21118,
      });
    });
  });
  pane.querySelectorAll<HTMLElement>("[data-home-edit-sess]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.homeEditSess;
      const sess = sessionsList.find((x) => x.id === id);
      if (sess) void openAddOrEditSessionModal(sess);
    });
  });
  pane.querySelectorAll<HTMLElement>("[data-host-filter-key]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const k = btn.dataset.hostFilterKey;
      const val = btn.dataset.hostFilterVal;
      if (!k || !val) return;
      if (hostChannelFilter.get(k) === val) {
        hostChannelFilter.delete(k);
      } else {
        hostChannelFilter.set(k, val);
      }
      expandedHosts.add(k);
      renderHomePane();
    });
  });
  pane.querySelectorAll<HTMLElement>("[data-home-toggle]").forEach((el) => {
    el.addEventListener("click", () => {
      const k = el.dataset.homeToggle;
      if (!k) return;
      if (expandedHosts.has(k)) expandedHosts.delete(k);
      else expandedHosts.add(k);
      renderHomePane();
    });
  });
  pane.querySelectorAll<HTMLElement>("[data-home-headless]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const hn = btn.dataset.homeHeadless;
      if (hn) {
        callbacks?.togglePeerHeadless(hn);
        renderHomePane();
      }
    });
  });
  pane.querySelectorAll<HTMLElement>("[data-home-direct]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const ip = btn.dataset.homeDirect;
      const peer = peers.find((p) => p.tailscaleIp === ip);
      if (peer) callbacks?.onConnectDirect(peer);
    });
  });
  pane.querySelectorAll<HTMLElement>("[data-home-rdp]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const ip = btn.dataset.homeRdp;
      const port = Number(btn.dataset.homeRdpPort || "3389");
      const peer = peers.find((p) => p.tailscaleIp === ip);
      if (ip) void openRdpConnectModal({ hostname: peer?.hostname || ip, ip, port });
    });
  });
  pane.querySelectorAll<HTMLElement>("[data-home-ssh-host]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const ip = btn.dataset.homeSshHost ?? "";
      const hostname = btn.dataset.homeSshName ?? "";
      const port = Number(btn.dataset.homeSshPort || "22");
      void openTerminalConnectModal({ hostname, ip, port });
    });
  });
  pane.querySelectorAll<HTMLElement>("[data-home-launch-sess]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.homeLaunchSess;
      const sess = sessionsList.find((x) => x.id === id);
      if (!sess) return;
      if (sess.protocol === "rdp") {
        if (isChannelEndpointSession(sess)) {
          void openRdpConnectModal({
            hostname: sess.hostname || sess.host,
            ip: sess.host,
            port: sess.port,
            isCustomHost: sess.isCustomHost,
            linkedHost: sess.linkedHost ?? null,
            explicitStandalone: sess.isCustomHost && !sess.linkedHost,
          });
        } else {
          void launchSavedRdpSession(sess);
        }
      } else if (sess.protocol === "direct") {
        callbacks?.onConnectDirectTarget(sess.host, sess.port);
      } else if (isChannelEndpointSession(sess)) {
        void openTerminalConnectModal({
          hostname: sess.hostname || sess.host,
          ip: sess.host,
          port: sess.port,
          isCustomHost: sess.isCustomHost,
          linkedHost: sess.linkedHost ?? null,
          explicitStandalone: sess.isCustomHost && !sess.linkedHost,
        });
      } else {
        void launchSavedSshSession(sess);
      }
    });
  });
  pane.querySelectorAll<HTMLElement>("[data-home-del-sess]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.homeDelSess;
      if (!id) return;
      if (!window.confirm(t("term.home_delete_confirm"))) return;
      try {
        const snap = await invoke<VaultSnapshot>("vault_delete_session", { id });
        callbacks?.setVault(snap);
        renderHomePane();
      } catch (err) {
        callbacks?.showToast(String(err), true);
      }
    });
  });
}

function promptInlineUnlock(onUnlocked: () => void, onManual: () => void) {
  let errMsg = "";
  const draw = () => {
    const host = showSubModal(`
      <div class="modal-dialog" style="width:min(400px,calc(100vw - 32px))">
        <div class="modal-head">
          <h3 class="modal-title">${esc(t("vault.unlock_title"))}</h3>
          <button class="icon-btn" data-sub-close>×</button>
        </div>
        <form class="modal-body" id="inline-unlock-form">
          <p class="panel-desc" style="margin:0">${esc(t("vault.inline_unlock_desc"))}</p>
          <div class="eye-input-wrap">
            <input id="inline-unlock-pwd" type="password" placeholder="${esc(t("vault.master_placeholder"))}" required autocomplete="current-password" />
            <button type="button" class="icon-btn icon-btn-bordered" id="inline-unlock-eye">${SFTP_ICONS.eye}</button>
          </div>
          ${errMsg ? `<div class="badge badge-err">${esc(errMsg)}</div>` : ""}
          <div class="modal-footer" style="padding:10px 0 0;background:transparent;border-top:none">
            <button type="button" class="btn" id="inline-unlock-manual">${esc(t("vault.btn_connect_manual"))}</button>
            <button type="submit" class="btn btn-primary">${esc(t("vault.btn_unlock"))}</button>
          </div>
        </form>
      </div>
    `);
    if (!host) return;
    host.querySelector("#inline-unlock-eye")?.addEventListener("click", () => {
      const inp = host.querySelector<HTMLInputElement>("#inline-unlock-pwd");
      if (inp) inp.type = inp.type === "password" ? "text" : "password";
    });
    host.querySelector("#inline-unlock-manual")?.addEventListener("click", () => {
      closeSubModal();
      onManual();
    });
    host.querySelector<HTMLFormElement>("#inline-unlock-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const pwd = host.querySelector<HTMLInputElement>("#inline-unlock-pwd")?.value ?? "";
      try {
        const snap = await invoke<VaultSnapshot>("vault_unlock", { masterPassword: pwd });
        callbacks?.setVault(snap);
        closeSubModal();
        onUnlocked();
      } catch (err) {
        errMsg = String(err);
        draw();
      }
    });
  };
  draw();
}

export async function launchSavedRdpSession(sess: SavedSession) {
  if (!sess.credentialId) {
    void openRdpConnectModal({
      hostname: sess.hostname || sess.host,
      ip: sess.host,
      port: sess.port,
      username: sess.username,
      label: sess.label,
      isCustomHost: sess.isCustomHost,
    });
    return;
  }
  const vault = callbacks?.getVault();
  if (vault?.status.masterProtected && !vault.status.canLaunchSaved) {
    promptInlineUnlock(
      () => void launchSavedRdpSession(sess),
      () =>
        void openRdpConnectModal({
          hostname: sess.hostname || sess.host,
          ip: sess.host,
          port: sess.port,
          username: sess.username,
          label: sess.label,
          isCustomHost: sess.isCustomHost,
        })
    );
    return;
  }
  callbacks?.onConnectRdp(sess.host, sess.port, sess.credentialId);
}

export async function openRdpConnectModal(prefill?: {
  hostname?: string;
  ip?: string;
  port?: number;
  username?: string;
  label?: string;
  credentialId?: string;
  isCustomHost?: boolean;
  linkedHost?: string | null;
  explicitStandalone?: boolean;
}) {
  await openTerminalConnectModal({
    ...prefill,
    protocol: "rdp",
  });
}

export async function launchSavedSshSession(sess: SavedSession) {
  if (!sess.credentialId && !sess.deviceKeyId) {
    void openTerminalConnectModal({
      hostname: sess.hostname || sess.label || sess.host,
      ip: sess.host,
      port: sess.port,
      username: sess.username,
    });
    return;
  }
  const vault = callbacks?.getVault();
  if (vault?.status.masterProtected && !vault.status.canLaunchSaved) {
    promptInlineUnlock(
      () => void launchSavedSshSession(sess),
      () =>
        void openTerminalConnectModal({
          hostname: sess.hostname || sess.label || sess.host,
          ip: sess.host,
          port: sess.port,
          username: sess.username,
        })
    );
    return;
  }
  try {
    const req: SshConnectRequest = {
      host: sess.host,
      port: sess.port,
      username: sess.username,
      authType: sess.deviceKeyId ? "key" : "password",
      credentialId: sess.credentialId ?? null,
      deviceKeyId: sess.deviceKeyId ?? null,
      identitiesOnly: !!sess.identitiesOnly,
      proxyJump: sess.proxyJump ?? null,
      savedSessionId: sess.id,
      cols: 100,
      rows: 30,
      label: sess.hostname || sess.label || sess.host,
      startupShell: sess.startupShell ?? null,
    };
    callbacks?.showToast(t("term.connecting"));
    const res = await invoke<SshConnectResponse>("ssh_connect", { req });
    createSessionPane(res, sess.hostname || sess.label || sess.host, req);
    callbacks?.onOpenTerminalTab();
  } catch (err) {
    callbacks?.showToast(String(err), true);
    void openTerminalConnectModal({
      hostname: sess.hostname || sess.label || sess.host,
      ip: sess.host,
      port: sess.port,
      username: sess.username,
      credentialId: sess.credentialId ?? "",
      deviceKeyId: sess.deviceKeyId ?? "",
      proxyJump: sess.proxyJump ?? "",
      identitiesOnly: !!sess.identitiesOnly,
      savedSessionId: sess.id,
      fallbackSessionId: sess.fallbackSessionId ?? "",
      initialError: String(err),
    });
  }
}

async function refreshSshConfigAliases() {
  try {
    sshConfigAliases = await invoke<SshConfigCandidate[]>("list_ssh_config_aliases");
  } catch {
    sshConfigAliases = [];
  }
}

function parseProxyJumpTokens(spec: string): string[] {
  return spec
    .split(",")
    .map((x) => x.trim())
    .filter((x) => x.length > 0 && x.toLowerCase() !== "none");
}

function formatProxyJumpTokenLabel(tok: string, sessionsList: SavedSession[]): string {
  if (tok.toLowerCase().startsWith("session:")) {
    const sid = tok.slice(8).trim();
    const found = sessionsList.find((x) => x.id === sid);
    if (found) {
      return (
        found.label ||
        `${found.username ? `${found.username}@` : ""}${found.host}:${found.port}`
      );
    }
    return sid.slice(0, 8) || tok;
  }
  return tok;
}

function buildProxyJumpPickerOptionsHtml(opts: {
  excludeSessionId?: string;
  excludeHost?: string;
  appendMode: boolean;
}): string {
  const vault = callbacks?.getVault();
  const sessionsList = vault?.sessions ?? [];
  const peers = callbacks?.getPeers() ?? [];
  const placeholder = opts.appendMode
    ? t("term.proxy_jump_pick_append")
    : t("term.proxy_jump_picker_none");

  const savedOpts = sessionsList
    .filter(
      (s) =>
        s.protocol === "ssh" &&
        !isChannelEndpointSession(s) &&
        s.id !== opts.excludeSessionId
    )
    .map((s) => {
      const name =
        s.label ||
        `${s.username ? `${s.username}@` : ""}${s.host}:${s.port}`;
      const authHint = s.deviceKeyId ? "key" : s.credentialId ? "pwd" : "";
      const meta = [
        `${s.username ? `${s.username}@` : ""}${s.host}:${s.port}`,
        authHint,
      ]
        .filter(Boolean)
        .join(" · ");
      return `<option value="session:${esc(s.id)}">${esc(name)} (${esc(meta)})</option>`;
    })
    .join("");

  const cfgOpts = sshConfigAliases
    .map((c) => {
      const target = [
        c.user ? `${c.user}@` : "",
        c.hostName || c.alias,
        c.port ? `:${c.port}` : "",
      ].join("");
      const keyTag = c.identityFile ? "key" : "";
      const meta = [target, keyTag].filter(Boolean).join(" · ");
      return `<option value="${esc(c.alias)}">${esc(c.alias)} (${esc(meta)})</option>`;
    })
    .join("");

  const peerOpts = peers
    .filter((p) => p.online && p.tailscaleIp !== opts.excludeHost)
    .map((p) => {
      const disp = callbacks?.getHostDisplayName(p.hostname, p.hostname) ?? p.hostname;
      const savedMatch = sessionsList.find(
        (s) =>
          s.protocol === "ssh" &&
          !isChannelEndpointSession(s) &&
          (s.host === p.tailscaleIp ||
            s.hostname === p.hostname ||
            s.linkedHost === p.hostname)
      );
      const cfgMatch = sshConfigAliases.find(
        (c) =>
          c.alias.toLowerCase() === p.hostname.toLowerCase() ||
          (c.hostName && c.hostName.toLowerCase() === p.tailscaleIp.toLowerCase())
      );
      const userHint = savedMatch?.username || cfgMatch?.user || "";
      const meta = [p.tailscaleIp, userHint ? `user: ${userHint}` : ""]
        .filter(Boolean)
        .join(" · ");
      return `<option value="${esc(p.hostname)}">${esc(disp)} (${esc(meta)})</option>`;
    })
    .join("");

  return [
    `<option value="">${esc(placeholder)}</option>`,
    savedOpts
      ? `<optgroup label="${esc(t("term.proxy_jump_optgroup_sessions"))}">${savedOpts}</optgroup>`
      : "",
    cfgOpts
      ? `<optgroup label="${esc(t("term.proxy_jump_optgroup_config"))}">${cfgOpts}</optgroup>`
      : "",
    peerOpts
      ? `<optgroup label="${esc(t("term.proxy_jump_optgroup_peers"))}">${peerOpts}</optgroup>`
      : "",
  ].join("");
}

function renderProxyJumpChipsInner(spec: string, sessionsList: SavedSession[]): string {
  const tokens = parseProxyJumpTokens(spec);
  if (tokens.length === 0) return "";
  return tokens
    .map((tok, idx) => {
      const friendly = formatProxyJumpTokenLabel(tok, sessionsList);
      const order = tokens.length > 1 ? `<span class="pj-hop-idx">#${idx + 1}</span>` : "";
      return `<span class="pj-hop-chip" title="${esc(tok)}">${order}<span>${esc(friendly)}</span><button type="button" data-pj-rm="${idx}" aria-label="Remove">×</button></span>`;
    })
    .join("");
}

function renderProxyJumpSectionHtml(opts: {
  idPrefix: string;
  value: string;
  identitiesOnly: boolean;
  excludeSessionId?: string;
  excludeHost?: string;
  forceOpen?: boolean;
}): string {
  const p = opts.idPrefix;
  const sessionsList = callbacks?.getVault()?.sessions ?? [];
  const tokens = parseProxyJumpTokens(opts.value);
  const isOpen = Boolean(opts.forceOpen || tokens.length > 0 || opts.identitiesOnly);
  const summaryBadge =
    tokens.length > 0
      ? ` <span class="badge" style="margin-left:6px;font-size:10.5px;padding:1px 6px">${esc(
          tokens.map((tok) => formatProxyJumpTokenLabel(tok, sessionsList)).join(" → ")
        )}</span>`
      : "";
  return `
    <details class="adv-dl-details" id="${esc(p)}-details" ${isOpen ? "open" : ""}>
      <summary style="font-size:12px">${esc(t("term.proxy_jump"))}${summaryBadge}</summary>
      <div style="display:flex;flex-direction:column;gap:7px;margin-top:8px">
        <div class="pj-hop-chips ${tokens.length === 0 ? "hidden" : ""}" id="${esc(p)}-chips">${renderProxyJumpChipsInner(opts.value, sessionsList)}</div>
        <div class="pj-pick-row">
          <select id="${esc(p)}-pick">${buildProxyJumpPickerOptionsHtml({
            excludeSessionId: opts.excludeSessionId,
            excludeHost: opts.excludeHost,
            appendMode: false,
          })}</select>
          <button type="button" class="btn btn-sm pj-pick-add ${tokens.length === 0 ? "hidden" : ""}" id="${esc(p)}-add-hop">${esc(t("term.proxy_jump_add_hop"))}</button>
        </div>
        <input id="${esc(p)}-input" type="text" value="${esc(opts.value)}" placeholder="${esc(t("term.proxy_jump_placeholder"))}" />
        <label class="check-row" style="margin:0;font-size:12px">
          <input type="checkbox" id="${esc(p)}-id-only" ${opts.identitiesOnly ? "checked" : ""} />
          <span>${esc(t("term.identities_only"))}</span>
        </label>
        <div style="font-size:11.5px;color:var(--text-muted)">${esc(t("term.proxy_jump_hint"))}</div>
      </div>
    </details>
  `;
}

function wireProxyJumpSection(
  root: HTMLElement,
  opts: {
    idPrefix: string;
    excludeSessionId?: string;
    excludeHost?: string;
    onChange?: (val: string, idOnly: boolean) => void;
  }
) {
  const p = opts.idPrefix;
  const chipsEl = root.querySelector<HTMLElement>(`#${p}-chips`);
  const pickSel = root.querySelector<HTMLSelectElement>(`#${p}-pick`);
  const addBtn = root.querySelector<HTMLButtonElement>(`#${p}-add-hop`);
  const inp = root.querySelector<HTMLInputElement>(`#${p}-input`);
  const idOnlyCb = root.querySelector<HTMLInputElement>(`#${p}-id-only`);
  const summaryEl = root.querySelector<HTMLElement>(`#${p}-details > summary`);
  if (!inp) return;

  let appendMode = false;

  const syncUi = () => {
    const sessionsList = callbacks?.getVault()?.sessions ?? [];
    const tokens = parseProxyJumpTokens(inp.value);
    if (chipsEl) {
      chipsEl.innerHTML = renderProxyJumpChipsInner(inp.value, sessionsList);
      chipsEl.classList.toggle("hidden", tokens.length === 0);
      chipsEl.querySelectorAll<HTMLButtonElement>("[data-pj-rm]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const idx = Number(btn.dataset.pjRm);
          const next = parseProxyJumpTokens(inp.value).filter((_, i) => i !== idx);
          inp.value = next.join(",");
          if (next.length === 0) appendMode = false;
          syncUi();
          opts.onChange?.(inp.value.trim(), Boolean(idOnlyCb?.checked));
        });
      });
    }
    if (addBtn) {
      addBtn.classList.toggle("hidden", tokens.length === 0);
      addBtn.classList.toggle("active", appendMode);
    }
    if (pickSel) {
      const firstOpt = pickSel.options[0];
      if (firstOpt) {
        firstOpt.textContent = appendMode
          ? t("term.proxy_jump_pick_append")
          : t("term.proxy_jump_picker_none");
      }
      pickSel.classList.toggle("pj-pick-append", appendMode);
    }
    if (summaryEl) {
      const badge =
        tokens.length > 0
          ? ` <span class="badge" style="margin-left:6px;font-size:10.5px;padding:1px 6px">${esc(
              tokens.map((tok) => formatProxyJumpTokenLabel(tok, sessionsList)).join(" → ")
            )}</span>`
          : "";
      summaryEl.innerHTML = `${esc(t("term.proxy_jump"))}${badge}`;
    }
  };

  addBtn?.addEventListener("click", () => {
    appendMode = !appendMode;
    syncUi();
    if (appendMode) pickSel?.focus();
  });

  pickSel?.addEventListener("change", () => {
    const picked = pickSel.value;
    if (!picked) return;
    if (appendMode) {
      const cur = parseProxyJumpTokens(inp.value);
      if (!cur.some((x) => x.toLowerCase() === picked.toLowerCase())) {
        cur.push(picked);
      }
      inp.value = cur.join(",");
    } else {
      inp.value = picked;
    }
    appendMode = false;
    pickSel.value = "";
    syncUi();
    opts.onChange?.(inp.value.trim(), Boolean(idOnlyCb?.checked));
  });

  inp.addEventListener("input", () => {
    syncUi();
    opts.onChange?.(inp.value.trim(), Boolean(idOnlyCb?.checked));
  });

  idOnlyCb?.addEventListener("change", () => {
    opts.onChange?.(inp.value.trim(), idOnlyCb.checked);
  });

  syncUi();
}

async function openAddOrEditSessionModal(existing: SavedSession | null) {
  const fetchTasks: Array<Promise<unknown>> = [
    invoke<VaultSnapshot>("vault_get_snapshot").then((fresh) => callbacks?.setVault(fresh)),
  ];
  if (existing && existing.protocol === "ssh" && !isChannelEndpointSession(existing)) {
    fetchTasks.push(refreshSshConfigAliases());
  }
  await Promise.allSettled(fetchTasks);
  const vault = callbacks?.getVault();
  const peers = callbacks?.getPeers() ?? [];
  const sessionsList = vault?.sessions ?? [];
  const vaultUnlocked = vault?.status.unlocked !== false;
  const creds = vault?.credentials ?? [];
  const dkeys = vault?.deviceKeys ?? [];
  const isEndpointMode = existing === null || isChannelEndpointSession(existing);
  const isRdpInit = existing?.protocol === "rdp";
  const isDirectInit = existing?.protocol === "direct";

  const standaloneHostNames = Array.from(
    new Set(
      sessionsList
        .filter((s) => s.isCustomHost && !s.linkedHost)
        .map((s) => (s.hostname || s.host).trim())
        .filter(Boolean)
    )
  ).sort((a, b) => a.localeCompare(b));

  const initLinkVal =
    existing?.linkedHost && peers.some((p) => p.hostname === existing.linkedHost)
      ? `peer:${existing.linkedHost}`
      : existing && existing.isCustomHost && !existing.linkedHost
      ? `custom:${(existing.hostname || existing.host).trim()}`
      : "";

  const linkOpts = [
    `<option value="">${esc(t("term.link_peer_none"))}</option>`,
    peers.length > 0
      ? `<optgroup label="Tailscale">${peers
          .map((p) => {
            const disp = callbacks?.getHostDisplayName(p.hostname, p.hostname) ?? p.hostname;
            const nameText = disp !== p.hostname ? `${disp} (${p.hostname})` : p.hostname;
            const val = `peer:${p.hostname}`;
            return `<option value="${esc(val)}" ${initLinkVal === val ? "selected" : ""}>${esc(nameText)} (${esc(p.tailscaleIp)})</option>`;
          })
          .join("")}</optgroup>`
      : "",
    standaloneHostNames.length > 0
      ? `<optgroup label="${esc(t("term.optgroup_standalone_hosts"))}">${standaloneHostNames
          .map((hn) => {
            const disp = callbacks?.getHostDisplayName(hn, hn) ?? hn;
            const val = `custom:${hn}`;
            return `<option value="${esc(val)}" ${initLinkVal === val ? "selected" : ""}>${esc(disp)}</option>`;
          })
          .join("")}</optgroup>`
      : "",
  ].join("");

  // Pure Host / Network Endpoint modal (no account/credential/key clutter)
  if (isEndpointMode) {
    const initAlias =
      existing && !existing.linkedHost
        ? callbacks?.getHostAlias(existing.hostname || existing.host) || (existing.hostname !== existing.host ? existing.hostname : "")
        : "";
    const host = showSubModal(`
      <div class="modal-dialog" style="width:min(460px,calc(100vw - 32px))">
        <div class="modal-head">
          <h3 class="modal-title">${esc(existing ? t("vault.btn_edit") : t("term.home_add_host"))}</h3>
          <button class="icon-btn" data-sub-close>×</button>
        </div>
        <form class="modal-body" id="custom-host-form">
          <div class="form-grid" style="grid-template-columns:1fr 110px">
            <div class="field">
              <label>${esc(t("term.protocol"))}</label>
              <select id="ch-proto">
                <option value="ssh" ${!isRdpInit && !isDirectInit ? "selected" : ""}>SSH</option>
                <option value="rdp" ${isRdpInit ? "selected" : ""}>RDP</option>
                <option value="direct" ${isDirectInit ? "selected" : ""}>${esc(t("term.proto_direct_label"))}</option>
              </select>
            </div>
            <div class="field">
              <label>${esc(t("term.port"))}</label>
              <input id="ch-port" type="number" min="1" max="65535" value="${existing?.port ?? 22}" required />
            </div>
          </div>
          <div class="field">
            <label>${esc(t("term.host"))}</label>
            <input id="ch-host" type="text" required value="${esc(existing?.host ?? "")}" placeholder="10.10.1.1" />
          </div>
          <div class="field">
            <label>${esc(t("term.link_peer_label"))}</label>
            <select id="ch-link">${linkOpts}</select>
          </div>
          <div class="field" id="ch-host-name-wrap">
            <label>${esc(t("term.host_name_label"))}</label>
            <input id="ch-host-name" type="text" value="${esc(initAlias)}" placeholder="Lab Server" />
          </div>
          <div class="field">
            <label>${esc(t("term.os_hint_label"))}</label>
            <select id="ch-os-hint">
              <option value="" ${!existing?.osHint ? "selected" : ""}>${esc(t("term.os_auto"))}</option>
              <option value="linux" ${existing?.osHint === "linux" ? "selected" : ""}>linux</option>
              <option value="windows" ${existing?.osHint === "windows" ? "selected" : ""}>windows</option>
              <option value="macos" ${existing?.osHint === "macos" ? "selected" : ""}>macos</option>
            </select>
          </div>
          <div class="field hidden" id="ch-host-inherit-note" style="font-size:12px;color:var(--text-muted)"></div>
          <div class="modal-footer" style="padding:10px 0 0;background:transparent;border-top:none">
            <button type="button" class="btn" data-sub-close>${esc(t("term.btn_cancel"))}</button>
            <button type="submit" class="btn btn-primary">${esc(t("term.btn_save"))}</button>
          </div>
        </form>
      </div>
    `);
    if (!host) return;
    const protoSel = host.querySelector<HTMLSelectElement>("#ch-proto");
    const portInput = host.querySelector<HTMLInputElement>("#ch-port");
    const ipInput = host.querySelector<HTMLInputElement>("#ch-host");
    const linkSel = host.querySelector<HTMLSelectElement>("#ch-link");
    const nameWrap = host.querySelector<HTMLElement>("#ch-host-name-wrap");
    const nameInput = host.querySelector<HTMLInputElement>("#ch-host-name");
    const inheritNote = host.querySelector<HTMLElement>("#ch-host-inherit-note");

    const syncLinkName = () => {
      const raw = linkSel?.value || "";
      if (raw.startsWith("peer:")) {
        const linked = raw.slice(5);
        const disp = callbacks?.getHostDisplayName(linked, linked) ?? linked;
        nameWrap?.classList.add("hidden");
        if (inheritNote) {
          inheritNote.textContent = t("term.host_name_inherited", { name: disp });
          inheritNote.classList.remove("hidden");
        }
      } else if (raw.startsWith("custom:")) {
        const ch = raw.slice(7);
        const disp = callbacks?.getHostDisplayName(ch, ch) ?? ch;
        nameWrap?.classList.add("hidden");
        if (inheritNote) {
          inheritNote.textContent = t("term.host_name_inherited", { name: disp });
          inheritNote.classList.remove("hidden");
        }
      } else {
        nameWrap?.classList.remove("hidden");
        inheritNote?.classList.add("hidden");
      }
    };

    protoSel?.addEventListener("change", () => {
      if (portInput && !existing) {
        portInput.value = protoSel.value === "rdp" ? "3389" : protoSel.value === "direct" ? "21118" : "22";
      }
    });
    linkSel?.addEventListener("change", syncLinkName);
    syncLinkName();

    host.querySelector<HTMLFormElement>("#custom-host-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const protocol = protoSel?.value ?? "ssh";
      const ip = (ipInput?.value ?? "").trim();
      const port = Number(
        portInput?.value || (protocol === "rdp" ? "3389" : protocol === "direct" ? "21118" : "22")
      );
      const rawLink = linkSel?.value || "";
      const linkedHost = rawLink.startsWith("peer:") ? rawLink.slice(5) : null;
      const customGroup = rawLink.startsWith("custom:") ? rawLink.slice(7) : null;
      const enteredName = linkedHost || customGroup ? "" : (nameInput?.value ?? "").trim();
      const resolvedHostname = linkedHost || customGroup || enteredName || ip;
      const osHintVal = host.querySelector<HTMLSelectElement>("#ch-os-hint")?.value || null;
      try {
        const snap = await invoke<VaultSnapshot>("vault_save_session", {
          session: {
            id: existing?.id ?? "",
            host: ip,
            hostname: resolvedHostname,
            protocol,
            port,
            username: "",
            label: resolvedHostname,
            authType: "auto",
            credentialId: null,
            deviceKeyId: null,
            isCustomHost: existing ? existing.isCustomHost : !isTailscaleIp(ip),
            linkedHost,
            startupShell: null,
            osHint: osHintVal,
            updatedAt: 0,
          },
        });
        callbacks?.setVault(snap);
        if (!linkedHost && !customGroup && enteredName && enteredName !== ip) {
          callbacks?.setHostAlias(resolvedHostname, enteredName, resolvedHostname);
        }
        if (linkedHost) {
          const peer = peers.find((p) => p.hostname === linkedHost);
          if (peer) expandedHosts.add(`ts:${peer.tailscaleIp}`);
        } else {
          expandedHosts.add(`custom:${resolvedHostname}`);
        }
        closeSubModal();
        renderHomePane();
        callbacks?.onProbeEndpoints();
        callbacks?.showToast(t("msg.saved"));
      } catch (err) {
        callbacks?.showToast(String(err), true);
      }
    });
    return;
  }

  // Full Session Edit modal (saved SSH / RDP / Direct account entry)
  const credOpts = [
    `<option value="">${esc(vaultUnlocked ? t("vault.none_manual") : t("vault.status_locked"))}</option>`,
    ...creds.map(
      (c) =>
        `<option value="${esc(c.id)}" ${existing.credentialId === c.id ? "selected" : ""}>${esc(c.nickname)} (${esc(c.username)})</option>`
    ),
  ].join("");
  const keyOpts = [
    `<option value="">${esc(vaultUnlocked ? t("vault.none_manual") : t("vault.status_locked"))}</option>`,
    ...dkeys.map(
      (k) =>
        `<option value="${esc(k.id)}" ${existing.deviceKeyId === k.id ? "selected" : ""}>${esc(k.nickname)} (${esc(k.username)}@${esc(k.host)})</option>`
    ),
  ].join("");
  const editChoices = collectKnownHostChoices(isRdpInit ? "rdp" : "ssh");
  const editHostPickerOpts = [
    `<option value="">${esc(t("term.host_picker_manual"))}</option>`,
    ...editChoices.map(
      (c) =>
        `<option value="${esc(c.key)}" ${c.host === existing.host && c.port === existing.port ? "selected" : ""}>${esc(c.label)}</option>`
    ),
  ].join("");
  const matchedEditPeer = peers.find(
    (p) =>
      p.tailscaleIp === existing.host ||
      (existing.linkedHost && p.hostname === existing.linkedHost) ||
      p.hostname === existing.hostname
  );
  let editTargetOs = matchedEditPeer?.os ?? "";

  const host = showSubModal(`
    <div class="modal-dialog" style="width:min(480px,calc(100vw - 32px))">
      <div class="modal-head">
        <h3 class="modal-title">${esc(t("vault.btn_edit"))}</h3>
        <button class="icon-btn" data-sub-close>×</button>
      </div>
      <form class="modal-body" id="custom-host-form">
        <div class="form-grid" style="grid-template-columns:1fr 100px">
          <div class="field">
            <label>${esc(t("term.protocol"))}</label>
            <select id="ch-proto">
              <option value="ssh" ${!isRdpInit && !isDirectInit ? "selected" : ""}>SSH</option>
              <option value="rdp" ${isRdpInit ? "selected" : ""}>RDP</option>
              <option value="direct" ${isDirectInit ? "selected" : ""}>${esc(t("term.proto_direct_label"))}</option>
            </select>
          </div>
          <div class="field">
            <label>${esc(t("term.port"))}</label>
            <input id="ch-port" type="number" min="1" max="65535" value="${existing.port}" required />
          </div>
        </div>
        <div class="field">
          <label>${esc(t("term.host_picker_label"))}</label>
          <select id="ch-host-picker">${editHostPickerOpts}</select>
        </div>
        <div class="field">
          <label>${esc(t("term.host"))}</label>
          <input id="ch-host" type="text" required value="${esc(existing.host)}" placeholder="10.10.1.1" />
        </div>
        <div class="form-grid">
          <div class="field">
            <label>${esc(t("term.session_label_optional"))}</label>
            <input id="ch-label" type="text" value="${esc(existing.label ?? "")}" placeholder="user@host" />
          </div>
          <div class="field ${isDirectInit ? "hidden" : ""}" id="ch-user-wrap">
            <label>${esc(t("term.username"))}</label>
            <input id="ch-user" type="text" value="${esc(existing.username ?? "")}" placeholder="user" />
          </div>
        </div>
        <div class="field ${isRdpInit || isDirectInit ? "hidden" : ""}" id="ch-shell-wrap">
          <label>${esc(t("term.startup_shell"))}</label>
          <select id="ch-shell">${buildShellOptionsHtml(editTargetOs, existing.startupShell || "default")}</select>
        </div>
        <div class="${isRdpInit || isDirectInit ? "hidden" : ""}" id="ch-pj-wrap">
          ${renderProxyJumpSectionHtml({
            idPrefix: "ch-pj",
            value: existing.proxyJump ?? "",
            identitiesOnly: !!existing.identitiesOnly,
            excludeSessionId: existing.id,
            excludeHost: existing.host,
          })}
        </div>
        <div class="field ${isRdpInit || isDirectInit ? "hidden" : ""}" id="ch-fallback-wrap">
          <label for="ch-fallback">${esc(t("term.fallback_entry"))}</label>
          <select id="ch-fallback">
            <option value="">${esc(t("term.fallback_none"))}</option>
            ${sessionsList
              .filter((x) => x.protocol === "ssh" && x.id !== existing.id)
              .map(
                (x) =>
                  `<option value="${esc(x.id)}" ${existing.fallbackSessionId === x.id ? "selected" : ""}>${esc(x.label || `${x.username ? `${x.username}@` : ""}${x.host}:${x.port}`)}</option>`
              )
              .join("")}
          </select>
        </div>
        <div class="field">
          <label>${esc(t("term.link_peer_label"))}</label>
          <select id="ch-link">${linkOpts}</select>
        </div>
        <div class="field ${isDirectInit ? "hidden" : ""}" id="ch-cred-wrap">
          <div class="label-action-row">
            <label for="ch-cred">${esc(t("vault.saved_cred"))}</label>
            ${!vaultUnlocked ? `<button type="button" class="btn-link" id="ch-open-vault">${esc(t("vault.btn_open_settings"))}</button>` : ""}
          </div>
          <select id="ch-cred" ${vaultUnlocked ? "" : "disabled"}>${credOpts}</select>
        </div>
        <div class="field ${isRdpInit || isDirectInit ? "hidden" : ""}" id="ch-key-wrap">
          <label>${esc(t("vault.saved_key"))}</label>
          <select id="ch-key" ${vaultUnlocked ? "" : "disabled"}>${keyOpts}</select>
        </div>
        <div class="modal-footer" style="padding:10px 0 0;background:transparent;border-top:none">
          <button type="button" class="btn" data-sub-close>${esc(t("term.btn_cancel"))}</button>
          <button type="submit" class="btn btn-primary">${esc(t("term.btn_save"))}</button>
        </div>
      </form>
    </div>
  `);
  if (!host) return;
  const protoSel = host.querySelector<HTMLSelectElement>("#ch-proto");
  const portInput = host.querySelector<HTMLInputElement>("#ch-port");
  const hostInput = host.querySelector<HTMLInputElement>("#ch-host");
  const pickerSel = host.querySelector<HTMLSelectElement>("#ch-host-picker");
  const linkSel = host.querySelector<HTMLSelectElement>("#ch-link");
  const shellSel = host.querySelector<HTMLSelectElement>("#ch-shell");
  wireProxyJumpSection(host, {
    idPrefix: "ch-pj",
    excludeSessionId: existing.id,
    excludeHost: existing.host,
  });

  protoSel?.addEventListener("change", () => {
    const isRdp = protoSel.value === "rdp";
    const isDirect = protoSel.value === "direct";
    host.querySelector("#ch-user-wrap")?.classList.toggle("hidden", isDirect);
    host.querySelector("#ch-cred-wrap")?.classList.toggle("hidden", isDirect);
    host.querySelector("#ch-key-wrap")?.classList.toggle("hidden", isRdp || isDirect);
    host.querySelector("#ch-shell-wrap")?.classList.toggle("hidden", isRdp || isDirect);
    host.querySelector("#ch-pj-wrap")?.classList.toggle("hidden", isRdp || isDirect);
    host.querySelector("#ch-fallback-wrap")?.classList.toggle("hidden", isRdp || isDirect);
  });
  pickerSel?.addEventListener("change", () => {
    const picked = editChoices.find((c) => c.key === pickerSel.value);
    if (!picked) return;
    if (hostInput) hostInput.value = picked.host;
    if (portInput) portInput.value = String(picked.port);
    if (linkSel) {
      linkSel.value = picked.linkedHost
        ? `peer:${picked.linkedHost}`
        : picked.isCustomHost
        ? `custom:${picked.hostname || picked.host}`
        : "";
    }
    editTargetOs = picked.targetOs;
    if (shellSel) {
      const curVal = shellSel.value || "default";
      shellSel.innerHTML = buildShellOptionsHtml(editTargetOs, curVal);
    }
  });
  host.querySelector("#ch-open-vault")?.addEventListener("click", () => {
    closeSubModal(true);
    callbacks?.openVaultSettings();
  });
  host.querySelector<HTMLSelectElement>("#ch-cred")?.addEventListener("change", (ev) => {
    const cid = (ev.target as HTMLSelectElement).value;
    const picked = creds.find((c) => c.id === cid);
    const uInp = host.querySelector<HTMLInputElement>("#ch-user");
    if (picked && uInp) uInp.value = picked.username;
  });
  host.querySelector<HTMLSelectElement>("#ch-key")?.addEventListener("change", (ev) => {
    const kid = (ev.target as HTMLSelectElement).value;
    const picked = dkeys.find((k) => k.id === kid);
    const uInp = host.querySelector<HTMLInputElement>("#ch-user");
    if (picked && uInp) uInp.value = picked.username;
  });
  host.querySelector<HTMLFormElement>("#custom-host-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const protocol = protoSel?.value ?? "ssh";
    const ip = (hostInput?.value ?? "").trim();
    const port = Number(
      portInput?.value || (protocol === "rdp" ? "3389" : protocol === "direct" ? "21118" : "22")
    );
    const label = (host.querySelector<HTMLInputElement>("#ch-label")?.value ?? "").trim();
    const username = protocol === "direct" ? "" : (host.querySelector<HTMLInputElement>("#ch-user")?.value ?? "").trim();
    const rawLink = linkSel?.value || "";
    const explicitLinked = rawLink.startsWith("peer:") ? rawLink.slice(5) : null;
    const explicitCustomGroup = rawLink.startsWith("custom:") ? rawLink.slice(7) : null;
    const ownership = resolveHostOwnership(
      ip,
      port,
      explicitCustomGroup || existing.hostname || label || ip,
      explicitLinked,
      Boolean(explicitCustomGroup)
    );
    const resolvedHostOwner = explicitLinked || explicitCustomGroup || ownership.hostname;
    const credentialId =
      protocol === "direct"
        ? null
        : vaultUnlocked
        ? host.querySelector<HTMLSelectElement>("#ch-cred")?.value || null
        : existing.credentialId ?? null;
    const deviceKeyId = vaultUnlocked
      ? protocol === "ssh"
        ? host.querySelector<HTMLSelectElement>("#ch-key")?.value || null
        : null
      : existing.deviceKeyId ?? null;
    const shellVal = shellSel?.value || "default";
    const pjVal = (host.querySelector<HTMLInputElement>("#ch-pj-input")?.value ?? "").trim() || null;
    const idOnlyVal = !!host.querySelector<HTMLInputElement>("#ch-pj-id-only")?.checked;
    const fbVal = (host.querySelector<HTMLSelectElement>("#ch-fallback")?.value ?? "").trim() || null;
    try {
      const snap = await invoke<VaultSnapshot>("vault_save_session", {
        session: {
          id: existing.id,
          host: ip,
          hostname: resolvedHostOwner,
          protocol,
          port,
          username,
          label: label || formatAutoLabel(username, ip, resolvedHostOwner, port, protocol === "rdp" ? 3389 : 22),
          authType: deviceKeyId ? "key" : credentialId ? "password" : "auto",
          credentialId,
          deviceKeyId,
          isCustomHost: ownership.isCustomHost,
          linkedHost: explicitLinked ?? ownership.linkedHost,
          startupShell: protocol === "ssh" && shellVal !== "default" ? shellVal : null,
          osHint: existing.osHint ?? (editTargetOs || null),
          proxyJump: protocol === "ssh" ? pjVal : null,
          identitiesOnly: protocol === "ssh" ? idOnlyVal : false,
          tunnelTemplates: existing.tunnelTemplates ?? [],
          fallbackSessionId: protocol === "ssh" ? fbVal : null,
          updatedAt: 0,
        },
      });
      callbacks?.setVault(snap);
      const effLinked = explicitLinked ?? ownership.linkedHost;
      if (effLinked) {
        const peer = peers.find((p) => p.hostname === effLinked);
        if (peer) expandedHosts.add(`ts:${peer.tailscaleIp}`);
      } else {
        expandedHosts.add(`custom:${resolvedHostOwner}`);
      }
      closeSubModal();
      renderHomePane();
      callbacks?.onProbeEndpoints();
      callbacks?.showToast(t("msg.saved"));
    } catch (err) {
      callbacks?.showToast(String(err), true);
    }
  });
}

function adhocTunnelHistKey(s: TermSession): string {
  return `rt_tunnel_hist::${s.host.trim().toLowerCase()}:${s.port}:${s.username || ""}`;
}

function loadAdhocTunnelHistory(s: TermSession): TunnelTemplate[] {
  try {
    const raw = localStorage.getItem(adhocTunnelHistKey(s));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveAdhocTunnelHistory(s: TermSession, list: TunnelTemplate[]) {
  try {
    localStorage.setItem(adhocTunnelHistKey(s), JSON.stringify(list));
  } catch {
    // Ignore storage quota errors
  }
}

function shortDomainHead(raw: string): string {
  const low = raw.trim().toLowerCase();
  if (!low || !low.includes(".") || /^\d+(\.\d+){3}$/.test(low) || low.includes(":")) {
    return "";
  }
  return low.split(".")[0] || "";
}

function findSavedSessionForTerm(s: TermSession): SavedSession | undefined {
  const list = callbacks?.getVault()?.sessions ?? [];
  if (s.savedSessionId) {
    const byId = list.find((x) => x.id === s.savedSessionId);
    if (byId) return byId;
  }
  const sHost = s.host.trim().toLowerCase();
  const sHn = (s.hostname || "").trim().toLowerCase();
  const sUser = (s.username || "").trim().toLowerCase();
  const sshAccts = list.filter((x) => x.protocol === "ssh" && !isChannelEndpointSession(x));

  // 1. Exact host + port + username
  const exact = sshAccts.find(
    (x) =>
      x.host.trim().toLowerCase() === sHost &&
      x.port === s.port &&
      (x.username || "").trim().toLowerCase() === sUser
  );
  if (exact) return exact;

  // 2. Peer / hostname / linkedHost / short-domain assisted match with same port & user
  const peers = callbacks?.getPeers() ?? [];
  const peer = peers.find(
    (p) =>
      p.tailscaleIp.trim().toLowerCase() === sHost ||
      (sHn && p.hostname.trim().toLowerCase() === sHn) ||
      (shortDomainHead(sHn) && p.hostname.trim().toLowerCase() === shortDomainHead(sHn))
  );
  const pHn = peer?.hostname.trim().toLowerCase() ?? "";
  const pIp = peer?.tailscaleIp.trim().toLowerCase() ?? "";
  const sShort = shortDomainHead(sHn) || shortDomainHead(sHost);

  const byOwner = sshAccts
    .filter((x) => x.port === s.port && (x.username || "").trim().toLowerCase() === sUser)
    .filter((x) => {
      const xh = x.host.trim().toLowerCase();
      const xhn = (x.hostname || "").trim().toLowerCase();
      const xlk = (x.linkedHost || "").trim().toLowerCase();
      return (
        (sHn && (xhn === sHn || xlk === sHn || xh === sHn)) ||
        (pHn && (xhn === pHn || xlk === pHn)) ||
        (pIp && xh === pIp) ||
        (sShort && (xhn === sShort || xlk === sShort))
      );
    })
    .sort((a, b) => {
      const at = (a.tunnelTemplates?.length ?? 0) > 0 ? 1 : 0;
      const bt = (b.tunnelTemplates?.length ?? 0) > 0 ? 1 : 0;
      return bt - at || (b.updatedAt || 0) - (a.updatedAt || 0);
    })[0];
  if (byOwner) return byOwner;

  // 3. Fallback: same host + port (prefer sessions with tunnel templates)
  return sshAccts
    .filter((x) => x.host.trim().toLowerCase() === sHost && x.port === s.port)
    .sort((a, b) => {
      const at = (a.tunnelTemplates?.length ?? 0) > 0 ? 1 : 0;
      const bt = (b.tunnelTemplates?.length ?? 0) > 0 ? 1 : 0;
      return bt - at || (b.updatedAt || 0) - (a.updatedAt || 0);
    })[0];
}

async function ensureSavedSessionForTerm(s: TermSession): Promise<SavedSession | undefined> {
  const existing = findSavedSessionForTerm(s);
  if (existing) return existing;
  const vault = callbacks?.getVault();
  if (vault?.status.unlocked === false) {
    callbacks?.showToast(t("vault.status_locked"), true);
    return undefined;
  }
  const ownership = resolveHostOwnership(s.host, s.port, s.hostname || s.host, null);
  const adhoc = loadAdhocTunnelHistory(s);
  const resolvedLabel = formatAutoLabel(s.username, s.host, ownership.hostname, s.port, 22);
  try {
    const snap = await invoke<VaultSnapshot>("vault_save_session", {
      session: {
        id: "",
        host: s.host,
        hostname: ownership.hostname,
        protocol: "ssh",
        port: s.port,
        username: s.username,
        label: s.label || resolvedLabel,
        authType: s.reconnectReq?.authType || "auto",
        credentialId: s.reconnectReq?.credentialId || null,
        deviceKeyId: s.reconnectReq?.deviceKeyId || null,
        isCustomHost: ownership.isCustomHost,
        linkedHost: ownership.linkedHost,
        startupShell: s.reconnectReq?.startupShell || null,
        osHint: null,
        proxyJump: s.reconnectReq?.proxyJump || null,
        identitiesOnly: Boolean(s.reconnectReq?.identitiesOnly),
        tunnelTemplates: adhoc,
        fallbackSessionId: null,
        updatedAt: 0,
      },
    });
    callbacks?.setVault(snap);
    const saved = snap.sessions.find(
      (x) =>
        x.protocol === "ssh" &&
        !isChannelEndpointSession(x) &&
        x.host === s.host &&
        x.port === s.port &&
        (x.username || "") === (s.username || "")
    );
    if (saved) {
      s.savedSessionId = saved.id;
      if (s.reconnectReq) s.reconnectReq.savedSessionId = saved.id;
      renderHomePane();
      callbacks?.showToast(t("term.tunnels_session_saved"));
      return saved;
    }
  } catch (err) {
    callbacks?.showToast(String(err), true);
  }
  return undefined;
}

async function autoStartSessionTunnels(s: TermSession) {
  if (s.kind !== "ssh" || s.closed) return;
  const saved = findSavedSessionForTerm(s);
  const specs: Array<{ localPort: number; remoteHost: string; remotePort: number; label: string }> = [];
  const seenLocal = new Set<number>();
  for (const tpl of saved?.tunnelTemplates ?? []) {
    if (tpl.autoStart && tpl.localPort > 0 && tpl.remotePort > 0 && !seenLocal.has(tpl.localPort)) {
      seenLocal.add(tpl.localPort);
      specs.push({
        localPort: tpl.localPort,
        remoteHost: tpl.remoteHost || "127.0.0.1",
        remotePort: tpl.remotePort,
        label: tpl.label || `${tpl.remoteHost}:${tpl.remotePort}`,
      });
    }
  }
  for (const rt of s.activeTunnelsSpec ?? []) {
    if (rt.localPort > 0 && rt.remotePort > 0 && !seenLocal.has(rt.localPort)) {
      seenLocal.add(rt.localPort);
      specs.push(rt);
    }
  }
  if (specs.length === 0) return;
  let started = 0;
  for (const sp of specs) {
    try {
      await invoke<SshTunnelInfo>("ssh_add_tunnel", {
        sessionId: s.id,
        localPort: sp.localPort,
        remoteHost: sp.remoteHost,
        remotePort: sp.remotePort,
        label: sp.label || null,
      });
      started += 1;
    } catch {
      // Skip ports already in use / failed individually
    }
  }
  if (started > 0) {
    callbacks?.showToast(t("term.tunnels_auto_started", { count: String(started) }));
  }
}

async function openTunnelsModal() {
  const s = activeId && activeId !== HOME_TAB_ID ? sessions.get(activeId) : null;
  if (!s || s.closed) return;
  let tunnels: SshTunnelInfo[] = [];
  try {
    tunnels = await invoke<SshTunnelInfo[]>("ssh_list_tunnels", { sessionId: s.id });
  } catch {
    tunnels = [];
  }
  s.activeTunnelsSpec = tunnels.map((x) => ({
    localPort: x.localPort,
    remoteHost: x.remoteHost,
    remotePort: x.remotePort,
    label: x.label,
  }));
  const vaultUnlocked = callbacks?.getVault()?.status.unlocked !== false;
  const savedSess = findSavedSessionForTerm(s);
  const templates: TunnelTemplate[] = savedSess
    ? savedSess.tunnelTemplates ?? []
    : loadAdhocTunnelHistory(s);

  const findActiveForTpl = (tpl: TunnelTemplate) =>
    tunnels.find(
      (x) =>
        x.localPort === tpl.localPort &&
        x.remoteHost === tpl.remoteHost &&
        x.remotePort === tpl.remotePort
    );

  const upsertTemplate = async (
    targetSess: SavedSession,
    entry: { localPort: number; remoteHost: string; remotePort: number; label: string; autoStart: boolean }
  ): Promise<SavedSession | undefined> => {
    const existingList = targetSess.tunnelTemplates ?? [];
    const prev = existingList.find((x) => x.localPort === entry.localPort);
    const nextTemplates: TunnelTemplate[] = [
      ...existingList.filter((x) => x.localPort !== entry.localPort),
      {
        id: prev?.id || `tpl-${Date.now()}-${entry.localPort}`,
        localPort: entry.localPort,
        remoteHost: entry.remoteHost,
        remotePort: entry.remotePort,
        label: entry.label || `${entry.remoteHost}:${entry.remotePort}`,
        autoStart: entry.autoStart,
      },
    ];
    const snap = await invoke<VaultSnapshot>("vault_save_session", {
      session: { ...targetSess, tunnelTemplates: nextTemplates },
    });
    callbacks?.setVault(snap);
    return snap.sessions.find((x) => x.id === targetSess.id);
  };

  const unsavedBannerHtml = !savedSess
    ? `<div class="lock-hint-row" style="padding:6px 8px;border-radius:6px;background:color-mix(in srgb,var(--warn) 10%,transparent);border:1px solid color-mix(in srgb,var(--warn) 30%,transparent)">
        <span style="font-size:11.5px;color:var(--text-muted)">${esc(t("term.tunnels_unsaved_hint"))}</span>
        ${
          vaultUnlocked
            ? `<button type="button" class="btn btn-sm" id="tun-save-session">${esc(t("term.tunnels_save_session_btn"))}</button>`
            : `<button type="button" class="btn btn-sm" id="tun-open-vault">${esc(t("vault.btn_open_settings"))}</button>`
        }
      </div>`
    : "";

  const tplRowsHtml =
    templates.length === 0
      ? `<div class="sftp-empty" style="padding:8px">${esc(t("term.tunnels_history_empty"))}</div>`
      : templates
          .map((tpl) => {
            const running = findActiveForTpl(tpl);
            return `
          <div class="tunnel-row">
            <div>
              <strong>${esc(tpl.label || `${tpl.remoteHost}:${tpl.remotePort}`)}</strong>
              <div class="mono" style="font-size:11.5px;color:var(--text-muted)">127.0.0.1:${tpl.localPort} → ${esc(tpl.remoteHost)}:${tpl.remotePort}</div>
            </div>
            <div class="toolbar" style="gap:6px;flex-wrap:nowrap">
              ${
                running
                  ? `<button type="button" class="btn btn-sm" data-tun-rm="${esc(running.tunnelId)}">${esc(t("term.tunnels_stop"))}</button>`
                  : `<button type="button" class="btn btn-sm btn-primary" data-tpl-start="${esc(tpl.id)}">${esc(t("term.tunnels_start_btn"))}</button>`
              }
              <label class="check-row" style="margin:0;font-size:11.5px;white-space:nowrap">
                <input type="checkbox" data-tpl-auto="${esc(tpl.id)}" ${savedSess && tpl.autoStart ? "checked" : ""} ${!savedSess && !vaultUnlocked ? "disabled" : ""} />
                <span>${esc(t("term.tunnels_auto_start"))}</span>
              </label>
              <button type="button" class="btn btn-sm" data-tpl-rm="${esc(tpl.id)}">${esc(t("term.ctx_delete"))}</button>
            </div>
          </div>`;
          })
          .join("");

  const rowsHtml =
    tunnels.length === 0
      ? `<div class="sftp-empty" style="padding:10px">${esc(t("term.tunnels_empty"))}</div>`
      : tunnels
          .map((tun) => {
            const alreadyTpl = Boolean(
              savedSess?.tunnelTemplates?.some(
                (x) =>
                  x.localPort === tun.localPort &&
                  x.remoteHost === tun.remoteHost &&
                  x.remotePort === tun.remotePort &&
                  x.autoStart
              )
            );
            return `
          <div class="tunnel-row">
            <div>
              <strong>${esc(tun.label)}</strong>
              <div class="mono" style="font-size:11.5px;color:var(--text-muted)">127.0.0.1:${tun.localPort} → ${esc(tun.remoteHost)}:${tun.remotePort}</div>
            </div>
            <div class="toolbar" style="gap:6px;flex-wrap:nowrap">
              ${
                !alreadyTpl && (savedSess || vaultUnlocked)
                  ? `<button type="button" class="btn btn-sm" data-tun-save="${esc(tun.tunnelId)}">${esc(t("term.tunnels_save_as_tpl"))}</button>`
                  : ""
              }
              <button type="button" class="btn btn-sm" data-tun-rm="${esc(tun.tunnelId)}">${esc(t("term.tunnels_stop"))}</button>
            </div>
          </div>`;
          })
          .join("");

  const host = showSubModal(`
    <div class="modal-dialog" style="width:min(560px,calc(100vw - 32px))">
      <div class="modal-head">
        <div>
          <h3 class="modal-title">${esc(t("term.tunnels_title"))}</h3>
          <p class="modal-sub mono">${esc(s.label)}</p>
        </div>
        <button class="icon-btn" data-sub-close>×</button>
      </div>
      <div class="modal-body">
        <div class="vault-list">${rowsHtml}</div>
        <div class="guide-box" style="display:flex;flex-direction:column;gap:6px">
          <strong style="font-size:12.5px">${esc(t("term.tunnels_templates_and_history"))}</strong>
          ${unsavedBannerHtml}
          <div class="vault-list">${tplRowsHtml}</div>
        </div>
        <form id="tunnel-add-form" class="guide-box" style="display:flex;flex-direction:column;gap:8px">
          <strong>${esc(t("term.tunnels_add"))}</strong>
          <div class="form-grid" style="grid-template-columns:1fr 1fr">
            <div class="field">
              <label>${esc(t("term.label_optional"))}</label>
              <input id="tun-label" type="text" placeholder="TensorBoard / WebUI" />
            </div>
            <div class="field">
              <label>${esc(t("term.tunnels_local_port"))}</label>
              <input id="tun-local" type="number" min="1" max="65535" value="6006" required />
            </div>
            <div class="field">
              <label>${esc(t("term.tunnels_remote_host"))}</label>
              <input id="tun-rhost" type="text" value="127.0.0.1" required />
            </div>
            <div class="field">
              <label>${esc(t("term.tunnels_remote_port"))}</label>
              <input id="tun-rport" type="number" min="1" max="65535" value="6006" required />
            </div>
          </div>
          <label class="check-row" style="margin:0;font-size:12px;${!savedSess && !vaultUnlocked ? "opacity:0.65" : ""}">
            <input type="checkbox" id="tun-save-tpl" ${!savedSess && !vaultUnlocked ? "disabled" : ""} />
            <span>${esc(t("term.tunnels_save_template"))}</span>
          </label>
          <div class="toolbar">
            <button type="submit" class="btn btn-sm btn-primary">${esc(t("term.tunnels_start"))}</button>
          </div>
        </form>
      </div>
    </div>
  `);
  if (!host) return;

  host.querySelector("#tun-save-session")?.addEventListener("click", async () => {
    const created = await ensureSavedSessionForTerm(s);
    if (created) void openTunnelsModal();
  });
  host.querySelector("#tun-open-vault")?.addEventListener("click", () => {
    closeSubModal(true);
    callbacks?.openVaultSettings();
  });

  host.querySelectorAll<HTMLElement>("[data-tun-rm]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.tunRm;
      if (!id) return;
      try {
        await invoke("ssh_remove_tunnel", { tunnelId: id });
        callbacks?.showToast(t("term.tunnels_stopped"));
        void openTunnelsModal();
      } catch (err) {
        callbacks?.showToast(String(err), true);
      }
    });
  });

  host.querySelectorAll<HTMLElement>("[data-tun-save]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.tunSave;
      const tun = tunnels.find((x) => x.tunnelId === id);
      if (!tun) return;
      try {
        const targetSess = savedSess ?? (await ensureSavedSessionForTerm(s));
        if (!targetSess) return;
        await upsertTemplate(targetSess, {
          localPort: tun.localPort,
          remoteHost: tun.remoteHost,
          remotePort: tun.remotePort,
          label: tun.label,
          autoStart: true,
        });
        callbacks?.showToast(t("term.tunnels_template_saved"));
        void openTunnelsModal();
      } catch (err) {
        callbacks?.showToast(String(err), true);
      }
    });
  });

  host.querySelectorAll<HTMLElement>("[data-tpl-start]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const tid = btn.dataset.tplStart;
      const tpl = templates.find((x) => x.id === tid);
      if (!tpl) return;
      try {
        const info = await invoke<SshTunnelInfo>("ssh_add_tunnel", {
          sessionId: s.id,
          localPort: tpl.localPort,
          remoteHost: tpl.remoteHost,
          remotePort: tpl.remotePort,
          label: tpl.label || null,
        });
        callbacks?.showToast(
          t("term.tunnels_started", {
            local: info.localPort,
            remote: `${info.remoteHost}:${info.remotePort}`,
          })
        );
        void openTunnelsModal();
      } catch (err) {
        callbacks?.showToast(String(err), true);
      }
    });
  });

  host.querySelectorAll<HTMLInputElement>("[data-tpl-auto]").forEach((cb) => {
    cb.addEventListener("change", async () => {
      const tid = cb.dataset.tplAuto;
      const targetTpl = templates.find((x) => x.id === tid);
      if (!targetTpl) return;
      try {
        const targetSess = savedSess ?? (await ensureSavedSessionForTerm(s));
        if (!targetSess) {
          cb.checked = false;
          return;
        }
        await upsertTemplate(targetSess, {
          localPort: targetTpl.localPort,
          remoteHost: targetTpl.remoteHost,
          remotePort: targetTpl.remotePort,
          label: targetTpl.label,
          autoStart: cb.checked,
        });
        if (!savedSess) void openTunnelsModal();
      } catch (err) {
        callbacks?.showToast(String(err), true);
      }
    });
  });

  host.querySelectorAll<HTMLElement>("[data-tpl-rm]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const tid = btn.dataset.tplRm;
      if (savedSess) {
        const nextTemplates = (savedSess.tunnelTemplates ?? []).filter((x) => x.id !== tid);
        try {
          const snap = await invoke<VaultSnapshot>("vault_save_session", {
            session: { ...savedSess, tunnelTemplates: nextTemplates },
          });
          callbacks?.setVault(snap);
          callbacks?.showToast(t("term.tunnels_template_removed"));
          void openTunnelsModal();
        } catch (err) {
          callbacks?.showToast(String(err), true);
        }
      } else {
        const nextHist = loadAdhocTunnelHistory(s).filter((x) => x.id !== tid);
        saveAdhocTunnelHistory(s, nextHist);
        callbacks?.showToast(t("term.tunnels_template_removed"));
        void openTunnelsModal();
      }
    });
  });

  host.querySelector<HTMLFormElement>("#tunnel-add-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const label = (host.querySelector<HTMLInputElement>("#tun-label")?.value ?? "").trim();
    const localPort = Number(host.querySelector<HTMLInputElement>("#tun-local")?.value ?? "0");
    const remoteHost = (host.querySelector<HTMLInputElement>("#tun-rhost")?.value ?? "127.0.0.1").trim();
    const remotePort = Number(host.querySelector<HTMLInputElement>("#tun-rport")?.value ?? "0");
    const saveTpl = !!host.querySelector<HTMLInputElement>("#tun-save-tpl")?.checked;
    try {
      const info = await invoke<SshTunnelInfo>("ssh_add_tunnel", {
        sessionId: s.id,
        localPort,
        remoteHost,
        remotePort,
        label: label || null,
      });
      const targetSess = savedSess ?? (saveTpl ? await ensureSavedSessionForTerm(s) : undefined);
      if (targetSess) {
        try {
          const prev = (targetSess.tunnelTemplates ?? []).find((x) => x.localPort === localPort);
          await upsertTemplate(targetSess, {
            localPort,
            remoteHost,
            remotePort,
            label: label || `${remoteHost}:${remotePort}`,
            autoStart: saveTpl ? true : Boolean(prev?.autoStart),
          });
          if (saveTpl) callbacks?.showToast(t("term.tunnels_template_saved"));
        } catch (err) {
          callbacks?.showToast(String(err), true);
        }
      } else {
        const hist = loadAdhocTunnelHistory(s).filter((x) => x.localPort !== localPort);
        hist.push({
          id: `hist-${Date.now()}-${localPort}`,
          localPort,
          remoteHost,
          remotePort,
          label: label || `${remoteHost}:${remotePort}`,
          autoStart: false,
        });
        saveAdhocTunnelHistory(s, hist);
      }
      callbacks?.showToast(
        t("term.tunnels_started", { local: info.localPort, remote: `${info.remoteHost}:${info.remotePort}` })
      );
      void openTunnelsModal();
    } catch (err) {
      callbacks?.showToast(String(err), true);
    }
  });
}

function renderConnectModal() {
  const modal = getModalContainer()?.querySelector<HTMLElement>("#term-connect-modal");
  if (!modal) return;
  modal.classList.toggle("hidden", !showConnectModal);
  if (!showConnectModal) {
    modal.innerHTML = "";
    return;
  }

  const proto = pendingPrefill.protocol || "ssh";
  const isDirect = proto === "direct";
  const isRdp = proto === "rdp";
  const defaultPort = isDirect ? 21118 : isRdp ? 3389 : 22;

  const vault = callbacks?.getVault();
  const vaultUnlocked = vault?.status.unlocked !== false;
  const credsList = vault?.credentials ?? [];
  const dkeysList = vault?.deviceKeys ?? [];
  const mode = pendingPrefill.authType;

  const hostChoices = collectKnownHostChoices(proto);
  const hostPickerOpts = [
    `<option value="">${esc(t("term.host_picker_manual"))}</option>`,
    ...hostChoices.map(
      (c) =>
        `<option value="${esc(c.key)}" ${c.host === pendingPrefill.host && c.port === pendingPrefill.port ? "selected" : ""}>${esc(c.label)}</option>`
    ),
  ].join("");

  const credOptionsHtml = [
    `<option value="">${esc(!vaultUnlocked ? t("vault.status_locked") : credsList.length > 0 ? t("vault.none_manual") : t("vault.creds_empty"))}</option>`,
    ...credsList.map(
      (c) =>
        `<option value="${esc(c.id)}" ${pendingPrefill.credentialId === c.id ? "selected" : ""}>${esc(c.nickname)} (${esc(c.username)})</option>`
    ),
  ].join("");

  const hasBoundKey = !!pendingPrefill.deviceKeyId;
  const hasSavedCred = !!pendingPrefill.credentialId;
  const shellVal = pendingPrefill.startupShell || "default";

  const keyOptions = pendingPrefill.detectedKeys
    .map((k) => `<option value="${esc(k)}">`)
    .join("");
  const userDatalistOpts = pendingPrefill.knownUsers
    .map((u) => `<option value="${esc(u)}">`)
    .join("");

  const keySourceOptionsHtml = [
    `<option value="">${esc(t("vault.none_manual"))}</option>`,
    vaultUnlocked && dkeysList.length > 0
      ? `<optgroup label="${esc(t("term.optgroup_bound_keys"))}">${dkeysList
          .map(
            (k) =>
              `<option value="vkey:${esc(k.id)}" ${pendingPrefill.deviceKeyId === k.id ? "selected" : ""}>${esc(k.nickname)} (${esc(k.username)}@${esc(k.host)})</option>`
          )
          .join("")}</optgroup>`
      : "",
    pendingPrefill.configCandidates.length > 0
      ? `<optgroup label="${esc(t("term.optgroup_ssh_config"))}">${pendingPrefill.configCandidates
          .map((c, idx) => {
            const kb = c.identityFile ? c.identityFile.split(/[\\/]/).pop() : "";
            const meta = [c.user || "—", kb].filter(Boolean).join(" · ");
            return `<option value="cand:${idx}">${esc(c.alias)} — ${esc(meta)}</option>`;
          })
          .join("")}</optgroup>`
      : "",
    pendingPrefill.detectedKeys.length > 0
      ? `<optgroup label="${esc(t("term.optgroup_local_keys"))}">${pendingPrefill.detectedKeys
          .map((p) => {
            const base = p.split(/[\\/]/).pop() || p;
            return `<option value="file:${esc(p)}" ${!pendingPrefill.deviceKeyId && pendingPrefill.keyPath === p ? "selected" : ""}>${esc(base)}</option>`;
          })
          .join("")}</optgroup>`
      : "",
  ].join("");

  const quickCredOptionsHtml = [
    `<option value="">${esc(t("vault.none_manual"))}</option>`,
    vaultUnlocked && credsList.length > 0
      ? `<optgroup label="${esc(t("term.optgroup_saved_creds"))}">${credsList
          .map(
            (c) =>
              `<option value="cred:${esc(c.id)}" ${pendingPrefill.credentialId === c.id ? "selected" : ""}>${esc(c.nickname)} (${esc(c.username)})</option>`
          )
          .join("")}</optgroup>`
      : "",
    vaultUnlocked && dkeysList.length > 0
      ? `<optgroup label="${esc(t("term.optgroup_bound_keys"))}">${dkeysList
          .map(
            (k) =>
              `<option value="vkey:${esc(k.id)}" ${pendingPrefill.deviceKeyId === k.id ? "selected" : ""}>${esc(k.nickname)} (${esc(k.username)}@${esc(k.host)})</option>`
          )
          .join("")}</optgroup>`
      : "",
    pendingPrefill.configCandidates.length > 0
      ? `<optgroup label="${esc(t("term.optgroup_ssh_config"))}">${pendingPrefill.configCandidates
          .map((c, idx) => {
            const kb = c.identityFile ? c.identityFile.split(/[\\/]/).pop() : "";
            const meta = [c.user || "—", kb].filter(Boolean).join(" · ");
            return `<option value="cand:${idx}">${esc(c.alias)} — ${esc(meta)}</option>`;
          })
          .join("")}</optgroup>`
      : "",
  ].join("");

  const sshAuthBodyHtml =
    mode === "key"
      ? `
        <div class="field">
          <div class="label-action-row">
            <label for="ssh-key-source">${esc(t("term.key_source"))}</label>
            ${!vaultUnlocked ? `<button type="button" class="btn-link" id="ssh-open-vault-top">${esc(t("vault.btn_open_settings"))}</button>` : ""}
          </div>
          <select id="ssh-key-source">${keySourceOptionsHtml}</select>
        </div>
        <div class="field ${hasBoundKey ? "hidden" : ""}" id="ssh-key-wrap">
          <label for="ssh-key-path">${esc(t("term.key_path"))}</label>
          <div class="eye-input-wrap">
            <input id="ssh-key-path" type="text" list="ssh-key-list" value="${esc(pendingPrefill.keyPath)}" placeholder="~/.ssh/id_ed25519" />
            <button type="button" class="icon-btn icon-btn-bordered" id="ssh-key-clear" title="${esc(t("term.key_clear"))}">×</button>
          </div>
          <datalist id="ssh-key-list">${keyOptions}</datalist>
        </div>
        <div class="field">
          <label for="ssh-user">${esc(t("term.username"))}</label>
          <input id="ssh-user" type="text" list="ssh-user-list" required value="${esc(pendingPrefill.username)}" placeholder="user" />
          <datalist id="ssh-user-list">${userDatalistOpts}</datalist>
        </div>
        <div class="field ${hasBoundKey ? "hidden" : ""}" id="ssh-passphrase-wrap">
          <label for="ssh-passphrase">${esc(t("term.passphrase"))}</label>
          <div class="eye-input-wrap">
            <input id="ssh-passphrase" type="password" autocomplete="off" placeholder="${esc(t("term.passphrase_hint"))}" />
            <button type="button" class="icon-btn icon-btn-bordered" data-eye-target="ssh-passphrase" title="${esc(t("vault.toggle_eye"))}">${SFTP_ICONS.eye}</button>
          </div>
        </div>
      `
      : mode === "password"
      ? `
        <div class="field">
          <div class="label-action-row">
            <label for="ssh-vault-cred">${esc(t("vault.saved_cred"))}</label>
            ${!vaultUnlocked ? `<button type="button" class="btn-link" id="ssh-open-vault-top">${esc(t("vault.btn_open_settings"))}</button>` : ""}
          </div>
          <select id="ssh-vault-cred" ${vaultUnlocked ? "" : "disabled"}>${credOptionsHtml}</select>
        </div>
        <div class="field">
          <label for="ssh-user">${esc(t("term.username"))}</label>
          <input id="ssh-user" type="text" list="ssh-user-list" required value="${esc(pendingPrefill.username)}" placeholder="user" />
          <datalist id="ssh-user-list">${userDatalistOpts}</datalist>
        </div>
        <div class="field ${hasSavedCred ? "hidden" : ""}" id="ssh-password-wrap">
          <label for="ssh-password">${esc(t("term.password"))}</label>
          <div class="eye-input-wrap">
            <input id="ssh-password" type="password" autocomplete="current-password" />
            <button type="button" class="icon-btn icon-btn-bordered" data-eye-target="ssh-password" title="${esc(t("vault.toggle_eye"))}">${SFTP_ICONS.eye}</button>
          </div>
        </div>
      `
      : `
        <div class="field">
          <div class="label-action-row">
            <label for="ssh-quick-cred">${esc(t("term.quick_cred"))}</label>
            ${!vaultUnlocked ? `<button type="button" class="btn-link" id="ssh-open-vault-top">${esc(t("vault.btn_open_settings"))}</button>` : ""}
          </div>
          <select id="ssh-quick-cred">${quickCredOptionsHtml}</select>
        </div>
        <div class="field">
          <label for="ssh-user">${esc(t("term.username"))}</label>
          <input id="ssh-user" type="text" list="ssh-user-list" required value="${esc(pendingPrefill.username)}" placeholder="user" />
          <datalist id="ssh-user-list">${userDatalistOpts}</datalist>
        </div>
        <div class="field ${hasSavedCred || hasBoundKey ? "hidden" : ""}" id="ssh-password-wrap">
          <label for="ssh-password">${esc(t("term.password"))}</label>
          <div class="eye-input-wrap">
            <input id="ssh-password" type="password" autocomplete="current-password" placeholder="${esc(t("term.auth_auto"))}" />
            <button type="button" class="icon-btn icon-btn-bordered" data-eye-target="ssh-password" title="${esc(t("vault.toggle_eye"))}">${SFTP_ICONS.eye}</button>
          </div>
        </div>
      `;

  const fallbackCandidate = (() => {
    const allSsh = (vault?.sessions ?? []).filter(
      (s) => s.protocol === "ssh" && s.id !== pendingPrefill.savedSessionId
    );
    if (pendingPrefill.fallbackSessionId) {
      const explicit = allSsh.find((s) => s.id === pendingPrefill.fallbackSessionId);
      if (explicit) return explicit;
    }
    if (pendingPrefill.hostname) {
      return allSsh.find(
        (s) =>
          s.hostname === pendingPrefill.hostname &&
          (s.host !== pendingPrefill.host || s.port !== pendingPrefill.port || s.proxyJump !== pendingPrefill.proxyJump)
      );
    }
    return undefined;
  })();

  const bodyFieldsHtml = isDirect
    ? `
        <div class="field">
          <label for="ssh-label">${esc(t("term.session_label_optional"))}</label>
          <input id="ssh-label" type="text" value="${esc(pendingPrefill.label)}" placeholder="${esc(pendingPrefill.hostname || pendingPrefill.host || "host")}" />
        </div>
        <div class="muted-note" style="font-size:12px">${esc(t("term.direct_hint"))}</div>
      `
    : isRdp
    ? `
        <div class="form-grid">
          <div class="field">
            <label for="ssh-label">${esc(t("term.session_label_optional"))}</label>
            <input id="ssh-label" type="text" value="${esc(pendingPrefill.label)}" placeholder="${esc(formatAutoLabel(pendingPrefill.username, pendingPrefill.host || "host", pendingPrefill.hostname, pendingPrefill.port, 3389))}" />
          </div>
          <div class="field">
            <label for="rdp-quality">${esc(t("settings.rdp_quality"))}</label>
            <select id="rdp-quality">
              <option value="smooth" ${(pendingPrefill.rdpQuality || "smooth") === "smooth" ? "selected" : ""}>${esc(t("settings.rdp_quality.smooth"))}</option>
              <option value="low_bw" ${pendingPrefill.rdpQuality === "low_bw" ? "selected" : ""}>${esc(t("settings.rdp_quality.low_bw"))}</option>
              <option value="quality" ${pendingPrefill.rdpQuality === "quality" ? "selected" : ""}>${esc(t("settings.rdp_quality.quality"))}</option>
            </select>
          </div>
        </div>
        <div class="field">
          <div class="label-action-row">
            <label for="ssh-vault-cred">${esc(t("vault.saved_cred"))}</label>
            ${!vaultUnlocked ? `<button type="button" class="btn-link" id="ssh-open-vault-top">${esc(t("vault.btn_open_settings"))}</button>` : ""}
          </div>
          <select id="ssh-vault-cred" ${vaultUnlocked ? "" : "disabled"}>${credOptionsHtml}</select>
          <span style="font-size:11.5px;color:var(--text-muted)">${esc(t("term.rdp_cred_shared_hint"))}</span>
        </div>
        <div class="field">
          <label for="ssh-user">${esc(t("term.username"))}</label>
          <input id="ssh-user" type="text" value="${esc(pendingPrefill.username)}" placeholder="${esc(t("term.rdp_user_optional_hint"))}" />
        </div>
        <div class="field ${hasSavedCred ? "hidden" : ""}" id="ssh-password-wrap">
          <label for="ssh-password">${esc(t("term.password"))}</label>
          <div class="eye-input-wrap">
            <input id="ssh-password" type="password" autocomplete="current-password" />
            <button type="button" class="icon-btn icon-btn-bordered" data-eye-target="ssh-password" title="${esc(t("vault.toggle_eye"))}">${SFTP_ICONS.eye}</button>
          </div>
        </div>
      `
    : `
        <div class="form-grid">
          <div class="field">
            <label for="ssh-label">${esc(t("term.session_label_optional"))}</label>
            <input id="ssh-label" type="text" value="${esc(pendingPrefill.label)}" placeholder="${esc(formatAutoLabel(pendingPrefill.username, pendingPrefill.host || "host", pendingPrefill.hostname, pendingPrefill.port, 22))}" />
          </div>
          <div class="field">
            <label for="ssh-shell">${esc(t("term.startup_shell"))}</label>
            <select id="ssh-shell">${buildShellOptionsHtml(pendingPrefill.targetOs, shellVal)}</select>
          </div>
        </div>
        ${renderProxyJumpSectionHtml({
          idPrefix: "ssh-pj",
          value: pendingPrefill.proxyJump,
          identitiesOnly: pendingPrefill.identitiesOnly,
          excludeSessionId: pendingPrefill.savedSessionId,
          excludeHost: pendingPrefill.host,
        })}
        <div class="auth-seg-tabs" role="tablist">
          <button type="button" class="auth-seg-btn ${mode === "auto" ? "active" : ""}" data-auth-tab="auto">${esc(t("term.auth_tab_auto"))}</button>
          <button type="button" class="auth-seg-btn ${mode === "key" ? "active" : ""}" data-auth-tab="key">${esc(t("term.auth_tab_key"))}</button>
          <button type="button" class="auth-seg-btn ${mode === "password" ? "active" : ""}" data-auth-tab="password">${esc(t("term.auth_tab_password"))}</button>
        </div>
        ${sshAuthBodyHtml}
      `;

  modal.innerHTML = `
    <div class="modal-backdrop" id="term-modal-backdrop">
      <div class="modal-dialog" style="width:min(480px,calc(100vw - 32px))">
        <div class="modal-head">
          <div>
            <h3 class="modal-title">${esc(t("term.new_connect_title"))}</h3>
          </div>
          <button class="icon-btn" id="term-modal-close" aria-label="Close">×</button>
        </div>
        <form class="modal-body" id="term-connect-form">
          <div class="auth-seg-tabs" role="tablist">
            <button type="button" class="auth-seg-btn ${isDirect ? "active" : ""}" data-proto-tab="direct">${esc(t("term.proto_tab_direct"))}</button>
            <button type="button" class="auth-seg-btn ${isRdp ? "active" : ""}" data-proto-tab="rdp">${esc(t("term.proto_tab_rdp"))}</button>
            <button type="button" class="auth-seg-btn ${!isDirect && !isRdp ? "active" : ""}" data-proto-tab="ssh">${esc(t("term.proto_tab_ssh"))}</button>
          </div>
          <div class="field">
            <label for="connect-host-picker">${esc(t("term.host_picker_label"))}</label>
            <select id="connect-host-picker">${hostPickerOpts}</select>
          </div>
          <div class="form-grid" style="grid-template-columns:1fr 100px">
            <div class="field">
              <label for="ssh-host">${esc(t("term.host"))}</label>
              <input id="ssh-host" type="text" required value="${esc(pendingPrefill.host)}" placeholder="100.64.0.10" />
            </div>
            <div class="field">
              <label for="ssh-port">${esc(t("term.port"))}</label>
              <input id="ssh-port" type="number" min="1" max="65535" required value="${pendingPrefill.port}" />
            </div>
          </div>
          ${bodyFieldsHtml}
          <label class="check-row" style="font-size:12.5px">
            <input type="checkbox" id="ssh-save-session" checked />
            <span>${esc(t("term.save_to_home"))}</span>
          </label>
          ${
            isDirect
              ? ""
              : `<div class="lock-hint-row">
                  <label class="check-row" style="font-size:12.5px;${!vaultUnlocked ? "opacity:0.7" : ""}">
                    <input type="checkbox" id="ssh-save-secret" ${!vaultUnlocked ? "disabled" : "checked"} />
                    <span>${esc(!vaultUnlocked ? t("term.save_secret_locked_hint") : t("term.save_secret_to_vault"))}</span>
                  </label>
                  ${!vaultUnlocked ? `<button type="button" class="btn btn-sm" id="ssh-open-vault">${esc(t("vault.btn_open_settings"))}</button>` : ""}
                </div>`
          }
          ${
            connectError
              ? `<div class="badge badge-err" style="white-space:normal;padding:7px 10px;display:flex;flex-direction:column;gap:6px;align-items:flex-start">
                  <span>${esc(connectError)}</span>
                  ${
                    fallbackCandidate
                      ? `<button type="button" class="btn btn-sm" id="ssh-try-fallback">${esc(
                          t("term.btn_try_fallback", {
                            label:
                              fallbackCandidate.label ||
                              `${fallbackCandidate.username ? `${fallbackCandidate.username}@` : ""}${fallbackCandidate.host}:${fallbackCandidate.port}`,
                          })
                        )}</button>`
                      : ""
                  }
                </div>`
              : ""
          }
          <div class="modal-footer" style="padding:10px 0 0;background:transparent;border-top:none">
            <button type="button" class="btn" id="term-modal-cancel">${esc(t("term.btn_cancel"))}</button>
            <button type="submit" class="btn btn-primary" ${connecting ? "disabled" : ""}>${esc(isDirect ? t("term.direct_btn_launch") : isRdp ? t("term.rdp_btn_launch") : connecting ? t("term.connecting") : t("term.btn_connect"))}</button>
          </div>
        </form>
      </div>
    </div>
  `;

  const closeModal = () => {
    showConnectModal = false;
    connectError = "";
    renderConnectModal();
  };
  modal.querySelector("#term-modal-close")?.addEventListener("click", closeModal);
  modal.querySelector("#term-modal-cancel")?.addEventListener("click", closeModal);
  bindBackdropClose(modal.querySelector<HTMLElement>("#term-modal-backdrop"), closeModal);

  const hostPickerSel = modal.querySelector<HTMLSelectElement>("#connect-host-picker");
  const hostInp = modal.querySelector<HTMLInputElement>("#ssh-host");
  const portInp = modal.querySelector<HTMLInputElement>("#ssh-port");
  const labelInp = modal.querySelector<HTMLInputElement>("#ssh-label");
  const shellSel = modal.querySelector<HTMLSelectElement>("#ssh-shell");
  const userInp = modal.querySelector<HTMLInputElement>("#ssh-user");
  const keyPathInp = modal.querySelector<HTMLInputElement>("#ssh-key-path");
  const credSel = modal.querySelector<HTMLSelectElement>("#ssh-vault-cred");
  const keySourceSel = modal.querySelector<HTMLSelectElement>("#ssh-key-source");
  const quickCredSel = modal.querySelector<HTMLSelectElement>("#ssh-quick-cred");
  const pjInp = modal.querySelector<HTMLInputElement>("#ssh-pj-input");
  const idOnlyCb = modal.querySelector<HTMLInputElement>("#ssh-pj-id-only");

  wireProxyJumpSection(modal, {
    idPrefix: "ssh-pj",
    excludeSessionId: pendingPrefill.savedSessionId,
    excludeHost: pendingPrefill.host,
    onChange: (val, idOnly) => {
      pendingPrefill.proxyJump = val;
      pendingPrefill.identitiesOnly = idOnly;
    },
  });

  modal.querySelector("#ssh-try-fallback")?.addEventListener("click", () => {
    if (!fallbackCandidate) return;
    closeModal();
    callbacks?.showToast(t("term.fallback_switching"));
    void launchSavedSshSession(fallbackCandidate);
  });

  const captureDraft = () => {
    if (hostInp) pendingPrefill.host = hostInp.value.trim();
    if (portInp) pendingPrefill.port = Number(portInp.value || String(defaultPort));
    if (labelInp) pendingPrefill.label = labelInp.value;
    if (shellSel) pendingPrefill.startupShell = shellSel.value || "default";
    if (userInp) pendingPrefill.username = userInp.value.trim();
    if (keyPathInp) pendingPrefill.keyPath = keyPathInp.value.trim();
    if (pjInp) pendingPrefill.proxyJump = pjInp.value.trim();
    if (idOnlyCb) pendingPrefill.identitiesOnly = idOnlyCb.checked;
  };

  modal.querySelectorAll<HTMLElement>("[data-proto-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      captureDraft();
      const next = btn.dataset.protoTab as "direct" | "rdp" | "ssh";
      if (next === pendingPrefill.protocol) return;
      const isDefaultPort =
        !pendingPrefill.port ||
        pendingPrefill.port === 22 ||
        pendingPrefill.port === 3389 ||
        pendingPrefill.port === 21118;
      pendingPrefill.protocol = next;
      if (next === "direct") {
        if (isDefaultPort) pendingPrefill.port = 21118;
        pendingPrefill.deviceKeyId = "";
        pendingPrefill.keyPath = "";
      } else if (next === "rdp") {
        if (isDefaultPort) pendingPrefill.port = 3389;
        pendingPrefill.deviceKeyId = "";
        pendingPrefill.keyPath = "";
      } else {
        if (isDefaultPort) pendingPrefill.port = 22;
      }
      connectError = "";
      renderConnectModal();
    });
  });

  hostPickerSel?.addEventListener("change", () => {
    captureDraft();
    const picked = hostChoices.find((c) => c.key === hostPickerSel.value);
    if (!picked) return;
    if (pendingPrefill.protocol === "ssh") {
      void openTerminalConnectModal({
        protocol: "ssh",
        hostname: picked.hostname,
        ip: picked.host,
        port: picked.port,
        isCustomHost: picked.isCustomHost,
        linkedHost: picked.linkedHost,
        explicitStandalone: picked.isCustomHost && !picked.linkedHost,
      });
    } else {
      pendingPrefill.host = picked.host;
      pendingPrefill.port = picked.port;
      pendingPrefill.hostname = picked.hostname;
      pendingPrefill.linkedHost = picked.linkedHost;
      pendingPrefill.explicitStandalone = picked.isCustomHost && !picked.linkedHost;
      pendingPrefill.targetOs = picked.targetOs;
      pendingPrefill.isCustomHost = picked.isCustomHost;
      renderConnectModal();
    }
  });

  modal.querySelectorAll<HTMLElement>("[data-auth-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      captureDraft();
      const next = btn.dataset.authTab as "auto" | "key" | "password";
      pendingPrefill.authType = next;
      if (next === "key") pendingPrefill.credentialId = "";
      if (next === "password") {
        pendingPrefill.deviceKeyId = "";
        pendingPrefill.keyPath = "";
      }
      renderConnectModal();
    });
  });

  modal.querySelectorAll<HTMLElement>("[data-eye-target]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const inp = modal.querySelector<HTMLInputElement>(`#${btn.dataset.eyeTarget}`);
      if (!inp) return;
      const show = inp.type === "password";
      inp.type = show ? "text" : "password";
      btn.innerHTML = show ? SFTP_ICONS.eyeOff : SFTP_ICONS.eye;
    });
  });

  const jumpVault = () => {
    closeModal();
    callbacks?.openVaultSettings();
  };
  modal.querySelector("#ssh-open-vault")?.addEventListener("click", jumpVault);
  modal.querySelector("#ssh-open-vault-top")?.addEventListener("click", jumpVault);

  const refreshLabelPlaceholder = () => {
    if (!labelInp) return;
    labelInp.placeholder = formatAutoLabel(
      userInp?.value ?? "",
      hostInp?.value || "host",
      pendingPrefill.hostname,
      Number(portInp?.value || String(defaultPort)),
      defaultPort
    );
  };
  userInp?.addEventListener("input", refreshLabelPlaceholder);
  hostInp?.addEventListener("input", refreshLabelPlaceholder);
  portInp?.addEventListener("input", refreshLabelPlaceholder);

  modal.querySelector("#ssh-key-clear")?.addEventListener("click", () => {
    pendingPrefill.keyPath = "";
    pendingPrefill.deviceKeyId = "";
    if (keyPathInp) keyPathInp.value = "";
    if (keySourceSel) keySourceSel.value = "";
  });

  userInp?.addEventListener("change", () => {
    if (isRdp) return;
    const newUser = userInp.value.trim().toLowerCase();
    const curKey = (keyPathInp?.value || pendingPrefill.keyPath).trim().toLowerCase();
    if (curKey && keyPathInp) {
      const wrongOwner = pendingPrefill.configCandidates.some(
        (c) =>
          c.identityFile &&
          c.identityFile.trim().toLowerCase() === curKey &&
          c.user &&
          c.user.trim().toLowerCase() !== newUser
      );
      if (wrongOwner) {
        const matched = matchConfigKeyForUser(pendingPrefill.configCandidates, userInp.value);
        keyPathInp.value = matched;
        pendingPrefill.keyPath = matched;
      }
    }
    refreshLabelPlaceholder();
  });

  keySourceSel?.addEventListener("change", () => {
    captureDraft();
    const val = keySourceSel.value;
    pendingPrefill.credentialId = "";
    if (val.startsWith("vkey:")) {
      const id = val.slice(5);
      const k = dkeysList.find((x) => x.id === id);
      pendingPrefill.deviceKeyId = id;
      pendingPrefill.keyPath = "";
      if (k) pendingPrefill.username = k.username;
    } else if (val.startsWith("cand:")) {
      const c = pendingPrefill.configCandidates[Number(val.slice(5))];
      pendingPrefill.deviceKeyId = "";
      if (c) {
        if (c.user) pendingPrefill.username = c.user;
        if (c.port) pendingPrefill.port = c.port;
        pendingPrefill.keyPath = c.identityFile ?? "";
        if (c.proxyJump) pendingPrefill.proxyJump = c.proxyJump;
        if (c.identitiesOnly) pendingPrefill.identitiesOnly = true;
      }
    } else if (val.startsWith("file:")) {
      pendingPrefill.deviceKeyId = "";
      pendingPrefill.keyPath = val.slice(5);
      const matches = pendingPrefill.configCandidates.filter(
        (c) => c.identityFile && c.identityFile.toLowerCase() === pendingPrefill.keyPath.toLowerCase() && c.user
      );
      const uniqueUsers = Array.from(new Set(matches.map((c) => c.user!.trim())));
      if (uniqueUsers.length === 1) pendingPrefill.username = uniqueUsers[0];
    } else {
      pendingPrefill.deviceKeyId = "";
    }
    renderConnectModal();
  });

  credSel?.addEventListener("change", () => {
    captureDraft();
    const id = credSel.value;
    pendingPrefill.credentialId = id;
    pendingPrefill.deviceKeyId = "";
    pendingPrefill.keyPath = "";
    const picked = credsList.find((c) => c.id === id);
    if (picked) pendingPrefill.username = picked.username;
    renderConnectModal();
  });

  quickCredSel?.addEventListener("change", () => {
    captureDraft();
    const val = quickCredSel.value;
    if (val.startsWith("cred:")) {
      const id = val.slice(5);
      const c = credsList.find((x) => x.id === id);
      pendingPrefill.credentialId = id;
      pendingPrefill.deviceKeyId = "";
      pendingPrefill.keyPath = "";
      if (c) pendingPrefill.username = c.username;
    } else if (val.startsWith("vkey:")) {
      const id = val.slice(5);
      const k = dkeysList.find((x) => x.id === id);
      pendingPrefill.deviceKeyId = id;
      pendingPrefill.credentialId = "";
      pendingPrefill.keyPath = "";
      if (k) pendingPrefill.username = k.username;
    } else if (val.startsWith("cand:")) {
      const c = pendingPrefill.configCandidates[Number(val.slice(5))];
      pendingPrefill.credentialId = "";
      pendingPrefill.deviceKeyId = "";
      if (c) {
        if (c.user) pendingPrefill.username = c.user;
        if (c.port) pendingPrefill.port = c.port;
        pendingPrefill.keyPath = c.identityFile ?? "";
        if (c.proxyJump) pendingPrefill.proxyJump = c.proxyJump;
        if (c.identitiesOnly) pendingPrefill.identitiesOnly = true;
      }
    } else {
      pendingPrefill.credentialId = "";
      pendingPrefill.deviceKeyId = "";
    }
    renderConnectModal();
  });

  keyPathInp?.addEventListener("change", () => {
    const kp = keyPathInp.value.trim().toLowerCase();
    pendingPrefill.keyPath = keyPathInp.value.trim();
    if (!kp || !userInp) return;
    const matches = pendingPrefill.configCandidates.filter(
      (c) => c.identityFile && c.identityFile.trim().toLowerCase() === kp && c.user
    );
    const uniqueUsers = Array.from(new Set(matches.map((c) => c.user!.trim())));
    if (uniqueUsers.length === 1) {
      userInp.value = uniqueUsers[0];
      refreshLabelPlaceholder();
    }
  });

  modal.querySelector<HTMLFormElement>("#term-connect-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (connecting) return;
    const host = (hostInp?.value ?? "").trim();
    const port = Number(portInp?.value ?? String(defaultPort));
    const username = (userInp?.value ?? "").trim();
    const customLabel = (labelInp?.value ?? "").trim();
    const password = modal.querySelector<HTMLInputElement>("#ssh-password")?.value ?? "";
    let credentialId = pendingPrefill.credentialId || null;
    const saveToHome = modal.querySelector<HTMLInputElement>("#ssh-save-session")?.checked ?? false;
    const saveSecret = modal.querySelector<HTMLInputElement>("#ssh-save-secret")?.checked ?? false;
    const ownership = resolveHostOwnership(
      host,
      port,
      pendingPrefill.hostname || host,
      pendingPrefill.linkedHost,
      pendingPrefill.explicitStandalone
    );
    const resolvedLabel = formatAutoLabel(
      username,
      host,
      ownership.hostname,
      port,
      defaultPort,
      customLabel
    );

    if (isDirect) {
      if (saveToHome) {
        try {
          const snap = await invoke<VaultSnapshot>("vault_save_session", {
            session: {
              id: "",
              host,
              hostname: ownership.hostname,
              protocol: "direct",
              port,
              username: "",
              label: customLabel || ownership.hostname,
              authType: "auto",
              credentialId: null,
              deviceKeyId: null,
              isCustomHost: ownership.isCustomHost,
              linkedHost: ownership.linkedHost,
              startupShell: null,
              updatedAt: 0,
            },
          });
          callbacks?.setVault(snap);
          if (ownership.isCustomHost) callbacks?.onProbeEndpoints();
        } catch {
          // Non-fatal if vault is locked
        }
      }
      closeModal();
      renderHomePane();
      callbacks?.onConnectDirectTarget(host, port);
      return;
    }

    if (isRdp) {
      if (saveSecret && !credentialId && username && password) {
        try {
          const beforeIds = new Set((callbacks?.getVault()?.credentials ?? []).map((c) => c.id));
          const snap = await invoke<VaultSnapshot>("vault_save_credential", {
            input: { id: null, nickname: resolvedLabel, username, password },
          });
          callbacks?.setVault(snap);
          const newest =
            snap.credentials.find((c) => !beforeIds.has(c.id)) ??
            snap.credentials.find((c) => c.username === username && c.nickname === resolvedLabel);
          if (newest) credentialId = newest.id;
        } catch (err) {
          callbacks?.showToast(String(err), true);
        }
      }
      if (saveToHome) {
        try {
          const snap = await invoke<VaultSnapshot>("vault_save_session", {
            session: {
              id: "",
              host,
              hostname: ownership.hostname,
              protocol: "rdp",
              port,
              username,
              label: resolvedLabel,
              authType: credentialId ? "password" : "auto",
              credentialId,
              deviceKeyId: null,
              isCustomHost: ownership.isCustomHost,
              linkedHost: ownership.linkedHost,
              updatedAt: 0,
            },
          });
          callbacks?.setVault(snap);
          if (ownership.isCustomHost) callbacks?.onProbeEndpoints();
        } catch {
          // Non-fatal if vault is locked
        }
      }
      closeModal();
      renderHomePane();
      const rdpQuality =
        modal.querySelector<HTMLSelectElement>("#rdp-quality")?.value ||
        pendingPrefill.rdpQuality ||
        "smooth";
      pendingPrefill.rdpQuality = rdpQuality;
      callbacks?.onConnectRdp(
        host,
        port,
        credentialId,
        credentialId ? null : username || null,
        credentialId ? null : password || null,
        rdpQuality
      );
      return;
    }

    const startupShell = shellSel?.value || "default";
    const rawAuthType = pendingPrefill.authType;
    const rawKeyPath = (keyPathInp?.value ?? pendingPrefill.keyPath ?? "").trim();
    const rawKeyPassphrase = modal.querySelector<HTMLInputElement>("#ssh-passphrase")?.value ?? "";
    let deviceKeyId = credentialId ? null : pendingPrefill.deviceKeyId || null;
    const authType: "auto" | "key" | "password" = credentialId ? "password" : rawAuthType;
    const keyPath = credentialId ? "" : rawKeyPath;
    const keyPassphrase = credentialId ? "" : rawKeyPassphrase;

    pendingPrefill.host = host;
    pendingPrefill.port = port;
    pendingPrefill.username = username;
    pendingPrefill.label = customLabel;
    pendingPrefill.startupShell = startupShell;
    pendingPrefill.keyPath = keyPath;
    const proxyJump = (pjInp?.value ?? pendingPrefill.proxyJump ?? "").trim() || null;
    const identitiesOnly = idOnlyCb ? idOnlyCb.checked : pendingPrefill.identitiesOnly;
    pendingPrefill.proxyJump = proxyJump ?? "";
    pendingPrefill.identitiesOnly = identitiesOnly;

    connecting = true;
    connectError = "";
    renderConnectModal();
    try {
      const req: SshConnectRequest = {
        host,
        port,
        username,
        authType,
        password: credentialId ? null : password || null,
        keyPath: deviceKeyId || credentialId ? null : keyPath || null,
        keyPassphrase: deviceKeyId || credentialId ? null : keyPassphrase || null,
        credentialId,
        deviceKeyId,
        identitiesOnly,
        proxyJump,
        savedSessionId: pendingPrefill.savedSessionId || null,
        cols: 100,
        rows: 30,
        label: resolvedLabel,
        startupShell: startupShell === "default" ? null : startupShell,
      };
      const res = await invoke<SshConnectResponse>("ssh_connect", { req });
      callbacks?.saveSshPrefs(ownership.hostname, username, port, host);

      if (saveSecret) {
        try {
          if (!credentialId && password) {
            const beforeIds = new Set((callbacks?.getVault()?.credentials ?? []).map((c) => c.id));
            const snap = await invoke<VaultSnapshot>("vault_save_credential", {
              input: {
                id: null,
                nickname: resolvedLabel,
                username,
                password,
              },
            });
            callbacks?.setVault(snap);
            const newest =
              snap.credentials.find((c) => !beforeIds.has(c.id)) ??
              snap.credentials.find((c) => c.username === username && c.nickname === resolvedLabel);
            if (newest) credentialId = newest.id;
          }
          if (!deviceKeyId && !credentialId && keyPath) {
            const snap = await invoke<VaultSnapshot>("vault_save_device_key", {
              input: {
                id: null,
                nickname: resolvedLabel,
                host,
                username,
                keyPath,
                passphrase: keyPassphrase || null,
              },
            });
            callbacks?.setVault(snap);
            const newest = snap.deviceKeys.find((k) => k.host === host && k.username === username && k.keyPath === keyPath);
            if (newest) deviceKeyId = newest.id;
          }
        } catch (err) {
          callbacks?.showToast(String(err), true);
        }
      }

      if (saveToHome) {
        try {
          const existingSaved = (callbacks?.getVault()?.sessions ?? []).find(
            (x) =>
              (pendingPrefill.savedSessionId && x.id === pendingPrefill.savedSessionId) ||
              (x.protocol === "ssh" && x.host === host && x.port === port && x.username === username)
          );
          const snap = await invoke<VaultSnapshot>("vault_save_session", {
            session: {
              id: existingSaved?.id ?? "",
              host,
              hostname: ownership.hostname,
              protocol: "ssh",
              port,
              username,
              label: resolvedLabel,
              authType,
              credentialId,
              deviceKeyId,
              isCustomHost: ownership.isCustomHost,
              linkedHost: ownership.linkedHost,
              startupShell: startupShell === "default" ? null : startupShell,
              osHint: existingSaved?.osHint ?? null,
              proxyJump,
              identitiesOnly,
              tunnelTemplates: existingSaved?.tunnelTemplates ?? [],
              fallbackSessionId: existingSaved?.fallbackSessionId ?? (pendingPrefill.fallbackSessionId || null),
              updatedAt: 0,
            },
          });
          callbacks?.setVault(snap);
          const resolvedSaved = snap.sessions.find(
            (x) =>
              (existingSaved?.id && x.id === existingSaved.id) ||
              (x.protocol === "ssh" && x.host === host && x.port === port && x.username === username)
          );
          if (resolvedSaved) {
            req.savedSessionId = resolvedSaved.id;
          }
          if (ownership.isCustomHost) callbacks?.onProbeEndpoints();
        } catch {
          // Non-fatal if vault is locked
        }
      }
      showConnectModal = false;
      connectError = "";
      createSessionPane(res, ownership.hostname, req);
      const afterFn = pendingOnConnected;
      pendingOnConnected = null;
      if (afterFn) {
        afterFn(res.sessionId);
      } else {
        callbacks?.onOpenTerminalTab();
      }
    } catch (err) {
      connectError = String(err);
    } finally {
      connecting = false;
      renderConnectModal();
    }
  });
}

async function ensureLocalProfiles(): Promise<LocalShellProfile[]> {
  if (localProfiles.length === 0) {
    try {
      localProfiles = await invoke<LocalShellProfile[]>("list_local_shell_profiles");
    } catch {
      localProfiles = [];
    }
  }
  return localProfiles;
}

async function openLocalShellMenu(x: number, y: number) {
  closeContextMenu();
  const profiles = await ensureLocalProfiles();
  const vault = callbacks?.getVault();
  const allSsh = (vault?.sessions ?? []).filter((s) => s.protocol === "ssh");
  const accountSsh = allSsh.filter((s) => !isChannelEndpointSession(s));
  const savedSsh = (accountSsh.length > 0 ? accountSsh : allSsh)
    .slice()
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .slice(0, 10);

  if (profiles.length === 0 && savedSsh.length === 0) {
    callbacks?.showToast(t("term.local_shell_none"), true);
    return;
  }
  const menu = document.createElement("div");
  menu.id = "sftp-ctx-menu";
  menu.className = "sftp-ctx-menu local-shell-menu";
  const localHtml = profiles
    .map(
      (p) =>
        `<button class="sftp-ctx-item" data-local-profile="${esc(p.id)}">${p.kind === "wsl" ? SFTP_ICONS.osLinux : p.kind === "powershell" || p.kind === "pwsh" ? SFTP_ICONS.osWin : SFTP_ICONS.terminal}<span>${esc(p.label)}</span></button>`
    )
    .join("");
  const sshSectionHtml =
    savedSsh.length > 0
      ? `<div class="sftp-ctx-sep"></div>
         <div class="sftp-ctx-head">${esc(t("term.local_ssh_section"))}</div>
         ${savedSsh
           .map(
             (s) =>
               `<button class="sftp-ctx-item has-submenu" data-local-ssh-pick="${esc(s.id)}"><span class="ctx-item-left">${SFTP_ICONS.terminal}<span>${esc(s.label || `${s.username ? `${s.username}@` : ""}${s.host}`)}</span></span>${SFTP_ICONS.chevronRight}</button>`
           )
           .join("")}`
      : "";
  menu.innerHTML = localHtml + sshSectionHtml;
  document.body.appendChild(menu);
  const rect = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - rect.width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - rect.height - 8))}px`;

  const openShellSubmenu = (anchorBtn: HTMLElement, sess: SavedSession) => {
    document.querySelector("#sftp-ctx-submenu")?.remove();
    const sub = document.createElement("div");
    sub.id = "sftp-ctx-submenu";
    sub.className = "sftp-ctx-menu local-shell-submenu";
    sub.innerHTML = `
      <div class="sftp-ctx-head">${esc(t("term.local_ssh_pick_shell"))}</div>
      ${profiles
        .map(
          (p) =>
            `<button class="sftp-ctx-item" data-sub-profile="${esc(p.id)}">${p.kind === "wsl" ? SFTP_ICONS.osLinux : p.kind === "powershell" || p.kind === "pwsh" ? SFTP_ICONS.osWin : SFTP_ICONS.terminal}<span>${esc(p.label)}</span></button>`
        )
        .join("")}
    `;
    sub.addEventListener("click", (ev) => ev.stopPropagation());
    document.body.appendChild(sub);
    const aRect = anchorBtn.getBoundingClientRect();
    const sRect = sub.getBoundingClientRect();
    const placeLeft = aRect.right + sRect.width + 10 > window.innerWidth;
    const left = placeLeft
      ? Math.max(8, aRect.left - sRect.width - 4)
      : Math.min(window.innerWidth - sRect.width - 8, aRect.right + 4);
    const top = Math.max(8, Math.min(aRect.top, window.innerHeight - sRect.height - 8));
    sub.style.left = `${left}px`;
    sub.style.top = `${top}px`;

    sub.querySelectorAll<HTMLElement>("[data-sub-profile]").forEach((pBtn) => {
      pBtn.addEventListener("click", () => {
        const pid = pBtn.dataset.subProfile;
        const prof = profiles.find((x) => x.id === pid);
        closeContextMenu();
        if (!prof) return;
        const boundKey = sess.deviceKeyId
          ? vault?.deviceKeys.find((k) => k.id === sess.deviceKeyId)
          : undefined;
        const cmd = buildLocalSshCommand(prof, sess, boundKey?.keyPath);
        const target = `${sess.username ? `${sess.username}@` : ""}${sess.host}:${sess.port}`;
        const shortShell =
          prof.kind === "powershell"
            ? "PS"
            : prof.kind === "pwsh"
            ? "PS7"
            : prof.kind === "cmd"
            ? "CMD"
            : prof.label;
        const tabLabel = `${shortShell} · ${sess.label || target}`;
        void startLocalShell(prof.id, cmd, tabLabel);
        callbacks?.showToast(
          t("term.local_ssh_launched", {
            target,
            shell: prof.label,
          })
        );
      });
    });
  };

  menu.querySelectorAll<HTMLElement>("[data-local-profile]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const pid = btn.dataset.localProfile;
      closeContextMenu();
      if (pid) void startLocalShell(pid);
    });
  });
  menu.querySelectorAll<HTMLElement>("[data-local-ssh-pick]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const id = btn.dataset.localSshPick;
      const sess = savedSsh.find((x) => x.id === id);
      if (!sess) return;
      menu.querySelectorAll(".sftp-ctx-item.active").forEach((el) => el.classList.remove("active"));
      btn.classList.add("active");
      openShellSubmenu(btn, sess);
    });
  });
}

async function startLocalShell(profileId?: string, initialCommand?: string, tabLabel?: string) {
  try {
    const res = await invoke<LocalShellStartResponse>("local_shell_start", {
      req: {
        profileId: profileId ?? null,
        tabLabel: tabLabel ?? null,
        cols: 100,
        rows: 30,
      },
    });
    createLocalSessionPane(res);
    callbacks?.onOpenTerminalTab();
    if (initialCommand) {
      const sid = res.sessionId;
      window.setTimeout(() => {
        const s = sessions.get(sid);
        if (s && !s.closed) {
          writeToSession(s, `${initialCommand}\r`);
        }
      }, 350);
    }
  } catch (err) {
    callbacks?.showToast(String(err), true);
  }
}

function attachTermCommonBehavior(session: TermSession) {
  session.term.onData((data) => {
    writeToSession(session, data);
  });

  session.term.onBinary((data) => {
    writeBinaryToSession(session, data);
  });

  // Smart cross-platform copy/paste shortcuts matching native terminal behavior.
  session.term.attachCustomKeyEventHandler((ev) => {
    if (ev.type !== "keydown") return true;
    const key = ev.key.toLowerCase();
    const mod = isMac ? ev.metaKey : ev.ctrlKey;

    if (session.closed && session.kind === "ssh" && !session.reconnecting && session.reconnectReq) {
      if (!ev.ctrlKey && !ev.metaKey && !ev.altKey && key === "r") {
        ev.preventDefault();
        void reconnectSession(session);
        return false;
      }
    }

    if (mod && key === "c") {
      if (ev.shiftKey || isMac) {
        if (session.term.hasSelection()) {
          void navigator.clipboard.writeText(session.term.getSelection());
          session.term.clearSelection();
          callbacks?.showToast(t("msg.copied_text"));
        }
        return false;
      }
      // Smart Ctrl+C on Win/Linux: copy when text selected, send SIGINT otherwise.
      if (session.term.hasSelection()) {
        void navigator.clipboard.writeText(session.term.getSelection());
        session.term.clearSelection();
        callbacks?.showToast(t("msg.copied_text"));
        return false;
      }
      return true;
    }

    const isPasteShortcut = isMac
      ? ev.metaKey && !ev.ctrlKey && !ev.altKey && key === "v"
      : ev.ctrlKey && ev.shiftKey && !ev.altKey && key === "v";
    if (isPasteShortcut) {
      ev.preventDefault();
      if (!session.closed) {
        void navigator.clipboard.readText().then((txt) => {
          if (txt) writeToSession(session, txt);
        });
      }
      return false;
    }

    return true;
  });

  session.paneEl.addEventListener("contextmenu", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    if (!session.closed && session.term.modes.mouseTrackingMode !== "none" && !ev.shiftKey) {
      return;
    }
    openTerminalContextMenu(session, ev.clientX, ev.clientY);
  });

  sessions.set(session.id, session);

  // Flush any buffered output emitted before session registration.
  const buffered = earlyOutputQueue.get(session.id);
  if (buffered && buffered.length > 0) {
    for (const chunkB64 of buffered) {
      const b = base64ToBytes(chunkB64);
      appendSessionOutputHistory(session, b);
      session.term.write(b);
    }
    earlyOutputQueue.delete(session.id);
  }

  notifyCount();
  switchToSession(session.id);
}

function createLocalSessionPane(res: LocalShellStartResponse) {
  const panesEl = mountEl?.querySelector<HTMLElement>("#term-panes");
  if (!panesEl) return;

  const paneEl = document.createElement("div");
  paneEl.className = "term-pane";
  panesEl.appendChild(paneEl);

  const term = new Terminal({
    cursorBlink: true,
    macOptionIsMeta: true,
    fontSize: callbacks?.getTerminalFontSize() || 13,
    fontFamily: "'Cascadia Code', Consolas, 'JetBrains Mono', monospace",
    theme: {
      background: "#0c0e12",
      foreground: "#e4e4e7",
      cursor: "#38bdf8",
      selectionBackground: "rgba(56, 189, 248, 0.3)",
    },
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(paneEl);

  const session: TermSession = {
    id: res.sessionId,
    kind: "local",
    label: res.label,
    hostname: "localhost",
    host: "localhost",
    port: 0,
    username: "",
    closed: false,
    reconnecting: false,
    sftpReady: false,
    homeDir: "",
    cwd: "",
    entries: [],
    selectedPath: null,
    selectedPaths: new Set<string>(),
    lastSelectedPath: null,
    showHidden: false,
    followCwd: false,
    cwdTailBuf: "",
    cwdDebounceTimer: null,
    metrics: null,
    term,
    fit,
    paneEl,
    outputChunks: [],
    outputBytes: 0,
  };
  attachTermCommonBehavior(session);
}

async function removeLocalTabAfterTransfer(s: TermSession, trackInDetached: boolean) {
  if (s.cwdDebounceTimer !== null) {
    window.clearTimeout(s.cwdDebounceTimer);
    s.cwdDebounceTimer = null;
  }
  if (trackInDetached && s.kind === "ssh" && !s.closed && s.sftpReady) {
    detachedSessions.set(s.id, {
      id: s.id,
      label: s.label,
      hostname: s.hostname,
      host: s.host,
      port: s.port,
      username: s.username,
      homeDir: s.homeDir,
      cwd: s.cwd,
    });
  }
  sessions.delete(s.id);
  s.paneEl.remove();
  s.term.dispose();
  if (activeId === s.id) {
    activeId = Array.from(sessions.keys()).pop() ?? HOME_TAB_ID;
  }
  notifyCount();
  callbacks?.onSshSessionsChanged?.();
  if (!(detachedWindowLabel && sessions.size === 0)) {
    switchToSession(activeId ?? HOME_TAB_ID);
  }
}

async function detachSessionToWindow(id: string) {
  const s = sessions.get(id);
  if (!s || detachingIds.has(id)) return;
  if (detachedWindowLabel && sessions.size <= 1) return;
  detachingIds.add(id);
  const handoff = buildHandoffFromSession(s);
  try {
    await invoke<string>("open_detached_terminal_window", {
      handoff,
      screenX: null,
      screenY: null,
    });
    if (detachedWindowLabel) {
      await invoke("close_detached_terminal_window", {
        windowLabel: detachedWindowLabel,
        sessionId: id,
        closeWindow: false,
      });
    }
    await removeLocalTabAfterTransfer(s, !detachedWindowLabel);
  } catch (err) {
    callbacks?.showToast(String(err), true);
  } finally {
    detachingIds.delete(id);
  }
}

async function mergeSessionToWindow(id: string, targetWindow: string) {
  const s = sessions.get(id);
  if (!s || detachingIds.has(id)) return;
  detachingIds.add(id);
  const handoff = buildHandoffFromSession(s);
  const sourceWindow = detachedWindowLabel ?? "main";
  const sourceRemainingTabs = Math.max(0, sessions.size - 1);
  try {
    await invoke("merge_terminal_tab_to_window", {
      sourceWindow,
      targetWindow,
      handoff,
      sourceRemainingTabs,
    });
    await removeLocalTabAfterTransfer(s, !detachedWindowLabel && targetWindow.startsWith("term-"));
  } catch (err) {
    callbacks?.showToast(String(err), true);
  } finally {
    detachingIds.delete(id);
  }
}

async function mergeSessionBackToMain(id: string) {
  await mergeSessionToWindow(id, "main");
}

async function transferTabByDrop(id: string, screenX: number, screenY: number) {
  const s = sessions.get(id);
  if (!s || detachingIds.has(id)) return;
  detachingIds.add(id);
  const handoff = buildHandoffFromSession(s);
  const sourceWindow = detachedWindowLabel ?? "main";
  const sourceRemainingTabs = Math.max(0, sessions.size - 1);
  try {
    const outcome = await invoke<string>("transfer_terminal_tab_by_drop", {
      sourceWindow,
      handoff,
      screenX,
      screenY,
      sourceRemainingTabs,
    });
    if (outcome.startsWith("merged:") || outcome.startsWith("detached:")) {
      const movedAwayFromMain = !detachedWindowLabel && outcome !== "merged:main";
      await removeLocalTabAfterTransfer(s, movedAwayFromMain);
    }
  } catch (err) {
    callbacks?.showToast(String(err), true);
  } finally {
    detachingIds.delete(id);
  }
}

export function adoptDetachedSession(handoff: DetachedTermHandoff) {
  const panesEl = mountEl?.querySelector<HTMLElement>("#term-panes");
  if (!panesEl) return;
  if (sessions.has(handoff.sessionId)) {
    switchToSession(handoff.sessionId);
    return;
  }
  const paneEl = document.createElement("div");
  paneEl.className = "term-pane";
  panesEl.appendChild(paneEl);

  const isLocal = handoff.kind === "local";
  const term = new Terminal({
    cursorBlink: true,
    macOptionIsMeta: true,
    fontSize: callbacks?.getTerminalFontSize() || 13,
    fontFamily: "'Cascadia Code', Consolas, 'JetBrains Mono', monospace",
    theme: {
      background: "#0c0e12",
      foreground: "#e4e4e7",
      cursor: isLocal ? "#38bdf8" : "#10b981",
      selectionBackground: isLocal ? "rgba(56, 189, 248, 0.3)" : "rgba(16, 185, 129, 0.3)",
    },
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(paneEl);

  const session: TermSession = {
    id: handoff.sessionId,
    kind: isLocal ? "local" : "ssh",
    label: handoff.label,
    hostname: handoff.hostname,
    host: handoff.host,
    port: handoff.port,
    username: handoff.username,
    closed: handoff.closed,
    reconnecting: false,
    reconnectReq: handoff.reconnectReq ? { ...handoff.reconnectReq } : undefined,
    sftpReady: handoff.sftpReady,
    homeDir: handoff.homeDir || "/",
    cwd: handoff.cwd || "/",
    entries: [],
    selectedPath: null,
    selectedPaths: new Set<string>(),
    lastSelectedPath: null,
    showHidden: handoff.showHidden,
    followCwd: handoff.followCwd,
    cwdTailBuf: "",
    cwdDebounceTimer: null,
    metrics: null,
    term,
    fit,
    paneEl,
    outputChunks: [],
    outputBytes: 0,
  };
  if (handoff.serializedBufferB64) {
    try {
      const hist = base64ToBytes(handoff.serializedBufferB64);
      appendSessionOutputHistory(session, hist);
      term.write(hist);
    } catch {
      // Ignore corrupt buffer chunk
    }
  }
  attachTermCommonBehavior(session);
  callbacks?.onSshSessionsChanged?.();
  if (!session.closed && session.kind === "ssh" && session.sftpReady) {
    void loadSftpDir(session.id, session.cwd, true);
  }
  window.requestAnimationFrame(() => fitActiveSession());
}

async function reconnectSession(session: TermSession, isAuto = false) {
  if (session.kind !== "ssh" || !session.closed || session.reconnecting || !session.reconnectReq) {
    return;
  }
  if (session.autoReconnectTimer != null) {
    window.clearTimeout(session.autoReconnectTimer);
    session.autoReconnectTimer = null;
  }
  session.reconnecting = true;
  if (!isAuto) {
    session.autoReconnectAttempts = 0;
  }
  renderToolbar();
  renderTabs();
  session.term.writeln(`\r\n\x1b[90m[${t("term.reconnecting")}]\x1b[0m`);

  const oldId = session.id;
  const req: SshConnectRequest = {
    ...session.reconnectReq,
    cols: session.term.cols || 100,
    rows: session.term.rows || 30,
  };

  try {
    const res = await invoke<SshConnectResponse>("ssh_connect", { req });
    if (!sessions.has(oldId)) {
      void invoke("ssh_disconnect", { sessionId: res.sessionId });
      return;
    }
    // Preserve exact tab position when replacing oldId with res.sessionId
    const entries = Array.from(sessions.entries()).map(([k, v]) =>
      k === oldId ? ([res.sessionId, v] as [string, TermSession]) : ([k, v] as [string, TermSession])
    );
    session.id = res.sessionId;
    sessions.clear();
    for (const [k, v] of entries) sessions.set(k, v);
    if (detachedWindowLabel) {
      void invoke("update_detached_window_session", {
        windowLabel: detachedWindowLabel,
        oldSessionId: oldId,
        sessionId: session.id,
        title: session.label,
      });
    }
    if (activeId === oldId) {
      activeId = session.id;
    }
    session.closed = false;
    session.reconnecting = false;
    session.autoReconnectAttempts = 0;
    session.sftpReady = res.sftpReady;
    session.homeDir = res.initialCwd || "/";
    session.cwd = res.initialCwd || "/";
    session.metrics = null;
    session.cwdTailBuf = "";
    session.term.write(TUI_RESET_SEQ);
    session.term.reset();
    const buffered = earlyOutputQueue.get(session.id);
    if (buffered && buffered.length > 0) {
      for (const chunkB64 of buffered) {
        session.term.write(base64ToBytes(chunkB64));
      }
      earlyOutputQueue.delete(session.id);
    }
    notifyCount();
    callbacks?.onSshSessionsChanged?.();
    renderToolbar();
    renderTabs();
    renderSftp();
    renderMonitor();
    if (activeId === session.id) {
      fitActiveSession();
      window.setTimeout(() => fitActiveSession(), 120);
      session.term.focus();
    }
    if (session.sftpReady) {
      void loadSftpDir(session.id, session.cwd, true);
    }
    void autoStartSessionTunnels(session);
    callbacks?.showToast(t("term.reconnected"));
  } catch (err) {
    session.reconnecting = false;
    session.term.writeln(`\r\n\x1b[31m[${t("term.reconnect_failed")}: ${String(err)}]\x1b[0m`);
    session.term.writeln(`\x1b[36m${t("term.closed_reconnect_hint")}\x1b[0m`);
    callbacks?.showToast(String(err), true);
    renderToolbar();
    renderTabs();
  }
}

function createSessionPane(
  res: SshConnectResponse,
  hostname: string,
  req?: SshConnectRequest
) {
  const panesEl = mountEl?.querySelector<HTMLElement>("#term-panes");
  if (!panesEl) return;

  const paneEl = document.createElement("div");
  paneEl.className = "term-pane";
  panesEl.appendChild(paneEl);

  const term = new Terminal({
    cursorBlink: true,
    macOptionIsMeta: true,
    fontSize: callbacks?.getTerminalFontSize() || 13,
    fontFamily: "'Cascadia Code', Consolas, 'JetBrains Mono', monospace",
    theme: {
      background: "#0c0e12",
      foreground: "#e4e4e7",
      cursor: "#10b981",
      selectionBackground: "rgba(16, 185, 129, 0.3)",
    },
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(paneEl);

  const session: TermSession = {
    id: res.sessionId,
    kind: "ssh",
    label: `${res.username}@${hostname || res.host}`,
    hostname,
    host: res.host,
    port: res.port,
    username: res.username,
    closed: false,
    reconnecting: false,
    reconnectReq: req ? { ...req } : undefined,
    sftpReady: res.sftpReady,
    homeDir: res.initialCwd || "/",
    cwd: res.initialCwd || "/",
    entries: [],
    selectedPath: null,
    selectedPaths: new Set<string>(),
    lastSelectedPath: null,
    showHidden: false,
    followCwd: true,
    cwdTailBuf: "",
    cwdDebounceTimer: null,
    savedSessionId: req?.savedSessionId ?? undefined,
    activeTunnelsSpec: [],
    metrics: null,
    term,
    fit,
    paneEl,
    outputChunks: [],
    outputBytes: 0,
  };

  attachTermCommonBehavior(session);
  callbacks?.onSshSessionsChanged?.();

  if (session.sftpReady) {
    void loadSftpDir(session.id, session.cwd);
  }
  void autoStartSessionTunnels(session);
}

function switchToSession(id: string) {
  closeContextMenu();
  activeId = id;
  const isHome = id === HOME_TAB_ID;
  sessions.forEach((s) => {
    s.paneEl.classList.toggle("hidden", isHome || s.id !== id);
  });
  renderToolbar();
  renderTabs();
  renderEmptyState();
  renderSftp();
  renderMonitor();
  if (!isHome) {
    const active = sessions.get(id);
    if (detachedWindowLabel && active) {
      void invoke("update_detached_window_session", {
        windowLabel: detachedWindowLabel,
        oldSessionId: null,
        sessionId: active.id,
        title: active.label,
      });
    }
    fitActiveSession();
    window.requestAnimationFrame(() => fitActiveSession());
    active?.term.focus();
  }
}

async function closeSession(id: string) {
  closeContextMenu();
  earlyOutputQueue.delete(id);
  const s = sessions.get(id);
  if (!s) return;
  if (s.cwdDebounceTimer !== null) {
    window.clearTimeout(s.cwdDebounceTimer);
    s.cwdDebounceTimer = null;
  }
  if (s.autoReconnectTimer != null) {
    window.clearTimeout(s.autoReconnectTimer);
    s.autoReconnectTimer = null;
  }
  s.reconnectReq = undefined;
  sessions.delete(id);
  s.paneEl.remove();
  s.term.dispose();
  if (!s.closed) {
    if (s.kind === "local") {
      void invoke("local_shell_close", { sessionId: id });
    } else {
      void invoke("ssh_disconnect", { sessionId: id });
    }
  }
  if (activeId === id) {
    activeId = Array.from(sessions.keys()).pop() ?? HOME_TAB_ID;
  }
  notifyCount();
  callbacks?.onSshSessionsChanged?.();
  if (detachedWindowLabel) {
    if (sessions.size === 0) {
      void invoke("close_detached_terminal_window", {
        windowLabel: detachedWindowLabel,
        sessionId: id,
        closeWindow: true,
      });
      return;
    }
    void invoke("close_detached_terminal_window", {
      windowLabel: detachedWindowLabel,
      sessionId: id,
      closeWindow: false,
    });
  }
  switchToSession(activeId ?? HOME_TAB_ID);
}

async function loadSftpDir(sessionId: string, path: string, silent = false) {
  const s = sessions.get(sessionId);
  if (!s || !s.sftpReady) return;
  try {
    const res = await invoke<SftpListResult>("sftp_list_dir", { sessionId, path });
    s.cwd = res.cwd;
    s.entries = res.entries;
    const valid = new Set(res.entries.map((e) => e.path));
    for (const p of Array.from(s.selectedPaths)) {
      if (!valid.has(p)) s.selectedPaths.delete(p);
    }
    if (!s.selectedPath || !valid.has(s.selectedPath)) {
      s.selectedPath = Array.from(s.selectedPaths)[0] ?? null;
    }
    if (s.lastSelectedPath && !valid.has(s.lastSelectedPath)) {
      s.lastSelectedPath = null;
    }
    if (activeId === sessionId) renderSftp();
  } catch (err) {
    if (!silent) {
      callbacks?.showToast(String(err), true);
    }
  }
}

async function uploadLocalFile(s: TermSession, file: File) {
  try {
    let targetName = file.name;
    const candidatePath = joinRemotePath(s.cwd, targetName);
    const exists = await invoke<boolean>("sftp_exists", {
      sessionId: s.id,
      path: candidatePath,
    });
    if (exists) {
      const choice = await askUploadConflict(targetName, s.cwd);
      if (choice === "skip") return;
      if (choice === "keep") {
        const { stem, ext } = splitNameExt(file.name);
        for (let i = 1; i < 1000; i++) {
          const alt = `${stem} (${i})${ext}`;
          const altExists = await invoke<boolean>("sftp_exists", {
            sessionId: s.id,
            path: joinRemotePath(s.cwd, alt),
          });
          if (!altExists) {
            targetName = alt;
            break;
          }
        }
      }
    }

    const buf = await file.arrayBuffer();
    const dataB64 = arrayBufferToBase64(buf);
    const saved = await invoke<string>("sftp_upload_file", {
      sessionId: s.id,
      remoteDir: s.cwd,
      filename: targetName,
      dataB64,
    });
    callbacks?.showToast(t("term.sftp_uploaded", { path: saved }));
    await loadSftpDir(s.id, s.cwd);
  } catch (err) {
    callbacks?.showToast(String(err), true);
  }
}

function resolveSessionHistoryKey(s: TermSession): string {
  const saved = callbacks?.getVault()?.sessions ?? [];
  const match = saved.find(
    (x) =>
      x.protocol === "ssh" &&
      x.host === s.host &&
      x.port === s.port &&
      (!s.username || !x.username || x.username === s.username)
  );
  return match ? match.id : `${s.username}@${s.host}:${s.port}`;
}

function askSftpDownloadDirModal(
  s: TermSession,
  initialDir: string,
  defaultDir: string,
  count: number
): Promise<{ dir: string; noPrompt: boolean } | null> {
  return new Promise((resolve) => {
    const host = showSubModal(`
      <div class="modal-dialog" style="width:min(480px,calc(100vw - 32px))">
        <div class="modal-head">
          <div>
            <h3 class="modal-title">${esc(t("term.sftp_dl_modal_title"))}</h3>
            <p class="modal-sub">${esc(t("term.sftp_dl_modal_sub", { count, label: s.label }))}</p>
          </div>
          <button type="button" class="icon-btn" id="sftp-dl-x">×</button>
        </div>
        <div class="modal-body" style="gap:10px">
          <div class="field">
            <label for="sftp-dl-path">${esc(t("term.sftp_dl_path_label"))}</label>
            <div class="input-with-actions">
              <input id="sftp-dl-path" class="mono" type="text" value="${esc(initialDir)}" />
              <button type="button" class="btn btn-sm" id="sftp-dl-browse">${esc(t("term.sftp_dl_browse"))}</button>
              <button type="button" class="btn btn-sm" id="sftp-dl-reset">${esc(t("term.sftp_dl_reset_default"))}</button>
            </div>
          </div>
          <label class="check-row" style="font-size:12.5px">
            <input type="checkbox" id="sftp-dl-sess-noprompt" />
            <span>${esc(t("term.sftp_dl_session_no_prompt"))}</span>
          </label>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn" id="sftp-dl-cancel">${esc(t("term.btn_cancel"))}</button>
          <button type="button" class="btn btn-primary" id="sftp-dl-ok">${esc(t("term.sftp_dl_confirm"))}</button>
        </div>
      </div>
    `);
    if (!host) {
      resolve(null);
      return;
    }
    const finish = (val: { dir: string; noPrompt: boolean } | null) => {
      closeSubModal();
      resolve(val);
    };
    const pathInp = host.querySelector<HTMLInputElement>("#sftp-dl-path");
    const noPromptChk = host.querySelector<HTMLInputElement>("#sftp-dl-sess-noprompt");
    host.querySelector("#sftp-dl-x")?.addEventListener("click", () => finish(null));
    host.querySelector("#sftp-dl-cancel")?.addEventListener("click", () => finish(null));
    host.querySelector("#sftp-dl-reset")?.addEventListener("click", () => {
      if (pathInp) pathInp.value = defaultDir;
    });
    host.querySelector("#sftp-dl-browse")?.addEventListener("click", async () => {
      const picked = await invoke<string | null>("pick_local_folder", {
        initialDir: pathInp?.value.trim() || defaultDir || null,
      });
      if (picked && pathInp) pathInp.value = picked;
    });
    host.querySelector("#sftp-dl-ok")?.addEventListener("click", () => {
      const dir = (pathInp?.value ?? "").trim();
      if (!dir) {
        callbacks?.showToast(t("term.sftp_dl_empty_err"), true);
        return;
      }
      finish({ dir, noPrompt: noPromptChk?.checked ?? false });
    });
  });
}

async function resolveTargetDownloadDir(s: TermSession, count: number): Promise<string | null> {
  const prefs = callbacks?.getSftpDownloadPrefs?.();
  if (!prefs) return "";
  const sessionKey = resolveSessionHistoryKey(s);
  const sessPref = prefs.sessionPrefs[sessionKey];
  const effectiveGlobal = (prefs.globalDir || "").trim() || prefs.defaultDir;
  const effectiveDir = (sessPref?.downloadDir || "").trim() || effectiveGlobal;

  if (sessPref?.noPrompt && effectiveDir) {
    return effectiveDir;
  }
  if (prefs.globalNoPrompt && (prefs.globalDir || "").trim().length > 0) {
    return effectiveDir;
  }
  const picked = await askSftpDownloadDirModal(s, effectiveDir, prefs.defaultDir, count);
  if (!picked) return null;
  if (callbacks?.saveSftpSessionDownloadPref) {
    await callbacks.saveSftpSessionDownloadPref(sessionKey, {
      downloadDir: picked.dir,
      noPrompt: picked.noPrompt,
    });
  }
  return picked.dir;
}

async function downloadRemoteEntries(s: TermSession, entries: SftpEntry[]) {
  if (entries.length === 0) return;
  const targetDir = await resolveTargetDownloadDir(s, entries.length);
  if (targetDir === null) return;
  for (const entry of entries) {
    try {
      const saved = await invoke<string>("sftp_download_entry", {
        sessionId: s.id,
        remotePath: entry.path,
        isDir: entry.isDir,
        targetDir: targetDir || null,
      });
      callbacks?.showToast(t("term.sftp_downloaded", { path: saved }));
    } catch (err) {
      callbacks?.showToast(String(err), true);
    }
  }
}

export function initTerminalWorkbench(container: HTMLElement, cb: WorkbenchCallbacks) {
  if (initialized) return;
  initialized = true;
  mountEl = container;
  callbacks = cb;
  detachedWindowLabel = cb.detachedWindowLabel ?? null;

  mountEl.innerHTML = `
    <div class="term-shell">
      <div class="term-topbar">
        <div class="term-tabs" id="term-tabs"></div>
        <div class="term-top-actions">
          <button class="btn btn-sm hidden" id="term-btn-merge-main"></button>
          <button class="btn btn-primary btn-sm hidden" id="term-btn-reconnect"></button>
          <button class="btn btn-sm" id="term-btn-tunnels" style="display:inline-flex;align-items:center;gap:5px"></button>
          <button class="btn btn-sm" id="term-btn-sftp">${esc(t("term.toggle_sftp"))}</button>
          <button class="btn btn-sm" id="term-btn-local" style="display:inline-flex;align-items:center;gap:5px"></button>
          <button class="btn btn-primary btn-sm" id="term-btn-new">${esc(t("term.new_session"))}</button>
        </div>
      </div>
      <div class="term-body">
        <aside class="sftp-pane hidden" id="term-sftp-pane"></aside>
        <div class="term-stage">
          <div class="term-panes" id="term-panes"></div>
          <div class="term-home-pane" id="term-home-pane"></div>
          <div class="term-empty hidden" id="term-empty"></div>
        </div>
      </div>
      <footer class="term-monitor hidden" id="term-monitor-bar"></footer>
    </div>
  `;

  const modalRoot = getModalContainer();
  if (modalRoot && !modalRoot.querySelector("#term-connect-modal")) {
    modalRoot.innerHTML = `
      <div id="term-connect-modal" class="hidden"></div>
      <div id="term-sub-modal" class="hidden"></div>
    `;
  }

  document.addEventListener("click", (e) => {
    if (!(e.target as HTMLElement)?.closest("#sftp-ctx-menu")) {
      closeContextMenu();
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closeContextMenu();
      closeSubModal();
      return;
    }
    if (
      e.key.toLowerCase() === "r" &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      !e.shiftKey &&
      mountEl &&
      !mountEl.classList.contains("hidden") &&
      !showConnectModal
    ) {
      const subModal = getModalContainer()?.querySelector<HTMLElement>("#term-sub-modal");
      if (subModal && !subModal.classList.contains("hidden")) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "SELECT" ||
          (target.tagName === "TEXTAREA" && !target.classList.contains("xterm-helper-textarea")))
      ) {
        return;
      }
      if (activeId && activeId !== HOME_TAB_ID) {
        const s = sessions.get(activeId);
        if (s && s.kind === "ssh" && s.closed && !s.reconnecting && s.reconnectReq) {
          e.preventDefault();
          void reconnectSession(s);
        }
      }
    }
  });

  mountEl.querySelector("#term-btn-merge-main")?.addEventListener("click", () => {
    if (!activeId || activeId === HOME_TAB_ID) return;
    void mergeSessionBackToMain(activeId);
  });

  mountEl.querySelector("#term-btn-reconnect")?.addEventListener("click", () => {
    if (!activeId || activeId === HOME_TAB_ID) return;
    const s = sessions.get(activeId);
    if (s) void reconnectSession(s);
  });

  mountEl.querySelector("#term-btn-local")?.addEventListener("click", (e) => {
    e.stopPropagation();
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    void openLocalShellMenu(rect.left, rect.bottom + 4);
  });
  mountEl.querySelector("#term-btn-new")?.addEventListener("click", () => {
    void openTerminalConnectModal();
  });
  mountEl.querySelector("#term-btn-tunnels")?.addEventListener("click", () => {
    void openTunnelsModal();
  });
  mountEl.querySelector("#term-btn-sftp")?.addEventListener("click", () => {
    sftpVisible = !sftpVisible;
    renderToolbar();
    renderSftp();
    fitActiveSession();
  });

  const stage = mountEl.querySelector<HTMLElement>(".term-stage");
  if (stage) {
    resizeObserver = new ResizeObserver(() => fitActiveSession());
    resizeObserver.observe(stage);
  }

  void listen<SshOutputEvent>("ssh-output", (ev) => {
    const s = sessions.get(ev.payload.sessionId);
    if (!s) {
      if (detachedSessions.has(ev.payload.sessionId)) return;
      const q = earlyOutputQueue.get(ev.payload.sessionId) ?? [];
      q.push(ev.payload.dataB64);
      if (q.length > 64) q.shift();
      earlyOutputQueue.set(ev.payload.sessionId, q);
      return;
    }
    const bytes = base64ToBytes(ev.payload.dataB64);
    appendSessionOutputHistory(s, bytes);
    s.term.write(bytes);
    if (s.followCwd && s.sftpReady) {
      const text = new TextDecoder().decode(bytes);
      s.cwdTailBuf = (s.cwdTailBuf + text).slice(-1024);
      const nextCwd = extractTerminalCwd(s.cwdTailBuf, s.homeDir);
      if (nextCwd && nextCwd !== s.cwd) {
        if (s.cwdDebounceTimer !== null) {
          window.clearTimeout(s.cwdDebounceTimer);
        }
        const targetDir = nextCwd;
        s.cwdDebounceTimer = window.setTimeout(() => {
          s.cwdDebounceTimer = null;
          if (s.followCwd && s.sftpReady && !s.closed && targetDir !== s.cwd) {
            void loadSftpDir(s.id, targetDir, true);
          }
        }, 250);
      }
    }
  });

  void listen<SshClosedEvent>("ssh-closed", (ev) => {
    earlyOutputQueue.delete(ev.payload.sessionId);
    const s = sessions.get(ev.payload.sessionId);
    if (!s) return;
    s.closed = true;
    s.reconnecting = false;
    if (s.autoReconnectTimer != null) {
      window.clearTimeout(s.autoReconnectTimer);
      s.autoReconnectTimer = null;
    }
    // Always exit alternate screen & disable lingering TUI mouse/focus/paste modes before printing status
    s.term.write(TUI_RESET_SEQ);
    s.term.writeln(`\r\n\x1b[33m[${ev.payload.reason}]\x1b[0m`);
    if (s.kind === "ssh" && s.reconnectReq) {
      s.term.writeln(`\x1b[36m${t("term.closed_reconnect_hint")}\x1b[0m`);
      const isUnexpected =
        !ev.payload.reason.startsWith("Disconnected by user") &&
        !ev.payload.reason.startsWith("Remote shell exited");
      if (sshAutoReconnectEnabled && isUnexpected) {
        const attempt = (s.autoReconnectAttempts ?? 0) + 1;
        if (attempt <= 3) {
          const delayMs = attempt === 1 ? 2000 : attempt === 2 ? 4000 : 8000;
          s.autoReconnectAttempts = attempt;
          s.term.writeln(
            `\x1b[90m[${t("term.auto_reconnecting", {
              sec: String(Math.round(delayMs / 1000)),
              attempt: String(attempt),
              max: "3",
            })}]\x1b[0m`
          );
          const targetSession = s;
          s.autoReconnectTimer = window.setTimeout(() => {
            targetSession.autoReconnectTimer = null;
            if (targetSession.closed && !targetSession.reconnecting && sessions.has(targetSession.id)) {
              void reconnectSession(targetSession, true);
            }
          }, delayMs);
        }
      }
    }
    notifyCount();
    callbacks?.onSshSessionsChanged?.();
    renderToolbar();
    renderTabs();
    if (activeId === s.id) renderMonitor();
  });

  void listen<SshMetricsEvent>("ssh-metrics", (ev) => {
    const s = sessions.get(ev.payload.sessionId);
    if (!s) return;
    s.metrics = ev.payload;
    if (activeId === s.id) renderMonitor();
  });

  void listen<LocalShellOutputEvent>("local-shell-output", (ev) => {
    const s = sessions.get(ev.payload.sessionId);
    if (!s) {
      if (detachedSessions.has(ev.payload.sessionId)) return;
      const q = earlyOutputQueue.get(ev.payload.sessionId) ?? [];
      q.push(ev.payload.dataB64);
      if (q.length > 64) q.shift();
      earlyOutputQueue.set(ev.payload.sessionId, q);
      return;
    }
    const bytes = base64ToBytes(ev.payload.dataB64);
    appendSessionOutputHistory(s, bytes);
    s.term.write(bytes);
  });

  void listen<{ targetWindow: string; key: string }>("terminal-adopt-tab", async (ev) => {
    const selfLabel = detachedWindowLabel ?? "main";
    if (ev.payload.targetWindow !== selfLabel) return;
    const handoff = await invoke<DetachedTermHandoff | null>("take_detached_terminal_handoff", {
      key: ev.payload.key,
    });
    if (!handoff) return;
    if (!detachedWindowLabel) {
      detachedSessions.delete(handoff.sessionId);
    }
    adoptDetachedSession(handoff);
    if (!detachedWindowLabel) {
      callbacks?.onOpenTerminalTab();
    }
  });

  if (!detachedWindowLabel) {
    void listen<string>("detached-session-closed", (ev) => {
      if (detachedSessions.delete(ev.payload)) {
        notifyCount();
        callbacks?.onSshSessionsChanged?.();
      }
    });
    void listen<{ sessionId: string; cwd: string }>("open-transfer-in-main", (ev) => {
      callbacks?.onOpenFileTransferSession?.(ev.payload.sessionId, ev.payload.cwd);
    });
  } else {
    void listen<string>("detached-window-close-requested", async () => {
      const list = Array.from(sessions.values());
      if (list.length === 0) {
        await invoke("close_detached_terminal_window", {
          windowLabel: detachedWindowLabel,
          sessionId: null,
          closeWindow: true,
        });
        return;
      }
      let totalTunnels = 0;
      for (const s of list) {
        if (s.kind === "ssh" && !s.closed) {
          try {
            const tuns = await invoke<SshTunnelInfo[]>("ssh_list_tunnels", { sessionId: s.id });
            totalTunnels += tuns.length;
          } catch {
            // Ignore tunnel lookup failures
          }
        }
      }
      if (totalTunnels > 0 && !window.confirm(t("term.tab_close_tunnel_confirm", { count: totalTunnels }))) {
        return;
      }
      for (const s of list) {
        if (!s.closed) {
          if (s.kind === "local") {
            void invoke("local_shell_close", { sessionId: s.id });
          } else {
            void invoke("ssh_disconnect", { sessionId: s.id });
          }
        }
        s.paneEl.remove();
        s.term.dispose();
        sessions.delete(s.id);
      }
      await invoke("close_detached_terminal_window", {
        windowLabel: detachedWindowLabel,
        sessionId: null,
        closeWindow: true,
      });
    });
  }

  void listen<LocalShellClosedEvent>("local-shell-closed", (ev) => {
    earlyOutputQueue.delete(ev.payload.sessionId);
    const s = sessions.get(ev.payload.sessionId);
    if (!s) return;
    s.closed = true;
    s.term.writeln(`\r\n\x1b[33m[${ev.payload.reason}]\x1b[0m`);
    notifyCount();
    callbacks?.onSshSessionsChanged?.();
    renderTabs();
  });

  void listen<SftpExternalModifiedEvent>("sftp-external-modified", (ev) => {
    const item = ev.payload;
    if (autosaveWatches.has(item.watchId) || autosaveSessions.has(item.sessionId)) {
      void uploadExtWatch(item);
      return;
    }
    if (!extModifiedQueue.some((q) => q.watchId === item.watchId)) {
      extModifiedQueue.push(item);
    }
    processExtModifiedQueue();
  });

  void ensureLocalProfiles();

  renderToolbar();
  renderTabs();
  renderEmptyState();
}

export function setTerminalVisible(visible: boolean) {
  if (!mountEl) return;
  mountEl.classList.toggle("hidden", !visible);
  if (visible) {
    renderToolbar();
    renderTabs();
    renderEmptyState();
    renderSftp();
    renderMonitor();
    if (activeId && activeId !== HOME_TAB_ID) {
      fitActiveSession();
      sessions.get(activeId)?.term.focus();
    }
  } else {
    closeContextMenu();
  }
}

export function refreshTerminalHome() {
  if (activeId === HOME_TAB_ID || !activeId) {
    renderHomePane();
  }
}

export function applyTerminalFontSize(size: number) {
  const clamped = Math.max(10, Math.min(24, size || 13));
  sessions.forEach((s) => {
    s.term.options.fontSize = clamped;
  });
  fitActiveSession();
}

export function activateActiveSshSession(sessionId: string) {
  if (!sessions.has(sessionId)) return;
  switchToSession(sessionId);
  callbacks?.onOpenTerminalTab();
}

export function getActiveSshSessions(): ActiveSshSessionSummary[] {
  const out: ActiveSshSessionSummary[] = [];
  sessions.forEach((s) => {
    if (s.kind === "ssh" && !s.closed && s.sftpReady) {
      out.push({
        id: s.id,
        label: s.label,
        hostname: s.hostname,
        host: s.host,
        port: s.port,
        username: s.username,
        homeDir: s.homeDir,
        cwd: s.cwd,
      });
    }
  });
  detachedSessions.forEach((ds) => {
    if (!out.some((x) => x.id === ds.id)) {
      out.push(ds);
    }
  });
  return out;
}

export async function openTerminalConnectModal(prefill?: {
  protocol?: "direct" | "rdp" | "ssh";
  hostname?: string;
  ip?: string;
  port?: number;
  username?: string;
  label?: string;
  credentialId?: string;
  deviceKeyId?: string;
  isCustomHost?: boolean;
  linkedHost?: string | null;
  explicitStandalone?: boolean;
  proxyJump?: string;
  identitiesOnly?: boolean;
  savedSessionId?: string;
  fallbackSessionId?: string;
  initialError?: string;
  onConnected?: (sessionId: string) => void;
}) {
  pendingOnConnected = prefill?.onConnected ?? null;
  const protocol: "direct" | "rdp" | "ssh" =
    prefill?.protocol === "direct" ? "direct" : prefill?.protocol === "rdp" ? "rdp" : "ssh";
  const host = prefill?.ip ?? "";
  const hostname = prefill?.hostname ?? "";
  const saved = hostname ? callbacks?.getSavedSshPrefs(hostname) : undefined;

  // Always fetch latest vault snapshot so newly added credentials/keys appear immediately.
  try {
    const freshVault = await invoke<VaultSnapshot>("vault_get_snapshot");
    callbacks?.setVault(freshVault);
  } catch {
    // Keep existing snapshot if locked/unavailable
  }

  let hint: SshConfigHint = {
    matchedUser: null,
    matchedPort: null,
    matchedKey: null,
    identityFiles: [],
    candidates: [],
    knownUsers: [],
  };
  let allKeys: string[] = [];
  if (protocol === "ssh") {
    try {
      [hint, allKeys] = await Promise.all([
        invoke<SshConfigHint>("get_ssh_config_hint", { hostIp: host, hostname }),
        invoke<string[]>("list_local_ssh_keys"),
        refreshSshConfigAliases(),
      ]).then((res) => [res[0], res[1]] as [SshConfigHint, string[]]);
    } catch {
      // Ignore hint lookup errors
    }
  }

  const mergedKeys = Array.from(new Set([...hint.identityFiles, ...allKeys]));

  const targetPort =
    prefill?.port ??
    (protocol === "direct" ? 21118 : protocol === "rdp" ? 3389 : saved?.port ?? hint.matchedPort ?? 22);

  // Match any saved device-bound key for this host (avoid cross-host bleed on shared NAT IPs).
  const vault = callbacks?.getVault();
  const isSharedNatIp =
    Boolean(host) &&
    new Set(
      (vault?.sessions ?? [])
        .filter((s) => s.host === host)
        .map((s) => (s.linkedHost ? `peer:${s.linkedHost}` : `custom:${s.hostname || s.host}`))
    ).size > 1;
  const rawMatchedKey =
    protocol === "ssh"
      ? vault?.deviceKeys.find((k) => {
          if (hostname && k.host === hostname) return true;
          if (k.host === host) {
            if (!isSharedNatIp) return true;
            return !prefill?.explicitStandalone || (hostname && k.nickname.includes(hostname));
          }
          return false;
        })
      : undefined;
  const effectiveUser =
    protocol === "rdp" || protocol === "direct"
      ? prefill?.username ?? ""
      : prefill?.username ?? saved?.user ?? hint.matchedUser ?? rawMatchedKey?.username ?? "";
  const matchedDeviceKey =
    rawMatchedKey &&
    (!effectiveUser || rawMatchedKey.username.toLowerCase() === effectiveUser.toLowerCase())
      ? rawMatchedKey
      : undefined;
  const hostSavedUsers = (vault?.sessions ?? [])
    .filter(
      (s) =>
        (s.host === host && s.port === targetPort) ||
        (hostname && (s.hostname === hostname || s.linkedHost === hostname))
    )
    .map((s) => s.username?.trim() || "")
    .filter(Boolean);
  const mergedUsers = Array.from(
    new Set(
      [
        ...(hint.knownUsers ?? []),
        ...hostSavedUsers,
        saved?.user?.trim() || "",
        rawMatchedKey?.username?.trim() || "",
      ].filter(Boolean)
    )
  );
  const candidates = hint.candidates ?? [];
  const matchedKeyForUser =
    protocol !== "ssh" || prefill?.credentialId
      ? ""
      : matchConfigKeyForUser(candidates, effectiveUser);

  const matchedPeer = (callbacks?.getPeers() ?? []).find(
    (p) =>
      p.tailscaleIp === host ||
      (hostname && p.hostname === hostname) ||
      (vault?.sessions ?? []).some(
        (s) => s.host === host && s.port === targetPort && s.linkedHost === p.hostname
      )
  );
  const resolvedLinkedHost =
    prefill?.linkedHost !== undefined
      ? prefill.linkedHost
      : prefill?.explicitStandalone
      ? null
      : matchedPeer?.hostname ?? null;
  const targetOs = matchedPeer?.os ?? "";

  pendingPrefill = {
    protocol,
    hostname,
    host,
    port: targetPort,
    username: effectiveUser,
    label: prefill?.label ?? "",
    startupShell: "default",
    rdpQuality: callbacks?.getRdpQuality() || "smooth",
    targetOs,
    authType: "auto",
    // Only prefill a ~/.ssh/config key whose User matches effectiveUser (or is unpinned).
    keyPath: matchedKeyForUser,
    detectedKeys: mergedKeys,
    credentialId: protocol === "direct" ? "" : prefill?.credentialId ?? "",
    deviceKeyId: protocol !== "ssh" ? "" : prefill?.deviceKeyId ?? matchedDeviceKey?.id ?? "",
    isCustomHost: prefill?.isCustomHost ?? false,
    linkedHost: resolvedLinkedHost,
    explicitStandalone: Boolean(prefill?.explicitStandalone || (prefill?.isCustomHost && !resolvedLinkedHost)),
    proxyJump:
      protocol === "ssh"
        ? prefill?.proxyJump ?? hint.matchedProxyJump ?? ""
        : "",
    identitiesOnly:
      protocol === "ssh"
        ? prefill?.identitiesOnly ?? !!hint.matchedIdentitiesOnly
        : false,
    savedSessionId: prefill?.savedSessionId ?? "",
    fallbackSessionId: prefill?.fallbackSessionId ?? "",
    configCandidates: candidates,
    knownUsers: mergedUsers,
  };
  connectError = prefill?.initialError ?? "";
  showConnectModal = true;
  renderConnectModal();
  setTimeout(() => {
    const target = pendingPrefill.username
      ? getModalContainer()?.querySelector<HTMLInputElement>("#ssh-password")
      : getModalContainer()?.querySelector<HTMLInputElement>("#ssh-user");
    target?.focus();
  }, 30);
}

export function updateTerminalLocale() {
  renderToolbar();
  renderTabs();
  renderEmptyState();
  renderSftp();
  renderMonitor();
  if (showConnectModal) renderConnectModal();
}

export async function connectSavedSshForTransfer(sess: SavedSession): Promise<string | null> {
  for (const s of sessions.values()) {
    if (
      s.kind === "ssh" &&
      !s.closed &&
      s.host === sess.host &&
      s.port === sess.port &&
      (!sess.username || s.username === sess.username)
    ) {
      return s.id;
    }
  }
  const hasSavedAuth = !!(sess.credentialId || sess.deviceKeyId);
  const vault = callbacks?.getVault();
  if (!hasSavedAuth || !sess.username || (vault?.status.masterProtected && !vault.status.canLaunchSaved)) {
    return null;
  }
  try {
    const req: SshConnectRequest = {
      host: sess.host,
      port: sess.port,
      username: sess.username,
      authType: sess.deviceKeyId ? "key" : "password",
      credentialId: sess.credentialId ?? null,
      deviceKeyId: sess.deviceKeyId ?? null,
      cols: 100,
      rows: 30,
      label: sess.hostname || sess.label || sess.host,
      startupShell: sess.startupShell ?? null,
    };
    callbacks?.showToast(t("term.connecting"));
    const res = await invoke<SshConnectResponse>("ssh_connect", { req });
    createSessionPane(res, sess.hostname || sess.label || sess.host, req);
    return res.sessionId;
  } catch (err) {
    callbacks?.showToast(String(err), true);
    return null;
  }
}

export function disposeTerminalObserver() {
  resizeObserver?.disconnect();
  resizeObserver = null;
}
