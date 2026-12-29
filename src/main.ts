import "./styles.css";
import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { getActiveLocaleCode, loadLocale, loadLocalesList, t } from "./i18n";
import {
  activateActiveSshSession,
  adoptDetachedSession,
  applyTerminalFontSize,
  connectSavedSshForTransfer,
  getActiveSshSessions,
  initTerminalWorkbench,
  launchSavedRdpSession,
  launchSavedSshSession,
  openRdpConnectModal,
  openTerminalConnectModal,
  refreshTerminalHome,
  setTerminalSshAutoReconnect,
  setTerminalVisible,
  updateTerminalLocale,
} from "./terminal";
import {
  initFileTransferWorkbench,
  openFileTransferForSession,
  refreshFileTransferSessions,
  setFileTransferVisible,
  updateFileTransferLocale,
} from "./transfer";
import type {
  ActionResult,
  AppConfig,
  ClashBypassSnippets,
  CompanionUpdateCheckResult,
  ConnectionMode,
  DetachedTermHandoff,
  DetectedEditor,
  DetectedProxyClient,
  DiagPeerLinkInput,
  DiagnosticReportResult,
  DownloadProgressEvent,
  EnvOverview,
  LocaleSummary,
  NetcheckReport,
  OpenSshStatus,
  PeerInfo,
  PeerProbeResult,
  PingResult,
  RdpServerStatus,
  RuntimeInfo,
  RustDeskDeployOptions,
  SavedSession,
  ServerConfigAction,
  SftpSessionDownloadPref,
  SshDisplayProbeResult,
  SshDisplayStateEvent,
  SystemHealthResult,
  TailscaleStatus,
  TcpEndpointProbeResult,
  TransferDefaultPref,
  UpdateCheckResult,
  UserAccessStatus,
  VaultLockPolicy,
  VaultSnapshot,
} from "./types";

type TabId = "dashboard" | "terminal" | "transfer" | "wizard" | "diagnostics" | "settings";
type SettingsSection = "general" | "appearance" | "environment" | "vault" | "advanced" | "about";

const DEFAULT_LOCK_POLICY: VaultLockPolicy = {
  mode: "timeout",
  timeoutMinutes: 60,
  lockOnHide: true,
  lockOnBlur: false,
  lockOnClose: false,
  allowLaunchWhileLocked: false,
};

const EMPTY_VAULT: VaultSnapshot = {
  status: {
    masterProtected: false,
    unlocked: true,
    lockState: "unlocked",
    canLaunchSaved: true,
    hasCredentials: false,
    credentialCount: 0,
    deviceKeyCount: 0,
    sessionCount: 0,
    lockPolicy: DEFAULT_LOCK_POLICY,
  },
  credentials: [],
  deviceKeys: [],
  sessions: [],
};

interface UiState {
  tab: TabId;
  runtime: RuntimeInfo | null;
  overview: EnvOverview | null;
  diagnostics: ClashBypassSnippets | null;
  diagLoading: boolean;
  diagIncludeCustomHosts: boolean;
  diagSanitize: boolean;
  diagReportBusy: boolean;
  diagPreviewReport: DiagnosticReportResult | null;
  netcheck: NetcheckReport | null;
  netcheckLoading: boolean;
  detectedEditors: DetectedEditor[];
  selectedProxyId: string | null;
  showGenericRules: boolean;
  diagJsMode: "new" | "merge";
  pingMap: Record<string, PingResult>;
  probeMap: Record<string, PeerProbeResult>;
  endpointProbeMap: Record<string, boolean>;
  endpointLatencyMap: Record<string, TcpEndpointProbeResult>;
  retestingHosts: Record<string, boolean>;
  defaultDownloadDir: string;
  activeSshCount: number;
  activeTransferCount: number;
  updateResult: UpdateCheckResult | null;
  checkingUpdate: boolean;
  companionUpdates: CompanionUpdateCheckResult | null;
  companionUpdatesCheckedAt: number;
  notifiedCompanionSig: string;
  config: AppConfig;
  locales: LocaleSummary[];
  autostart: boolean;
  busy: boolean;
  refreshing: boolean;
  autoSwitchedToWizard: boolean;
  showOnboardingGuide: boolean;
  loginAuthUrl: string | null;
  activeAction: string | null;
  pingingIps: Record<string, boolean>;
  selfHostedIdInput: string;
  wizardPort: number;
  wizardEnableDirect: boolean;
  wizardStrictFw: boolean;
  wizardDisableBroadFw: boolean;
  wizardServerMode: "preserve" | "update" | "clear";
  wizardNetMode: "tailscale" | "selfHosted" | "preserve";
  wizardClearSelfHosted: boolean;
  wizardDelayedAuto: boolean;
  wizardBootWatchdog: boolean;
  dismissedUnattendedWarn: boolean;
  wizardShowRdPathEdit: boolean;
  wizardRdPathDraft: string;
  wizardIdServer: string;
  wizardRelayServer: string;
  wizardApiServer: string;
  wizardKey: string;
  wizardAllowRemoteCfg: boolean;
  wizardVerificationMethod: string;
  wizardPermanentPassword: string;
  wizardPrivacyMode: "off" | "overlay" | "black";
  wizardInitializedFromEnv: boolean;
  hbbsProbeMap: Record<string, TcpEndpointProbeResult>;
  hbbsProbing: boolean;
  settingsSection: SettingsSection;
  vault: VaultSnapshot;
  openssh: OpenSshStatus | null;
  opensshInstalling: boolean;
  opensshTailscaleOnlyFw: boolean;
  rdpServer: RdpServerStatus | null;
  rdpInstalling: boolean;
  rdpTailscaleOnlyFw: boolean;
  localSshKeys: string[];
  userAccess: UserAccessStatus | null;
  userAccessDraft: {
    enabled: boolean;
    allowedUsers: string[];
    restrictShortcuts: boolean;
    extraUsers: string;
  } | null;
  userAccessApplying: boolean;
  headlessConfirmPeer: PeerInfo | null;
  dashboardPicker: { kind: "rdp" | "ssh" | "transfer"; peer: PeerInfo } | null;
  aliasModal: { key: string; original: string } | null;
  vaultModal: null | "cred" | "key" | "enableMaster" | "changeMaster" | "disableMaster" | "exportBackup" | "importBackup";
  vaultBackupPath: string;
  vaultEditId: string | null;
  vaultError: string;
  sidebarCollapsed: boolean;
}

const state: UiState = {
  tab: "dashboard",
  runtime: null,
  overview: null,
  diagnostics: null,
  diagLoading: false,
  diagIncludeCustomHosts: false,
  diagSanitize: true,
  diagReportBusy: false,
  diagPreviewReport: null,
  netcheck: null,
  netcheckLoading: false,
  detectedEditors: [],
  selectedProxyId: null,
  showGenericRules: false,
  diagJsMode: "new",
  pingMap: {},
  probeMap: {},
  endpointProbeMap: {},
  endpointLatencyMap: {},
  retestingHosts: {},
  defaultDownloadDir: "",
  activeSshCount: 0,
  activeTransferCount: 0,
  updateResult: null,
  checkingUpdate: false,
  companionUpdates: null,
  companionUpdatesCheckedAt: 0,
  notifiedCompanionSig: "",
  config: {
    language: "auto",
    defaultPort: 21118,
    peerPorts: {},
    peerRdpPorts: {},
    peerSshPorts: {},
    peerSshUsers: {},
    peerAliases: {},
    peerTransferDefaults: {},
    sftpDownloadDir: "",
    sftpDownloadNoPrompt: false,
    sftpSessionDownloadPrefs: {},
    connectionMode: "tailscaleDirect",
    closeToTray: true,
    theme: "system",
    mirrorPreset: "auto",
    customMirrorPrefix: "",
    autoCheckUpdates: false,
    autoUpdateScheduleEnabled: false,
    autoUpdateIntervalHours: 6,
    includePrerelease: false,
    customRustdeskPath: "",
    autoPingOnOpen: true,
    showStartupTips: true,
    sidebarCollapsed: false,
    headlessPeers: {},
    terminalFontSize: 13,
    autoSshDisplayProbe: true,
    sshKeepaliveEnabled: true,
    sshKeepaliveIntervalSec: 30,
    rdpQuality: "smooth",
  },
  locales: [],
  autostart: false,
  busy: false,
  refreshing: false,
  autoSwitchedToWizard: false,
  showOnboardingGuide: false,
  loginAuthUrl: null,
  activeAction: null,
  pingingIps: {},
  selfHostedIdInput: "",
  wizardPort: 21118,
  wizardEnableDirect: true,
  wizardStrictFw: true,
  wizardDisableBroadFw: true,
  wizardServerMode: "preserve",
  wizardNetMode: "tailscale",
  wizardClearSelfHosted: false,
  wizardDelayedAuto: true,
  wizardBootWatchdog: true,
  dismissedUnattendedWarn: false,
  wizardShowRdPathEdit: false,
  wizardRdPathDraft: "",
  wizardIdServer: "",
  wizardRelayServer: "",
  wizardApiServer: "",
  wizardKey: "",
  wizardAllowRemoteCfg: false,
  wizardVerificationMethod: "",
  wizardPermanentPassword: "",
  wizardPrivacyMode: "off",
  wizardInitializedFromEnv: false,
  hbbsProbeMap: {},
  hbbsProbing: false,
  settingsSection: "general",
  vault: EMPTY_VAULT,
  openssh: null,
  opensshInstalling: false,
  opensshTailscaleOnlyFw: true,
  rdpServer: null,
  rdpInstalling: false,
  rdpTailscaleOnlyFw: true,
  localSshKeys: [],
  userAccess: null,
  userAccessDraft: null,
  userAccessApplying: false,
  headlessConfirmPeer: null,
  dashboardPicker: null,
  aliasModal: null,
  vaultModal: null,
  vaultBackupPath: "",
  vaultEditId: null,
  vaultError: "",
  sidebarCollapsed: false,
};

// Crisp 15px SVG icons
const ICONS = {
  dashboard: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>`,
  terminal: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>`,
  transfer: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="17 2 21 6 17 10"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 22 3 18 7 14"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg>`,
  wizard: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v3m0 12v3M3 12h3m12 0h3M5.6 5.6l2.1 2.1m8.6 8.6l2.1 2.1M5.6 18.4l2.1-2.1m8.6-8.6l2.1-2.1"/><circle cx="12" cy="12" r="3"/></svg>`,
  network: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20V10"/><path d="M18 20V4"/><path d="M6 20v-4"/></svg>`,
  settings: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.86 1 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`,
  collapse: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>`,
  expand: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>`,
  folder: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>`,
  reload: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>`,
  sliders: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/></svg>`,
  palette: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="7.5" r="1"/><circle cx="16.5" cy="11" r="1"/><circle cx="8" cy="11" r="1"/><circle cx="10" cy="15.5" r="1"/></svg>`,
  server: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2" width="20" height="8" rx="2"/><rect x="2" y="14" width="20" height="8" rx="2"/><line x1="6" y1="6" x2="6.01" y2="6"/><line x1="6" y1="18" x2="6.01" y2="18"/></svg>`,
  shield: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>`,
  key: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4"/></svg>`,
  info: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>`,
  eye: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>`,
  eyeOff: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.94 10.94 0 0 1 12 19c-7 0-11-7-11-7a21.77 21.77 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a21.7 21.7 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>`,
  trash: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>`,
  edit: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>`,
};

let autoUpdateIntervalTimer: number | undefined;
let loginPollTimer: number | undefined;
let loginPollExpectsTransition = false;
let bootPollTimer: number | undefined;
let bootPollAttempts = 0;
let lastRefreshAt = 0;
let refreshInFlight: Promise<void> | null = null;
let notifStackHovered = false;
let notifSeq = 0;
const notifTimers = new Map<
  HTMLElement,
  { timerId?: number; startedAt: number; remainingMs: number; paused: boolean }
>();

function getNotifStack(): HTMLElement | null {
  const stack = document.getElementById("notif-stack");
  if (stack && !stack.dataset.bound) {
    stack.dataset.bound = "1";
    stack.addEventListener("mouseenter", () => {
      notifStackHovered = true;
    });
    stack.addEventListener("mouseleave", () => {
      notifStackHovered = false;
    });
  }
  return stack;
}

function dismissNotif(card: HTMLElement | null) {
  if (!card || card.dataset.leaving === "1") return;
  card.dataset.leaving = "1";
  const rec = notifTimers.get(card);
  if (rec?.timerId !== undefined) window.clearTimeout(rec.timerId);
  notifTimers.delete(card);
  card.style.maxHeight = `${card.scrollHeight}px`;
  void card.offsetHeight;
  window.requestAnimationFrame(() => {
    card.classList.add("leaving");
  });
  window.setTimeout(() => card.remove(), 260);
}

function bindNotifTimer(card: HTMLElement, durationMs: number) {
  const prev = notifTimers.get(card);
  if (prev?.timerId !== undefined) window.clearTimeout(prev.timerId);
  const stateRec = { timerId: undefined as number | undefined, startedAt: 0, remainingMs: durationMs, paused: false };
  const start = () => {
    if (card.dataset.leaving === "1" || stateRec.remainingMs <= 0) return;
    stateRec.paused = false;
    stateRec.startedAt = Date.now();
    stateRec.timerId = window.setTimeout(() => dismissNotif(card), stateRec.remainingMs);
  };
  const pause = () => {
    if (stateRec.paused || stateRec.timerId === undefined) return;
    stateRec.paused = true;
    window.clearTimeout(stateRec.timerId);
    stateRec.timerId = undefined;
    stateRec.remainingMs = Math.max(800, stateRec.remainingMs - (Date.now() - stateRec.startedAt));
  };
  notifTimers.set(card, stateRec);
  if (!card.dataset.timerBound) {
    card.dataset.timerBound = "1";
    card.addEventListener("mouseenter", pause);
    card.addEventListener("mouseleave", () => {
      const r = notifTimers.get(card);
      if (r && r.paused && r.remainingMs > 0) {
        r.paused = false;
        r.startedAt = Date.now();
        r.timerId = window.setTimeout(() => dismissNotif(card), r.remainingMs);
      }
    });
  }
  if (!card.matches(":hover")) start();
  else stateRec.paused = true;
}

function pushNotification(opts: {
  id?: string;
  kind: "info" | "err" | "tip" | "update";
  text: string;
  durationMs?: number;
  actionLabel?: string;
  onClick?: () => void;
}) {
  const stack = getNotifStack();
  if (!stack) return;
  const dedupeKey = opts.id || `${opts.kind}:${opts.text}`;
  const existing = Array.from(stack.querySelectorAll<HTMLElement>(".notif-item")).find(
    (el) => el.dataset.dedupe === dedupeKey && el.dataset.leaving !== "1"
  );
  if (existing) {
    const txtEl = existing.querySelector<HTMLElement>(".notif-text");
    if (txtEl) txtEl.textContent = opts.text;
    if (opts.durationMs) bindNotifTimer(existing, opts.durationMs);
    return;
  }

  const activeNonProgress = Array.from(
    stack.querySelectorAll<HTMLElement>(".notif-item:not(.notif-progress)")
  ).filter((el) => el.dataset.leaving !== "1");
  while (activeNonProgress.length >= 15) {
    const oldest = activeNonProgress.shift();
    if (oldest) dismissNotif(oldest);
  }

  const card = document.createElement("div");
  card.className = `notif-item notif-${opts.kind}`;
  card.dataset.dedupe = dedupeKey;
  card.dataset.nid = String(++notifSeq);
  card.innerHTML = `
    <div class="notif-row">
      <div class="notif-text">${escapeHtml(opts.text)}</div>
      <button type="button" class="notif-close" aria-label="Close">×</button>
    </div>
    ${
      opts.actionLabel
        ? `<div class="notif-actions"><button type="button" class="btn btn-sm btn-primary notif-action-btn">${escapeHtml(opts.actionLabel)}</button></div>`
        : ""
    }
  `;
  card.querySelector(".notif-close")?.addEventListener("click", (e) => {
    e.stopPropagation();
    dismissNotif(card);
  });
  const handleAction = () => {
    if (opts.onClick) opts.onClick();
    dismissNotif(card);
  };
  if (opts.onClick) {
    card.querySelector(".notif-action-btn")?.addEventListener("click", (e) => {
      e.stopPropagation();
      handleAction();
    });
    card.addEventListener("click", (e) => {
      if ((e.target as HTMLElement).closest(".notif-close")) return;
      handleAction();
    });
  }

  stack.appendChild(card);
  if (!notifStackHovered) {
    stack.scrollTop = stack.scrollHeight;
  }
  if (opts.durationMs && opts.durationMs > 0) {
    bindNotifTimer(card, opts.durationMs);
  }
}

function installNativeDesktopGuards() {
  document.addEventListener("contextmenu", (e) => {
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === "INPUT" ||
        (target.tagName === "TEXTAREA" && !target.classList.contains("xterm-helper-textarea")))
    ) {
      return;
    }
    e.preventDefault();
  });

  document.addEventListener("dragstart", (e) => {
    e.preventDefault();
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && state.diagPreviewReport) {
      state.diagPreviewReport = null;
      render();
      return;
    }
    if (e.key === "Escape" && state.dashboardPicker) {
      state.dashboardPicker = null;
      render();
      return;
    }
    if (e.key === "Escape" && state.showOnboardingGuide) {
      state.showOnboardingGuide = false;
      render();
      return;
    }
    if ((e.target as HTMLElement | null)?.closest(".xterm")) {
      return;
    }
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && (e.key === "q" || e.key === "Q")) {
      e.preventDefault();
      void invoke("exit_application");
      return;
    }
    if (
      e.key === "F5" ||
      (ctrl && ["r", "R", "p", "P", "s", "S"].includes(e.key)) ||
      (e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight"))
    ) {
      e.preventDefault();
    }
  });
}

function btnContent(spinning: boolean, label: string): string {
  return spinning ? `<span class="spinner"></span><span>${escapeHtml(label)}</span>` : escapeHtml(label);
}

function formatBytesMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function renderDownloadProgress(ev: DownloadProgressEvent) {
  const stack = getNotifStack();
  if (!stack) return;
  const taskKey = `progress:${ev.taskId}`;
  let card = Array.from(stack.querySelectorAll<HTMLElement>(".notif-item.notif-progress")).find(
    (el) => el.dataset.dedupe === taskKey && el.dataset.leaving !== "1"
  );
  if (!card) {
    card = document.createElement("div");
    card.className = "notif-item notif-progress";
    card.dataset.dedupe = taskKey;
    stack.appendChild(card);
    if (!notifStackHovered) stack.scrollTop = stack.scrollHeight;
  }

  const stageText = t(`progress.${ev.stage}`);
  const pct = ev.percent !== null ? Math.max(0, Math.min(100, ev.percent)) : null;
  const pctText = pct !== null ? `${pct.toFixed(0)}%` : "";

  let sizeText = "";
  if (ev.stage === "downloading") {
    const dl = formatBytesMb(ev.downloadedBytes);
    const total = ev.totalBytes ? ` / ${formatBytesMb(ev.totalBytes)}` : "";
    const spd = ev.speedBps > 0 ? ` • ${(ev.speedBps / (1024 * 1024)).toFixed(2)} MB/s` : "";
    sizeText = `${dl}${total}${spd}`;
  } else if (ev.message) {
    sizeText = ev.message;
  }

  const barHtml =
    pct !== null
      ? `<div class="progress-bar-track"><div class="progress-bar-fill" style="width:${pct.toFixed(1)}%"></div></div>`
      : `<div class="progress-bar-track"><div class="progress-bar-indeterminate"></div></div>`;

  card.innerHTML = `
    <div class="progress-head">
      <span class="progress-head-left" title="${escapeHtml(ev.filename)}">
        ${ev.stage !== "done" && ev.stage !== "error" ? `<span class="spinner"></span>` : ""}
        <span style="overflow:hidden;text-overflow:ellipsis">${escapeHtml(ev.filename)}</span>
      </span>
      <span class="progress-head-right">
        <span class="mono">${escapeHtml(pctText || stageText)}</span>
        <button type="button" class="notif-close" aria-label="Close">×</button>
      </span>
    </div>
    ${barHtml}
    <div class="progress-meta">
      <span style="flex-shrink:0">${escapeHtml(stageText)}</span>
      <span class="mono" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(sizeText)}</span>
    </div>
  `;
  const curCard = card;
  curCard.querySelector(".notif-close")?.addEventListener("click", (e) => {
    e.stopPropagation();
    dismissNotif(curCard);
  });

  if (ev.stage === "done" || ev.stage === "error") {
    bindNotifTimer(curCard, ev.stage === "error" ? 6000 : 3500);
  }
}

function showStartupTip() {
  if (!state.config.showStartupTips) return;
  const totalTips = 15;
  let lastIdx = 0;
  try {
    lastIdx = Number(localStorage.getItem("rt_last_tip_idx") || "0");
  } catch {
    lastIdx = 0;
  }
  let idx = Math.floor(Math.random() * totalTips) + 1;
  if (totalTips > 1 && idx === lastIdx) {
    idx = (idx % totalTips) + 1;
  }
  try {
    localStorage.setItem("rt_last_tip_idx", String(idx));
  } catch {
    // Ignore storage errors
  }
  pushNotification({
    kind: "tip",
    text: t(`tip.${idx}`),
    durationMs: 6500,
  });
}

function showCompanionUpdateNotification(cu: CompanionUpdateCheckResult, forceNotify = false) {
  const items: string[] = [];
  if (cu.tailscale.hasUpdate && cu.tailscale.latestVersion) {
    items.push(`Tailscale v${cu.tailscale.latestVersion}`);
  }
  if (cu.rustdesk.hasUpdate && cu.rustdesk.latestVersion) {
    items.push(`RustDesk v${cu.rustdesk.latestVersion}`);
  }
  if (items.length === 0) return;
  const sig = items.join("|");
  if (!forceNotify && sig === state.notifiedCompanionSig) return;
  state.notifiedCompanionSig = sig;
  pushNotification({
    id: "companion-update-found",
    kind: "update",
    text: t("msg.companion_update_toast", { items: items.join("、") }),
    durationMs: 12000,
    actionLabel: t("msg.companion_update_btn"),
    onClick: () => {
      state.tab = "wizard";
      render(true);
    },
  });
}

async function runCompanionUpdateCheck(force = false, silent = true) {
  if (!force && state.companionUpdates && Date.now() - state.companionUpdatesCheckedAt < 10 * 60_000) {
    return;
  }
  try {
    const res = await invoke<CompanionUpdateCheckResult>("check_companion_updates");
    state.companionUpdates = res;
    state.companionUpdatesCheckedAt = Date.now();
    showCompanionUpdateNotification(res, !silent);
    if (state.tab === "wizard" || state.tab === "settings") {
      render();
    }
  } catch {
    // Keep previous state on transient network errors
  }
}

function showUpdateNotification(version: string) {
  pushNotification({
    id: `app-update-found:${version}`,
    kind: "update",
    text: t("msg.update_found_toast", { version }),
    durationMs: 12000,
    actionLabel: t("msg.update_found_btn"),
    onClick: () => {
      state.tab = "settings";
      state.settingsSection = "about";
      render(true);
    },
  });
}

function showToast(text: string, isError = false) {
  pushNotification({
    kind: isError ? "err" : "info",
    text,
    durationMs: isError ? 6500 : 4500,
  });
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function applyTheme(theme: string) {
  document.documentElement.setAttribute("data-theme", theme || "system");
}

function syncDiagnosticsSelection(diag: ClashBypassSnippets) {
  state.diagnostics = diag;
  const clients = diag.detectedClients ?? [];
  if (clients.length === 0) {
    state.selectedProxyId = null;
  } else if (!state.selectedProxyId || !clients.some((c) => c.id === state.selectedProxyId)) {
    state.selectedProxyId = clients[0].id;
  }
}

function syncPrivacyModeFromEnv(env?: EnvOverview | null) {
  if (!env || !env.rustdesk.enablePrivacyMode) {
    state.wizardPrivacyMode = "off";
  } else if (
    env.os === "macos" ||
    env.rustdesk.privacyModeImpl === "privacy_mode_impl_virtual_display"
  ) {
    state.wizardPrivacyMode = "black";
  } else {
    state.wizardPrivacyMode = "overlay";
  }
}

function syncWizardDefaults(env: EnvOverview) {
  if (state.wizardInitializedFromEnv) return;
  state.wizardInitializedFromEnv = true;
  state.wizardRdPathDraft = state.config.customRustdeskPath ?? "";
  const selfHostedPrimary = state.config.connectionMode === "selfHostedPublic";
  state.wizardNetMode = selfHostedPrimary
    ? "selfHosted"
    : env.rustdesk.serverConfig.hasSelfHosted && !env.tailscale.loggedIn
    ? "selfHosted"
    : "tailscale";
  state.wizardServerMode =
    state.wizardNetMode === "selfHosted" ? "update" : "preserve";
  state.wizardPort = env.rustdesk.directAccessPort ?? state.config.defaultPort ?? 21118;
  state.wizardEnableDirect =
    state.wizardNetMode === "selfHosted"
      ? env.rustdesk.directIpEnabled
      : env.rustdesk.installed
      ? env.rustdesk.directIpEnabled || true
      : true;
  state.wizardStrictFw = state.wizardNetMode === "selfHosted" ? false : true;
  state.wizardIdServer = env.rustdesk.serverConfig.customRendezvousServer ?? "";
  state.wizardRelayServer = env.rustdesk.serverConfig.relayServer ?? "";
  state.wizardApiServer = env.rustdesk.serverConfig.apiServer ?? "";
  state.wizardKey = env.rustdesk.serverConfig.key ?? "";
  state.wizardAllowRemoteCfg = !!env.rustdesk.allowRemoteConfigModification;
  if (env.rustdesk.verificationMethod) {
    state.wizardVerificationMethod = env.rustdesk.verificationMethod;
  } else if (!env.rustdesk.hasPermanentPassword) {
    state.wizardVerificationMethod = "use-both-passwords";
  } else {
    state.wizardVerificationMethod = "";
  }
  state.wizardPermanentPassword = "";
  syncPrivacyModeFromEnv(env);
}

function isTailscaleIpAddr(host: string): boolean {
  const h = host.trim();
  if (h.toLowerCase().startsWith("fd7a:115c:a1e0:")) return true;
  const parts = h.split(".");
  if (parts.length !== 4) return false;
  const a = Number(parts[0]);
  const b = Number(parts[1]);
  return Number.isInteger(a) && Number.isInteger(b) && a === 100 && b >= 64 && b <= 127;
}

function getHostAlias(key: string): string {
  return (state.config.peerAliases?.[key] ?? "").trim();
}

function getHostDisplayName(key: string, fallback: string): string {
  return getHostAlias(key) || fallback;
}

async function setHostAlias(key: string, alias: string, original?: string) {
  const trimmed = alias.trim();
  const next = { ...(state.config.peerAliases ?? {}) };
  if (!trimmed || (original && trimmed === original)) {
    delete next[key];
  } else {
    next[key] = trimmed;
  }
  await saveConfig({ ...state.config, peerAliases: next }, true);
  render();
  refreshTerminalHome();
}

function openHostAliasModal(key: string, original: string) {
  state.aliasModal = { key, original };
  render();
  setTimeout(() => {
    const inp = document.getElementById("host-alias-input") as HTMLInputElement | null;
    if (inp) {
      inp.focus();
      inp.select();
    }
  }, 20);
}

function renderHostAliasModal(): string {
  const m = state.aliasModal;
  if (!m) return "";
  const current = getHostAlias(m.key);
  return `
    <div class="modal-backdrop" id="alias-modal-backdrop">
      <div class="modal-dialog" style="width:min(420px,calc(100vw - 32px))">
        <div class="modal-head">
          <div>
            <h3 class="modal-title">${escapeHtml(t("host.alias_modal_title"))}</h3>
            <p class="modal-sub">${escapeHtml(t("host.alias_original"))}: <span class="mono">${escapeHtml(m.original)}</span></p>
          </div>
          <button type="button" class="icon-btn" data-alias-close>×</button>
        </div>
        <form class="modal-body" id="host-alias-form">
          <div class="field">
            <label for="host-alias-input">${escapeHtml(t("host.alias_input_label"))}</label>
            <input id="host-alias-input" type="text" value="${escapeHtml(current)}" placeholder="${escapeHtml(t("host.alias_input_placeholder"))}" />
          </div>
          <div class="modal-footer" style="padding:10px 0 0;background:transparent;border-top:none;justify-content:space-between">
            <button type="button" class="btn btn-sm" id="host-alias-reset">${escapeHtml(t("host.alias_btn_reset"))}</button>
            <div class="toolbar" style="gap:6px">
              <button type="button" class="btn" data-alias-close>${escapeHtml(t("term.btn_cancel"))}</button>
              <button type="submit" class="btn btn-primary">${escapeHtml(t("term.btn_save"))}</button>
            </div>
          </div>
        </form>
      </div>
    </div>
  `;
}

async function probeCustomEndpoints() {
  const endpoints: Array<{ host: string; port: number }> = [];
  const seen = new Set<string>();
  const addEp = (host: string, port: number) => {
    const h = (host || "").trim();
    if (!h || !port || port <= 0) return;
    const key = `${h}:${port}`;
    if (seen.has(key)) return;
    seen.add(key);
    endpoints.push({ host: h, port });
  };
  const peers = state.overview?.tailscale.peers ?? [];
  for (const p of peers) {
    if (!p.online) continue;
    const rdP = state.config.peerPorts[p.hostname] ?? p.effectivePort ?? state.config.defaultPort;
    const rdpP = state.config.peerRdpPorts?.[p.hostname] ?? 3389;
    const sshP = state.config.peerSshPorts?.[p.hostname] ?? 22;
    addEp(p.tailscaleIp, rdP);
    addEp(p.tailscaleIp, rdpP);
    addEp(p.tailscaleIp, sshP);
  }
  for (const s of state.vault.sessions) {
    addEp(s.host, s.port);
  }
  if (endpoints.length === 0) return;
  try {
    const res = await invoke<Record<string, TcpEndpointProbeResult>>("probe_tcp_endpoints_detailed", {
      endpoints,
    });
    state.endpointLatencyMap = { ...state.endpointLatencyMap, ...res };
    const bools: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(res)) {
      bools[k] = v.open;
    }
    state.endpointProbeMap = { ...state.endpointProbeMap, ...bools };
    if (state.tab === "diagnostics") render();
    refreshTerminalHome();
  } catch {
    // Ignore transient probe errors
  }
}

async function retestDiagHost(hostKey: string) {
  if (state.retestingHosts[hostKey]) return;
  state.retestingHosts[hostKey] = true;
  if (state.tab === "diagnostics") render();
  try {
    const peers = state.overview?.tailscale.peers ?? [];
    const peer = peers.find((p) => p.hostname === hostKey);
    const linked = state.vault.sessions.filter(
      (s) =>
        s.linkedHost === hostKey ||
        s.hostname === hostKey ||
        (peer && s.host === peer.tailscaleIp)
    );
    const endpoints: Array<{ host: string; port: number }> = [];
    const seen = new Set<string>();
    const addEp = (h: string, p: number) => {
      const ch = (h || "").trim();
      if (!ch || !p || p <= 0) return;
      const k = `${ch}:${p}`;
      if (seen.has(k)) return;
      seen.add(k);
      endpoints.push({ host: ch, port: p });
    };
    if (peer) {
      addEp(peer.tailscaleIp, state.config.peerPorts[peer.hostname] ?? peer.effectivePort ?? state.config.defaultPort);
      addEp(peer.tailscaleIp, state.config.peerRdpPorts?.[peer.hostname] ?? 3389);
      addEp(peer.tailscaleIp, state.config.peerSshPorts?.[peer.hostname] ?? 22);
    }
    for (const s of linked) addEp(s.host, s.port);

    const tasks: Array<Promise<unknown>> = [];
    if (peer) {
      tasks.push(
        invoke<PingResult>("ping_peer", { ip: peer.tailscaleIp })
          .then((res) => {
            state.pingMap[peer.tailscaleIp] = res;
            if (res.reachable) {
              peer.connectionType = res.mode;
              if (res.mode === "direct" && res.endpoint) peer.curAddr = res.endpoint;
              else if (res.mode === "relay" && res.endpoint) {
                peer.relay = res.endpoint.replace(/^DERP\(/, "").replace(/\)$/, "");
              }
            }
          })
          .catch(() => {})
      );
    }
    if (endpoints.length > 0) {
      tasks.push(
        invoke<Record<string, TcpEndpointProbeResult>>("probe_tcp_endpoints_detailed", { endpoints })
          .then((res) => {
            state.endpointLatencyMap = { ...state.endpointLatencyMap, ...res };
            for (const [k, v] of Object.entries(res)) {
              state.endpointProbeMap[k] = v.open;
            }
            if (peer) {
              const rdP = state.config.peerPorts[peer.hostname] ?? peer.effectivePort ?? state.config.defaultPort;
              const rdpP = state.config.peerRdpPorts?.[peer.hostname] ?? 3389;
              const sshP = state.config.peerSshPorts?.[peer.hostname] ?? 22;
              state.probeMap[peer.tailscaleIp] = {
                ip: peer.tailscaleIp,
                rustdeskOpen: res[`${peer.tailscaleIp}:${rdP}`]?.open ?? state.probeMap[peer.tailscaleIp]?.rustdeskOpen ?? false,
                rdpOpen: res[`${peer.tailscaleIp}:${rdpP}`]?.open ?? state.probeMap[peer.tailscaleIp]?.rdpOpen ?? false,
                sshOpen: res[`${peer.tailscaleIp}:${sshP}`]?.open ?? state.probeMap[peer.tailscaleIp]?.sshOpen ?? false,
              };
            }
          })
          .catch(() => {})
      );
    }
    await Promise.all(tasks);
  } finally {
    state.retestingHosts[hostKey] = false;
    if (state.tab === "diagnostics") render();
    refreshTerminalHome();
  }
}

async function probeSinglePeer(p: PeerInfo): Promise<void> {
  const rdPort = state.config.peerPorts[p.hostname] ?? p.effectivePort ?? state.config.defaultPort;
  const rdpPort = state.config.peerRdpPorts?.[p.hostname] ?? 3389;
  let sshPort = state.config.peerSshPorts?.[p.hostname] ?? 22;
  try {
    let res = await invoke<PeerProbeResult>("probe_peer_channels", {
      ip: p.tailscaleIp,
      rustdeskPort: rdPort,
      rdpPort,
      sshPort,
    });
    // Self-heal if a custom port was previously polluted by a public/FRP session.
    if (sshPort !== 22 && !res.sshOpen) {
      const fallback = await invoke<PeerProbeResult>("probe_peer_channels", {
        ip: p.tailscaleIp,
        rustdeskPort: rdPort,
        rdpPort,
        sshPort: 22,
      });
      if (fallback.sshOpen) {
        res = { ...res, sshOpen: true };
        sshPort = 22;
        const nextPorts = { ...(state.config.peerSshPorts ?? {}), [p.hostname]: 22 };
        void saveConfig({ ...state.config, peerSshPorts: nextPorts }, true);
      }
    }
    state.probeMap[p.tailscaleIp] = res;
  } catch {
    // Ignore single peer probe error
  }
}

async function probeOnlinePeers(peers: PeerInfo[]) {
  const online = peers.filter((p) => p.online);
  await Promise.all([
    probeCustomEndpoints(),
    ...online.map((p) => probeSinglePeer(p)),
  ]);
  if (state.tab === "dashboard") {
    render();
  }
  refreshTerminalHome();
  if (state.config.autoSshDisplayProbe && online.length > 0) {
    void autoProbeDisplaysViaSsh(online);
  }
}

const sshDisplayProbedHosts = new Set<string>();

async function autoProbeDisplaysViaSsh(peers: PeerInfo[]) {
  let changed = false;
  await Promise.all(
    peers.map(async (p) => {
      if (!p.online || !state.probeMap[p.tailscaleIp]?.sshOpen) return;
      if (sshDisplayProbedHosts.has(p.hostname)) return;

      const savedSsh = state.vault.sessions.find(
        (s) =>
          s.protocol === "ssh" &&
          (s.host === p.tailscaleIp || s.hostname === p.hostname || s.linkedHost === p.hostname)
      );
      const username = savedSsh?.username || state.config.peerSshUsers?.[p.hostname] || "";
      if (!username) return;

      const port = savedSsh?.port || state.config.peerSshPorts?.[p.hostname] || 22;
      sshDisplayProbedHosts.add(p.hostname);

      try {
        const res = await invoke<SshDisplayProbeResult>("probe_peer_display_via_ssh", {
          req: {
            host: p.tailscaleIp,
            port,
            username,
            osHint: p.os || null,
            keyPath: null,
            credentialId: state.vault.status.canLaunchSaved ? savedSsh?.credentialId ?? null : null,
            deviceKeyId: state.vault.status.canLaunchSaved ? savedSsh?.deviceKeyId ?? null : null,
          },
        });
        if (res.state === "headless" || res.state === "connected") {
          const isHeadless = res.state === "headless";
          if (state.config.headlessPeers?.[p.hostname] !== isHeadless) {
            state.config.headlessPeers = {
              ...(state.config.headlessPeers ?? {}),
              [p.hostname]: isHeadless,
            };
            await saveConfig(state.config);
            changed = true;
          }
        }
      } catch {
        // Silent fallback — keep existing logic untouched if SSH probe fails
      }
    })
  );
  if (changed && state.tab === "dashboard") {
    render();
  }
}

async function autoPingOnlinePeers(peers: PeerInfo[], showSpinners = false) {
  const online = peers.filter((p) => p.online);
  if (online.length === 0) return;
  if (showSpinners) {
    for (const p of online) {
      state.pingingIps[p.tailscaleIp] = true;
    }
    render();
  }
  await Promise.all(
    online.map(async (p) => {
      try {
        const res = await invoke<PingResult>("ping_peer", { ip: p.tailscaleIp });
        state.pingMap[p.tailscaleIp] = res;
        if (res.reachable) {
          p.connectionType = res.mode;
          if (res.mode === "direct" && res.endpoint) {
            p.curAddr = res.endpoint;
          } else if (res.mode === "relay" && res.endpoint) {
            p.relay = res.endpoint.replace(/^DERP\(/, "").replace(/\)$/, "");
          }
          const curProbe = state.probeMap[p.tailscaleIp];
          if (!curProbe || (!curProbe.rustdeskOpen && !curProbe.rdpOpen && !curProbe.sshOpen)) {
            await probeSinglePeer(p);
            refreshTerminalHome();
          }
        }
      } catch {
        // Silent background probe
      } finally {
        state.pingingIps[p.tailscaleIp] = false;
        render();
      }
    })
  );
}

function maybeScheduleBootRecovery(env: EnvOverview) {
  const ts = env.tailscale;
  const needsRecovery =
    ts.installed &&
    (!ts.running || !ts.loggedIn || ts.peers.length === 0 || ts.peers.every((p) => !p.online));

  if (!needsRecovery) {
    if (bootPollTimer !== undefined) {
      window.clearInterval(bootPollTimer);
      bootPollTimer = undefined;
    }
    return;
  }

  if (bootPollTimer !== undefined || bootPollAttempts >= 12) return;

  bootPollTimer = window.setInterval(async () => {
    bootPollAttempts += 1;
    try {
      const nextTs = await invoke<TailscaleStatus>("refresh_peers");
      if (!state.overview) return;

      const prevOnline = new Set(
        state.overview.tailscale.peers.filter((p) => p.online).map((p) => p.tailscaleIp)
      );
      state.overview.tailscale = nextTs;

      const newlyOnline = nextTs.peers.filter(
        (p) => p.online && (!prevOnline.has(p.tailscaleIp) || !state.pingMap[p.tailscaleIp])
      );

      state.overview.setupComplete =
        nextTs.installed &&
        nextTs.loggedIn &&
        state.overview.rustdesk.installed &&
        state.overview.rustdesk.serviceRunning &&
        state.overview.rustdesk.directIpEnabled &&
        (!state.overview.firewall.supported || state.overview.firewall.strictModeActive);

      if (state.autoSwitchedToWizard && state.overview.setupComplete) {
        state.tab = "dashboard";
        state.autoSwitchedToWizard = false;
        render(true);
      } else {
        render();
      }

      if (nextTs.authUrl) {
        state.loginAuthUrl = nextTs.authUrl;
      } else if (nextTs.loggedIn && nextTs.running) {
        state.loginAuthUrl = null;
      }

      if (nextTs.loggedIn && nextTs.running && loginPollTimer) {
        window.clearInterval(loginPollTimer);
        loginPollTimer = undefined;
        if (loginPollExpectsTransition) {
          loginPollExpectsTransition = false;
          state.showOnboardingGuide = false;
          if (state.overview?.os === "windows" && nextTs.unattended === false) {
            showToast(t("msg.login_unattended_hint"));
          }
        }
      }

      if (state.config.autoPingOnOpen && newlyOnline.length > 0) {
        void autoPingOnlinePeers(newlyOnline, false);
        void probeOnlinePeers(newlyOnline);
      }

      if ((nextTs.running && nextTs.peers.some((p) => p.online)) || bootPollAttempts >= 12) {
        window.clearInterval(bootPollTimer);
        bootPollTimer = undefined;
      }
    } catch {
      if (bootPollAttempts >= 12) {
        window.clearInterval(bootPollTimer);
        bootPollTimer = undefined;
      }
    }
  }, 4000);
}

async function refreshNetcheck() {
  if (state.netcheckLoading) return;
  state.netcheckLoading = true;
  if (state.tab === "diagnostics") render();
  try {
    state.netcheck = await invoke<NetcheckReport>("get_tailscale_netcheck");
  } catch (err) {
    state.netcheck = {
      available: false,
      udp: false,
      ipv4: false,
      ipv6: false,
      mappingVariesByDestIp: null,
      upnp: false,
      pmp: false,
      pcp: false,
      preferredDerpId: null,
      preferredDerpCode: null,
      preferredDerpMs: null,
      captivePortal: false,
      tipCodes: [],
      error: String(err),
    };
  } finally {
    state.netcheckLoading = false;
    if (state.tab === "diagnostics") render();
  }
}

function isSelfHostedPrimary(_env?: EnvOverview | null): boolean {
  return state.config.connectionMode === "selfHostedPublic";
}

function parseHostAndDefaultPort(
  raw: string | null | undefined,
  fallbackPort: number
): { host: string; port: number } | null {
  const s = (raw ?? "").trim().replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
  if (!s) return null;
  if (s.startsWith("[")) {
    const closeIdx = s.indexOf("]");
    if (closeIdx <= 1) return null;
    const host = s.slice(1, closeIdx);
    const rest = s.slice(closeIdx + 1);
    const port = rest.startsWith(":") ? Number(rest.slice(1)) || fallbackPort : fallbackPort;
    return { host, port };
  }
  const lastColon = s.lastIndexOf(":");
  if (lastColon > 0 && s.indexOf(":") === lastColon) {
    const maybePort = Number(s.slice(lastColon + 1));
    if (Number.isInteger(maybePort) && maybePort > 0 && maybePort <= 65535) {
      return { host: s.slice(0, lastColon), port: maybePort };
    }
  }
  return { host: s, port: fallbackPort };
}

async function probeSpecificEndpoints(endpoints: Array<{ host: string; port: number }>) {
  if (endpoints.length === 0) return;
  try {
    const res = await invoke<Record<string, TcpEndpointProbeResult>>("probe_tcp_endpoints_detailed", {
      endpoints,
    });
    state.endpointLatencyMap = { ...state.endpointLatencyMap, ...res };
    for (const [k, v] of Object.entries(res)) {
      state.endpointProbeMap[k] = v.open;
    }
    if (state.tab === "diagnostics") render();
    refreshTerminalHome();
  } catch {
    // Ignore transient probe error
  }
}

async function probeSelfHostedEndpoints() {
  const env = state.overview;
  if (!env) return;
  const sc = env.rustdesk.serverConfig;
  const idTarget = parseHostAndDefaultPort(sc.customRendezvousServer || sc.rendezvousServer, 21116);
  const relayTarget = parseHostAndDefaultPort(sc.relayServer, 21117);
  if (!idTarget && !relayTarget) return;
  const targets: Array<{ host: string; port: number }> = [];
  if (idTarget) {
    targets.push({ host: idTarget.host, port: 21115 });
    targets.push(idTarget);
  }
  if (relayTarget) {
    targets.push(relayTarget);
  } else if (idTarget) {
    targets.push({ host: idTarget.host, port: 21117 });
  }
  state.hbbsProbing = true;
  if (state.tab === "diagnostics") render();
  try {
    const res = await invoke<Record<string, TcpEndpointProbeResult>>("probe_tcp_endpoints_detailed", {
      endpoints: targets,
    });
    state.hbbsProbeMap = res;
  } catch {
    // Ignore transient error
  } finally {
    state.hbbsProbing = false;
    if (state.tab === "diagnostics") render();
  }
}

async function refreshDiagnostics(reloadNetcheck = true) {
  if (reloadNetcheck) {
    void refreshNetcheck();
  }
  if (state.overview?.rustdesk.serverConfig.hasSelfHosted || isSelfHostedPrimary(state.overview)) {
    void probeSelfHostedEndpoints();
  }
  if (state.diagLoading) return;
  state.diagLoading = true;
  render();
  try {
    const diag = await invoke<ClashBypassSnippets>("get_network_diagnostics", {
      includeCustomHosts: state.diagIncludeCustomHosts,
    });
    syncDiagnosticsSelection(diag);
  } catch (err) {
    showToast(String(err), true);
  } finally {
    state.diagLoading = false;
    render();
  }
}

async function refreshAll(
  opts: boolean | { showWizardIfIncomplete?: boolean; pingPeers?: boolean } = {}
): Promise<void> {
  if (refreshInFlight) return refreshInFlight;

  const normalized =
    typeof opts === "boolean"
      ? { showWizardIfIncomplete: opts, pingPeers: false }
      : {
          showWizardIfIncomplete: opts.showWizardIfIncomplete ?? false,
          pingPeers: opts.pingPeers ?? false,
        };

  refreshInFlight = (async () => {
    state.refreshing = true;
    render();
    let fast: EnvOverview | null = null;
    try {
      const [overview, cfg, autostart, runtime] = await Promise.all([
        invoke<EnvOverview>("get_fast_overview"),
        invoke<AppConfig>("get_app_config"),
        invoke<boolean>("get_autostart_enabled"),
        invoke<RuntimeInfo>("get_runtime_info"),
      ]);
      if (state.overview) {
        overview.firewall = state.overview.firewall;
        overview.power = state.overview.power;
        overview.setupComplete =
          overview.tailscale.installed &&
          overview.tailscale.loggedIn &&
          overview.rustdesk.installed &&
          overview.rustdesk.serviceRunning &&
          overview.rustdesk.directIpEnabled &&
          (!overview.firewall.supported || overview.firewall.strictModeActive);
      }
      fast = overview;
      state.overview = overview;
      state.config = cfg;
      state.autostart = autostart;
      state.runtime = runtime;
      lastRefreshAt = Date.now();
      applyTheme(cfg.theme);
      syncWizardDefaults(overview);
      if (normalized.showWizardIfIncomplete && !overview.setupComplete) {
        state.tab = "wizard";
        state.autoSwitchedToWizard = true;
      } else if (state.autoSwitchedToWizard && overview.setupComplete) {
        state.tab = "dashboard";
        state.autoSwitchedToWizard = false;
      }
      if (overview.tailscale.authUrl) {
        state.loginAuthUrl = overview.tailscale.authUrl;
      } else if (overview.tailscale.loggedIn && overview.tailscale.running) {
        state.loginAuthUrl = null;
      }

      if (overview.tailscale.loggedIn && overview.tailscale.running && loginPollTimer) {
        window.clearInterval(loginPollTimer);
        loginPollTimer = undefined;
        if (loginPollExpectsTransition) {
          loginPollExpectsTransition = false;
          state.showOnboardingGuide = false;
          if (overview.os === "windows" && overview.tailscale.unattended === false) {
            showToast(t("msg.login_unattended_hint"));
          }
        }
      }
    } catch (err) {
      showToast(String(err), true);
    } finally {
      state.refreshing = false;
      render();
    }

    if (fast) {
      if (fast.tailscale.loggedIn) {
        void probeOnlinePeers(fast.tailscale.peers);
        if (normalized.pingPeers) {
          void autoPingOnlinePeers(fast.tailscale.peers, true);
        }
      } else {
        void probeCustomEndpoints();
      }
      maybeScheduleBootRecovery(fast);

      try {
        const port = fast.rustdesk.directAccessPort ?? state.config.defaultPort;
        const health = await invoke<SystemHealthResult>("get_system_health", { port });
        if (state.overview) {
          state.overview.firewall = health.firewall;
          state.overview.power = health.power;
          state.overview.setupComplete =
            state.overview.tailscale.installed &&
            state.overview.tailscale.loggedIn &&
            state.overview.rustdesk.installed &&
            state.overview.rustdesk.serviceRunning &&
            state.overview.rustdesk.directIpEnabled &&
            (!health.firewall.supported || health.firewall.strictModeActive);
          if (state.autoSwitchedToWizard && state.overview.setupComplete) {
            state.tab = "dashboard";
            state.autoSwitchedToWizard = false;
            render(true);
          } else {
            render();
          }
        }
      } catch {
        // Ignore background health check error
      }
    }
  })().finally(() => {
    refreshInFlight = null;
  });

  return refreshInFlight;
}

async function saveConfig(next: AppConfig, notify = false) {
  state.config = next;
  applyTheme(next.theme);
  await invoke<ActionResult>("save_app_config", { cfg: next });
  if (notify) showToast(t("msg.saved"));
}

async function launchDirectRustDesk(peer: PeerInfo) {
  const port = state.config.peerPorts[peer.hostname] ?? peer.effectivePort ?? state.config.defaultPort;
  const res = await invoke<ActionResult>("connect_peer", { ip: peer.tailscaleIp, port });
  showToast(
    res.success ? t("msg.connecting", { target: `${peer.tailscaleIp}:${port}` }) : res.message,
    !res.success
  );
}

async function connectPeer(peer: PeerInfo) {
  if (!peer.online) {
    showToast(t("msg.peer_offline", { device: peer.hostname }), true);
    return;
  }
  if (state.config.headlessPeers?.[peer.hostname]) {
    state.headlessConfirmPeer = peer;
    render();
    return;
  }
  await launchDirectRustDesk(peer);
}

async function runPingPeer(peer: PeerInfo) {
  if (!peer.online) {
    showToast(t("msg.peer_offline", { device: peer.hostname }), true);
    return;
  }
  state.pingingIps[peer.tailscaleIp] = true;
  render();
  showToast(t("msg.ping_running", { ip: peer.tailscaleIp }));
  try {
    const res = await invoke<PingResult>("ping_peer", { ip: peer.tailscaleIp });
    state.pingMap[peer.tailscaleIp] = res;
    if (res.reachable && res.mode === "direct") {
      peer.connectionType = "direct";
      if (res.endpoint) peer.curAddr = res.endpoint;
    }
    if (res.reachable) {
      await probeSinglePeer(peer);
      refreshTerminalHome();
    }
    const modeLabel =
      res.mode === "direct"
        ? t("status.direct_p2p")
        : res.mode === "relay"
        ? t("status.derp_relay")
        : res.mode;
    const lat = res.latencyMs !== null ? `${res.latencyMs.toFixed(1)} ms` : "-";
    showToast(
      t("msg.ping_result", {
        ip: peer.tailscaleIp,
        mode: modeLabel,
        endpoint: res.endpoint ?? "-",
        latency: lat,
      }),
      !res.reachable
    );
  } catch (err) {
    showToast(String(err), true);
  } finally {
    delete state.pingingIps[peer.tailscaleIp];
    render();
  }
}

function syncAutoUpdateTimer() {
  if (autoUpdateIntervalTimer !== undefined) {
    window.clearInterval(autoUpdateIntervalTimer);
    autoUpdateIntervalTimer = undefined;
  }
  if (!state.config.autoUpdateScheduleEnabled) return;
  const hours = Math.max(1, Math.min(168, Number(state.config.autoUpdateIntervalHours) || 6));
  autoUpdateIntervalTimer = window.setInterval(() => {
    if (!state.checkingUpdate && !state.busy) {
      void runUpdateCheck(true);
    }
  }, hours * 3600_000);
}

async function runUpdateCheck(silentIfUpToDate = false) {
  state.checkingUpdate = true;
  render();
  if (!silentIfUpToDate) {
    showToast(t("msg.update_checking"));
  }
  const companionTask = runCompanionUpdateCheck(!silentIfUpToDate, silentIfUpToDate);
  try {
    const res = await invoke<UpdateCheckResult>("check_app_update");
    state.updateResult = res;
    if (res.error) {
      if (!silentIfUpToDate) showToast(res.error, true);
    } else if (res.hasUpdate) {
      showUpdateNotification(res.latestVersion);
    } else if (!silentIfUpToDate) {
      showToast(t("settings.updates.up_to_date", { version: res.currentVersion || res.latestVersion }));
    }
  } catch (err) {
    if (!silentIfUpToDate) showToast(String(err), true);
  } finally {
    await companionTask;
    state.checkingUpdate = false;
    render();
  }
}

function validatePermanentPassword(pwd: string): boolean {
  return (
    pwd.length >= 8 &&
    pwd.length <= 128 &&
    !/\s/.test(pwd) &&
    /[A-Z]/.test(pwd) &&
    /[a-z]/.test(pwd) &&
    /[0-9]/.test(pwd)
  );
}

function getFirewallPresentation(env: EnvOverview): {
  ok: boolean;
  badgeClass: string;
  label: string;
} {
  if (isSelfHostedPrimary(env)) {
    if (!env.rustdesk.directIpEnabled && env.firewall.broadRustdeskRulesCount === 0) {
      return { ok: true, badgeClass: "badge-ok", label: t("status.fw_self_hosted_safe") };
    }
    if (env.firewall.strictModeActive) {
      return { ok: true, badgeClass: "badge-ok", label: t("status.strict_active") };
    }
    return { ok: false, badgeClass: "badge-warn", label: t("status.fw_self_hosted_exposed") };
  }
  if (!env.firewall.supported) {
    if (env.os === "macos") {
      return { ok: false, badgeClass: "badge-muted", label: t("status.fw_os_managed") };
    }
    return { ok: false, badgeClass: "badge-muted", label: t("status.fw_unverified") };
  }
  if (env.firewall.strictModeActive) {
    return { ok: true, badgeClass: "badge-ok", label: t("status.strict_active") };
  }
  return { ok: false, badgeClass: "badge-warn", label: t("status.strict_missing") };
}

async function handleActionResult(res: ActionResult, refreshAfter = true) {
  if (res.needsElevationCancelled) {
    showToast(t("msg.elevation_cancelled"), true);
    return;
  }
  const text = res.details ? `${res.message} (${res.details})` : res.message;
  showToast(text, !res.success);
  if (refreshAfter) {
    await refreshAll(false);
  }
}

function renderRouteBadge(peer: PeerInfo): string {
  if (!peer.online) {
    return `<span class="badge badge-muted">${escapeHtml(t("status.offline"))}</span>`;
  }
  const ping = state.pingMap[peer.tailscaleIp];
  if (ping && ping.reachable) {
    const lat = ping.latencyMs !== null ? ` ${ping.latencyMs.toFixed(0)}ms` : "";
    if (ping.mode === "direct") {
      return `<span class="badge badge-ok">${escapeHtml(t("status.direct_p2p"))}${escapeHtml(lat)}</span>`;
    }
    return `<span class="badge badge-warn">${escapeHtml(ping.endpoint ?? t("status.derp_relay"))}${escapeHtml(lat)}</span>`;
  }
  if (peer.connectionType === "direct") {
    return `<span class="badge badge-ok">${escapeHtml(t("status.direct_p2p"))}</span>`;
  }
  if (peer.connectionType === "relay") {
    return `<span class="badge badge-warn">${escapeHtml(peer.relay ? `DERP(${peer.relay})` : t("status.derp_relay"))}</span>`;
  }
  return `<span class="badge badge-ok">${escapeHtml(t("status.online"))}</span>`;
}

function renderTailscaleBadge(env: EnvOverview, showIpWhenReady = false): string {
  const ts = env.tailscale;
  if (!ts.installed) {
    return `<span class="badge badge-err">${escapeHtml(t("status.not_installed"))}</span>`;
  }
  if (ts.running && ts.loggedIn) {
    const label = showIpWhenReady ? ts.localIp ?? t("status.logged_in") : t("status.logged_in");
    return `<span class="badge badge-ok">${escapeHtml(label)}</span>`;
  }
  if (ts.backendState === "Starting") {
    return `<span class="badge badge-warn">${escapeHtml(t("status.starting"))}</span>`;
  }
  if (ts.backendState === "Stopped") {
    return `<span class="badge badge-warn">${escapeHtml(t("status.stopped"))}</span>`;
  }
  return `<span class="badge badge-warn">${escapeHtml(t("status.needs_login"))}</span>`;
}

function renderStatusCards(env: EnvOverview): string {
  const tsBadge = renderTailscaleBadge(env, false);

  const rdBadge = !env.rustdesk.installed
    ? `<span class="badge badge-err">${escapeHtml(t("status.not_installed"))}</span>`
    : env.rustdesk.serviceRunning
    ? `<span class="badge badge-ok">${escapeHtml(t("status.running"))}</span>`
    : `<span class="badge badge-warn">${escapeHtml(t("status.stopped"))}</span>`;

  const fw = getFirewallPresentation(env);
  const fwBadge = `<span class="badge ${fw.badgeClass}">${escapeHtml(fw.label)}</span>`;

  const port = env.rustdesk.directAccessPort ?? state.config.defaultPort;
  const portBadge = env.rustdesk.portListening
    ? `<span class="badge badge-ok">${escapeHtml(t("status.listening"))}</span>`
    : `<span class="badge badge-muted">${escapeHtml(t("status.not_listening"))}</span>`;

  const selfHostedPrimary = isSelfHostedPrimary(env);
  const sc = env.rustdesk.serverConfig;
  const hbbsAddr = sc.customRendezvousServer || sc.rendezvousServer || "";
  const hbbsHasKey = Boolean(sc.key && sc.key.trim());
  const firstCardHtml = selfHostedPrimary
    ? `<div class="card">
        <div class="card-label">${escapeHtml(t("status.self_hosted_node"))} ${
          sc.hasSelfHosted
            ? hbbsHasKey
              ? `<span class="badge badge-ok">${escapeHtml(t("status.self_hosted_ready"))}</span>`
              : `<span class="badge badge-warn">${escapeHtml(t("status.self_hosted_no_key"))}</span>`
            : `<span class="badge badge-err">${escapeHtml(t("status.self_hosted_unset"))}</span>`
        }</div>
        <div class="card-value mono">${escapeHtml(hbbsAddr || t("status.self_hosted_unset"))}</div>
        <div class="card-sub">${escapeHtml(
          env.tailscale.localIp ? `TS: ${env.tailscale.localIp}` : t("status.hbbs_short")
        )}</div>
      </div>`
    : `<div class="card">
        <div class="card-label">${escapeHtml(t("status.tailscale"))} ${tsBadge}</div>
        <div class="card-value mono">${escapeHtml(env.tailscale.localIp ?? t("status.no_local_ip"))}</div>
        <div class="card-sub">${escapeHtml(env.tailscale.selfHostname ?? env.tailscale.backendState)}${
          env.os === "windows" && env.tailscale.installed && env.tailscale.loggedIn && env.tailscale.unattended !== null && env.tailscale.unattended !== undefined
            ? ` <span class="badge ${env.tailscale.unattended ? "badge-ok" : "badge-warn"}" style="margin-left:4px">${escapeHtml(
                env.tailscale.unattended ? t("status.unattended_on") : t("status.unattended_off")
              )}</span>`
            : ""
        }</div>
      </div>`;

  return `
    <div class="cards-grid">
      ${firstCardHtml}
      <div class="card">
        <div class="card-label">${escapeHtml(t("status.rustdesk"))} ${rdBadge}</div>
        <div class="card-value">${escapeHtml(t("dashboard.direct_port"))}: <span class="mono">${port}</span></div>
        <div class="card-sub">${portBadge} ${
    env.rustdesk.serverConfig.hasSelfHosted
      ? `<span class="badge badge-muted">${escapeHtml(t("status.self_hosted_detected"))}</span>`
      : ""
  }</div>
      </div>
      <div class="card">
        <div class="card-label">${escapeHtml(t("status.firewall"))} ${fwBadge}</div>
        <div class="card-value">${escapeHtml(fw.label)}</div>
        <div class="card-sub">${
          env.firewall.broadRustdeskRulesCount > 0
            ? `<span class="badge badge-warn">${escapeHtml(t("status.broad_rules_warning"))} (${env.firewall.broadRustdeskRulesCount})</span>`
            : escapeHtml(env.firewall.details)
        }</div>
      </div>
    </div>
  `;
}

function renderDashboard(env: EnvOverview): string {
  const peers = env.tailscale.peers;
  const powerBanner =
    env.power.checked && env.power.warning
      ? `<div class="banner banner-warn">
           <span>${escapeHtml(t("dashboard.power_warning", { details: env.power.warning }))}</span>
           <button class="btn btn-sm" data-action="open-power">${escapeHtml(t("wizard.step4.btn_power_settings"))}</button>
         </div>`
      : "";

  const unattendedBanner =
    env.os === "windows" &&
    env.tailscale.loggedIn &&
    !isSelfHostedPrimary(env) &&
    env.tailscale.unattended === false &&
    !state.dismissedUnattendedWarn
      ? `<div class="banner banner-warn">
           <span>${escapeHtml(t("dashboard.unattended_warn"))}</span>
           <div class="toolbar" style="flex-shrink:0">
             <button class="btn btn-primary btn-sm" data-action="unattended-ts" ${state.busy ? "disabled" : ""}>${btnContent(
               state.activeAction === "unattended-ts",
               t("dashboard.btn_enable_unattended")
             )}</button>
             <button class="icon-btn" data-action="dismiss-unattended-warn" title="Dismiss">×</button>
           </div>
         </div>`
      : "";

  const showSelfHostedBox =
    env.rustdesk.serverConfig.hasSelfHosted || state.config.connectionMode === "selfHostedPublic";
  const selfHostedBar = showSelfHostedBox
    ? `<div class="card">
         <div class="card-label">
           <span>${escapeHtml(t("dashboard.self_hosted.title"))}</span>
           <span class="mono">${escapeHtml(
             env.rustdesk.serverConfig.customRendezvousServer ??
               env.rustdesk.serverConfig.rendezvousServer ??
               ""
           )}</span>
         </div>
         <div class="toolbar">
           <input id="self-hosted-id" type="text" placeholder="${escapeHtml(t("dashboard.self_hosted.placeholder"))}" value="${escapeHtml(state.selfHostedIdInput)}" style="min-width:220px" />
           <button class="btn btn-primary" data-action="connect-id">${escapeHtml(t("dashboard.self_hosted.connect"))}</button>
         </div>
       </div>`
    : "";

  const rowsHtml =
    peers.length === 0
      ? `<tr><td colspan="5" style="text-align:center;color:var(--text-muted);padding:26px">${escapeHtml(t("dashboard.empty"))}</td></tr>`
      : peers
          .map((p, idx) => {
            const port = state.config.peerPorts[p.hostname] ?? p.effectivePort ?? state.config.defaultPort;
            const probe = state.probeMap[p.tailscaleIp];
            const isHeadless = !!state.config.headlessPeers?.[p.hostname];
            const rdReady = p.online && (probe ? probe.rustdeskOpen : true);
            const rdpReady = p.online && !!probe?.rdpOpen;
            const directCls = rdReady ? (isHeadless ? "btn-warn-outline" : "btn-primary") : "";
            const directTip = isHeadless
              ? t("dashboard.headless_direct_tip")
              : `RustDesk ${port}`;
            const rdpCls = rdpReady ? "btn-primary" : "";
            const hasSavedSsh = Boolean(
              state.config.peerSshPorts?.[p.hostname] || state.config.peerSshUsers?.[p.hostname]
            );
            const sshKnownOpen = p.online && probe?.sshOpen === true;
            const sshKnownClosed = p.online && probe !== undefined && !probe.sshOpen;
            const sshDisabled = !p.online || (sshKnownClosed && !hasSavedSsh);
            const sshBtnCls = sshKnownOpen
              ? "btn-primary"
              : sshKnownClosed && hasSavedSsh
              ? "btn-warn-outline"
              : "";
            const displayName = getHostDisplayName(p.hostname, p.hostname);
            const hasAlias = displayName !== p.hostname;
            const sshTip = sshKnownClosed
              ? hasSavedSsh
                ? t("dashboard.btn.terminal_warn_tip")
                : t("dashboard.btn.terminal_closed_tip")
              : `SSH ${state.config.peerSshPorts?.[p.hostname] ?? 22}`;
            const filesReady = p.online && (sshKnownOpen || rdReady);
            const filesBtnCls = !filesReady
              ? ""
              : sshKnownOpen || !isHeadless
              ? "btn-primary"
              : "btn-warn-outline";
            const filesTip = sshKnownOpen
              ? t("dashboard.btn.files_sftp_tip")
              : isHeadless
              ? t("dashboard.btn.files_headless_tip")
              : t("dashboard.btn.files_rd_tip");
            const ipv6Line = p.ipv6
              ? `<span class="ip-copy-chip ipv6" data-copy-ip="${escapeHtml(p.ipv6)}" title="${escapeHtml(p.ipv6)}">${escapeHtml(p.ipv6)}</span>`
              : "";
            return `
              <tr data-peer-idx="${idx}">
                <td>
                  <div class="peer-name" title="${escapeHtml(displayName)}">
                    <span>${escapeHtml(displayName)}</span>
                    <button type="button" class="host-alias-btn" data-edit-alias-key="${escapeHtml(p.hostname)}" data-edit-alias-orig="${escapeHtml(p.hostname)}" title="${escapeHtml(t("host.alias_edit_tip"))}">${ICONS.edit}</button>
                    ${
                      isHeadless
                        ? `<span class="headless-chip" title="${escapeHtml(t("dashboard.headless_direct_tip"))}">${escapeHtml(t("dashboard.headless_badge"))}</span>`
                        : ""
                    }
                  </div>
                  <div class="peer-sub">
                    ${hasAlias ? `<span class="peer-orig-tag mono" title="${escapeHtml(p.hostname)}">${escapeHtml(p.hostname)}</span>` : ""}
                    <span>${escapeHtml(p.os)}</span>
                    ${p.dnsName ? `<span class="peer-dns mono" title="${escapeHtml(p.dnsName)}">${escapeHtml(p.dnsName)}</span>` : ""}
                  </div>
                </td>
                <td>${renderRouteBadge(p)}</td>
                <td>
                  <div class="ip-stack">
                    <span class="ip-copy-chip" data-copy-ip="${escapeHtml(p.tailscaleIp)}" title="${escapeHtml(p.tailscaleIp)}">${escapeHtml(p.tailscaleIp)}</span>
                    ${ipv6Line}
                  </div>
                </td>
                <td>
                  <input class="port-input mono" type="number" min="1" max="65535" value="${port}" data-port-host="${escapeHtml(p.hostname)}" />
                </td>
                <td>
                  <div class="toolbar peer-actions">
                    <button class="btn ${directCls} btn-sm" data-connect-idx="${idx}" ${rdReady ? "" : "disabled"} title="${escapeHtml(directTip)}">${escapeHtml(t("dashboard.btn.connect"))}</button>
                    <button class="btn ${rdpCls} btn-sm" data-rdp-idx="${idx}" ${rdpReady ? "" : "disabled"} title="RDP ${state.config.peerRdpPorts?.[p.hostname] ?? 3389}">${escapeHtml(t("dashboard.btn.rdp"))}</button>
                    <button class="btn ${sshBtnCls} btn-sm" data-ssh-idx="${idx}" ${sshDisabled ? "disabled" : ""} title="${escapeHtml(sshTip)}">${escapeHtml(t("dashboard.btn.terminal"))}</button>
                    <button class="btn ${filesBtnCls} btn-sm" data-transfer-idx="${idx}" ${filesReady ? "" : "disabled"} title="${escapeHtml(filesTip)}">${escapeHtml(t("dashboard.btn.files"))}</button>
                    <button class="btn btn-sm" data-ping-idx="${idx}" ${p.online && !state.pingingIps[p.tailscaleIp] ? "" : "disabled"}>${btnContent(!!state.pingingIps[p.tailscaleIp], t("dashboard.btn.ping"))}</button>
                  </div>
                </td>
              </tr>
            `;
          })
          .join("");

  return `
    <div class="page-header">
      <h1 class="page-title">${escapeHtml(t("dashboard.title"))}</h1>
      <div class="toolbar">
        <button class="btn" data-action="refresh" ${state.busy || state.refreshing ? "disabled" : ""}>${btnContent(state.refreshing, t("dashboard.btn.refresh"))}</button>
        <button class="btn" data-action="restart-rustdesk" ${state.busy ? "disabled" : ""}>${btnContent(state.activeAction === "restart-rustdesk", t("dashboard.btn.restart_service"))}</button>
        <button class="btn btn-primary" data-nav="wizard">${escapeHtml(t("dashboard.btn.wizard"))}</button>
      </div>
    </div>
    ${renderStatusCards(env)}
    ${unattendedBanner}
    ${powerBanner}
    ${selfHostedBar}
    <div class="table-wrap">
      <table class="peer-table">
        <thead>
          <tr>
            <th>${escapeHtml(t("dashboard.table.device"))}</th>
            <th>${escapeHtml(t("dashboard.table.route"))}</th>
            <th>${escapeHtml(t("dashboard.table.ip"))}</th>
            <th>${escapeHtml(t("dashboard.table.port"))}</th>
            <th>${escapeHtml(t("dashboard.table.actions"))}</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>
  `;
}

function renderWizard(env: EnvOverview): string {
  const tsOk = env.tailscale.installed && env.tailscale.loggedIn && env.tailscale.running;
  const rdOk = env.rustdesk.installed && env.rustdesk.serviceRunning;
  const sc = env.rustdesk.serverConfig;
  const hbbsReady = sc.hasSelfHosted && Boolean(sc.key && sc.key.trim());
  const isSelfHostedStep = state.wizardNetMode === "selfHosted";
  const isPreserveStep = state.wizardNetMode === "preserve";
  const portOk = isSelfHostedStep
    ? !env.rustdesk.directIpEnabled || env.rustdesk.portListening
    : env.rustdesk.directIpEnabled && env.rustdesk.portListening;
  const fw = getFirewallPresentation(env);
  const step3Badge = isSelfHostedStep
    ? `<span class="badge ${fw.badgeClass}">${escapeHtml(fw.label)}</span>`
    : !env.firewall.supported
    ? `<span class="badge ${fw.badgeClass}">${escapeHtml(fw.label)}</span>`
    : env.rustdesk.directIpEnabled && fw.ok
    ? `<span class="badge badge-ok">${escapeHtml(t("status.strict_active"))}</span>`
    : `<span class="badge badge-warn">${escapeHtml(t("status.strict_missing"))}</span>`;

  const detectedServer =
    sc.customRendezvousServer || sc.relayServer || sc.rendezvousServer;

  const tsCu = state.companionUpdates?.tailscale;
  const rdCu = state.companionUpdates?.rustdesk;
  const tsCurVer = env.tailscale.version || tsCu?.currentVersion || null;
  const rdCurVer = env.rustdesk.version || rdCu?.currentVersion || null;
  const tsHasUp = !!(env.tailscale.installed && tsCu?.hasUpdate && tsCu.latestVersion);
  const rdHasUp = !!(env.rustdesk.installed && rdCu?.hasUpdate && rdCu.latestVersion);
  const linuxNote =
    env.os === "linux"
      ? `<div class="banner banner-info"><span>${escapeHtml(t("wizard.linux_priv_note"))}</span></div>`
      : "";

  const tsControlsHtml = `
    <div class="guide-box">
      <strong>${escapeHtml(t("wizard.step1.guide_title"))}</strong>
      <p>${escapeHtml(t("wizard.step1.guide_1"))}</p>
      <p>${escapeHtml(t("wizard.step1.guide_2"))}</p>
      <p>${escapeHtml(t("wizard.step1.guide_3"))}</p>
    </div>
    <div class="toolbar">
      <button class="btn ${!env.tailscale.installed || tsHasUp ? "btn-primary" : ""}" data-action="install-ts" ${state.busy ? "disabled" : ""}>${btnContent(
        state.activeAction === "install-ts",
        tsHasUp
          ? t("wizard.step1.btn_upgrade", { version: tsCu!.latestVersion! })
          : t("wizard.step1.btn_install")
      )}</button>
      <button class="btn ${env.tailscale.installed && !env.tailscale.loggedIn ? "btn-primary" : ""}" data-action="login-ts" ${state.busy || !env.tailscale.installed ? "disabled" : ""}>${escapeHtml(t("wizard.step1.btn_login"))}</button>
      <button class="btn" data-action="open-guide">${escapeHtml(t("wizard.step1.btn_guide"))}</button>
      <button class="btn" data-open-url="https://login.tailscale.com/admin/machines">${escapeHtml(t("wizard.step1.btn_admin"))}</button>
    </div>
    ${
      env.os === "windows" && env.tailscale.installed
        ? (() => {
            const unatOn = env.tailscale.unattended === true;
            const svcMode = env.tailscale.serviceStartMode || "Unknown";
            const svcLabel =
              svcMode === "DelayedAuto"
                ? t("status.svc_delayed_auto")
                : svcMode === "Auto"
                ? t("status.svc_auto")
                : svcMode === "Manual"
                ? t("status.svc_manual")
                : svcMode === "Disabled"
                ? t("status.svc_disabled")
                : svcMode;
            const svcOk = svcMode === "DelayedAuto" || svcMode === "Auto";
            const wdOn = env.tailscale.bootWatchdogInstalled === true;
            return `
              <div class="guide-box" style="display:flex;flex-direction:column;gap:8px">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
                  <strong>${escapeHtml(t("wizard.step1.unattended_title"))}</strong>
                  <div style="display:flex;gap:6px;flex-wrap:wrap">
                    <span class="badge ${unatOn ? "badge-ok" : "badge-warn"}">${escapeHtml(
                      unatOn ? t("status.unattended_on") : t("status.unattended_off")
                    )}</span>
                    <span class="badge ${svcOk ? "badge-ok" : "badge-warn"}">${escapeHtml(svcLabel)}</span>
                    <span class="badge ${wdOn ? "badge-ok" : "badge-muted"}">${escapeHtml(
                      wdOn ? t("status.watchdog_on") : t("status.watchdog_off")
                    )}</span>
                  </div>
                </div>
                <p style="margin:0">${escapeHtml(t("wizard.step1.unattended_desc"))}</p>
                <label class="check-row" style="margin:0;font-size:12.5px">
                  <input type="checkbox" id="wiz-ts-delayed-auto" ${state.wizardDelayedAuto ? "checked" : ""} />
                  <span>${escapeHtml(t("wizard.step1.unattended_opt_delayed"))}</span>
                </label>
                <label class="check-row" style="margin:0;font-size:12.5px">
                  <input type="checkbox" id="wiz-ts-watchdog" ${state.wizardBootWatchdog ? "checked" : ""} />
                  <span>${escapeHtml(t("wizard.step1.unattended_opt_watchdog"))}</span>
                </label>
                <div class="toolbar">
                  <button class="btn ${!unatOn || !svcOk || !wdOn ? "btn-primary" : ""} btn-sm" data-action="unattended-ts" ${state.busy ? "disabled" : ""}>${btnContent(
                    state.activeAction === "unattended-ts",
                    t("wizard.step1.btn_unattended_apply")
                  )}</button>
                  ${
                    unatOn
                      ? `<button class="btn btn-sm" data-action="disable-unattended-ts" ${state.busy ? "disabled" : ""}>${btnContent(
                          state.activeAction === "disable-unattended-ts",
                          t("wizard.step1.btn_unattended_disable")
                        )}</button>`
                      : ""
                  }
                </div>
              </div>
            `;
          })()
        : `<div class="toolbar"><button class="btn" data-action="unattended-ts" ${state.busy || !env.tailscale.installed ? "disabled" : ""}>${btnContent(state.activeAction === "unattended-ts", t("wizard.step1.btn_unattended"))}</button></div>`
    }
    ${tsHasUp ? `<p class="card-sub" style="margin:2px 0 0;color:var(--text-muted)">${escapeHtml(t("wizard.upgrade_restart_hint"))}</p>` : ""}
    <div class="runtime-pill" style="gap:10px">
      <span style="color:var(--text-muted);white-space:nowrap">${escapeHtml(t("wizard.step1.detected_path_label"))}</span>
      <span class="mono" style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(env.tailscale.binaryPath || t("wizard.step2.path_not_found"))}</span>
    </div>
    <p class="card-sub" style="margin:0;font-size:11.5px;color:var(--text-muted)">${escapeHtml(t("wizard.step1.default_dir_hint"))}</p>
  `;

  const step1Body = isSelfHostedStep
    ? `
      <div class="guide-box" style="display:flex;flex-direction:column;gap:10px">
        <div class="form-grid">
          <div class="field">
            <label>${escapeHtml(t("wizard.step3.id_server"))}</label>
            <input id="wiz-id-server" type="text" value="${escapeHtml(state.wizardIdServer)}" placeholder="id.example.com" />
          </div>
          <div class="field">
            <label>${escapeHtml(t("wizard.step3.relay_server"))}</label>
            <input id="wiz-relay-server" type="text" value="${escapeHtml(state.wizardRelayServer)}" placeholder="relay.example.com" />
          </div>
          <div class="field">
            <label>${escapeHtml(t("wizard.step3.api_server"))}</label>
            <input id="wiz-api-server" type="text" value="${escapeHtml(state.wizardApiServer)}" placeholder="https://api.example.com" />
          </div>
          <div class="field">
            <label>${escapeHtml(t("wizard.step3.key"))}</label>
            <input id="wiz-key" type="text" value="${escapeHtml(state.wizardKey)}" placeholder="Public Key" />
          </div>
        </div>
        ${
          !state.wizardKey.trim()
            ? `<div class="banner banner-warn" style="padding:7px 11px;font-size:12px"><span>${escapeHtml(t("wizard.step1.self_hosted_key_warn"))}</span></div>`
            : ""
        }
        <div class="toolbar">
          <button type="button" class="btn btn-primary" data-action="deploy-rd-server" ${state.busy ? "disabled" : ""}>${btnContent(state.activeAction === "deploy-rd-server", t("wizard.step1.btn_apply_server"))}</button>
        </div>
      </div>
      <details class="adv-dl-details">
        <summary>${escapeHtml(t("wizard.step1.ts_optional_toggle"))}</summary>
        <div style="display:flex;flex-direction:column;gap:10px;margin-top:10px">${tsControlsHtml}</div>
      </details>
    `
    : isPreserveStep
    ? `
      <div class="runtime-pill">
        <span>${escapeHtml(t("status.tailscale"))}: <strong class="mono">${escapeHtml(env.tailscale.localIp ?? t("status.offline"))}</strong></span>
        <span>${escapeHtml(t("status.self_hosted_node"))}: <strong class="mono">${escapeHtml(detectedServer || t("status.self_hosted_unset"))}</strong></span>
      </div>
    `
    : `
      ${tsControlsHtml}
      ${
        sc.hasSelfHosted
          ? `<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding-top:4px">
               <label class="check-row" style="margin:0">
                 <input type="checkbox" id="wiz-clear-self-hosted" ${state.wizardClearSelfHosted ? "checked" : ""} />
                 <span>${escapeHtml(t("wizard.step1.clear_self_hosted_chk"))}</span>
               </label>
               <button type="button" class="btn btn-sm" data-action="deploy-rd-server" ${state.busy ? "disabled" : ""}>${btnContent(state.activeAction === "deploy-rd-server", t("wizard.step1.btn_apply_server"))}</button>
             </div>`
          : ""
      }
    `;

  const detectedRdPath = env.rustdesk.binaryPath || state.config.customRustdeskPath || "";

  return `
    <div class="page-header">
      <h1 class="page-title">${escapeHtml(t("wizard.title"))}</h1>
      <button class="btn" data-action="refresh" ${state.busy || state.refreshing ? "disabled" : ""}>${btnContent(state.refreshing, t("wizard.step4.btn_recheck"))}</button>
    </div>
    ${linuxNote}

    <div class="panel-card">
      <div class="panel-head">
        <h2 class="panel-title">${escapeHtml(t("wizard.step1.net_title"))}</h2>
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
          ${tsCurVer ? `<span class="badge badge-muted mono">TS v${escapeHtml(tsCurVer)}</span>` : ""}
          ${tsHasUp ? `<span class="badge badge-warn">${escapeHtml(t("wizard.badge_update_avail", { version: tsCu!.latestVersion! }))}</span>` : ""}
          ${
            isSelfHostedStep
              ? `<span class="badge ${hbbsReady ? "badge-ok" : sc.hasSelfHosted ? "badge-warn" : "badge-err"}">${escapeHtml(
                  hbbsReady
                    ? t("status.self_hosted_ready")
                    : sc.hasSelfHosted
                    ? t("status.self_hosted_no_key")
                    : t("status.self_hosted_unset")
                )}</span>`
              : renderTailscaleBadge(env, true)
          }
        </div>
      </div>
      <div class="radio-group" style="display:flex;flex-wrap:wrap;gap:14px">
        <label class="check-row" style="margin:0">
          <input type="radio" name="wiz-net-mode" value="tailscale" ${state.wizardNetMode === "tailscale" ? "checked" : ""} />
          <span>${escapeHtml(t("wizard.step1.mode_tailscale"))}</span>
        </label>
        <label class="check-row" style="margin:0">
          <input type="radio" name="wiz-net-mode" value="selfHosted" ${state.wizardNetMode === "selfHosted" ? "checked" : ""} />
          <span>${escapeHtml(t("wizard.step1.mode_self_hosted"))}</span>
        </label>
        <label class="check-row" style="margin:0">
          <input type="radio" name="wiz-net-mode" value="preserve" ${state.wizardNetMode === "preserve" ? "checked" : ""} />
          <span>${escapeHtml(t("wizard.step1.mode_preserve"))}</span>
        </label>
      </div>
      ${step1Body}
    </div>

    <div class="panel-card">
      <div class="panel-head">
        <h2 class="panel-title">${escapeHtml(t("wizard.step2.title_merged"))}</h2>
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
          ${rdCurVer ? `<span class="badge badge-muted mono">v${escapeHtml(rdCurVer)}</span>` : ""}
          ${rdHasUp ? `<span class="badge badge-warn">${escapeHtml(t("wizard.badge_update_avail", { version: rdCu!.latestVersion! }))}</span>` : ""}
          ${
            rdOk
              ? `<span class="badge badge-ok">${escapeHtml(t("status.running"))}</span>`
              : env.rustdesk.installed
              ? `<span class="badge badge-warn">${escapeHtml(t("status.stopped"))}</span>`
              : `<span class="badge badge-err">${escapeHtml(t("status.not_installed"))}</span>`
          }
        </div>
      </div>
      <div class="toolbar">
        <button class="btn ${!env.rustdesk.installed || rdHasUp ? "btn-primary" : ""}" data-action="install-rd" ${state.busy ? "disabled" : ""}>${btnContent(
          state.activeAction === "install-rd",
          rdHasUp
            ? t("wizard.step2.btn_upgrade", { version: rdCu!.latestVersion! })
            : t("wizard.step2.btn_install")
        )}</button>
        <button class="btn" data-action="restart-rustdesk" ${state.busy || !env.rustdesk.installed ? "disabled" : ""}>${btnContent(state.activeAction === "restart-rustdesk", t("wizard.step2.btn_restart"))}</button>
        <button class="btn" data-action="open-rd" ${!env.rustdesk.installed ? "disabled" : ""}>${escapeHtml(t("wizard.step2.btn_open_rustdesk"))}</button>
      </div>
      ${rdHasUp ? `<p class="card-sub" style="margin:2px 0 0;color:var(--text-muted)">${escapeHtml(t("wizard.upgrade_restart_hint"))}</p>` : ""}

      <div class="runtime-pill" style="gap:10px">
        <span style="color:var(--text-muted);white-space:nowrap">${escapeHtml(t("wizard.step2.detected_path_label"))}</span>
        <span class="mono" style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(detectedRdPath || t("wizard.step2.path_not_found"))}</span>
        <button type="button" class="btn btn-sm" data-action="toggle-wiz-rd-path">${escapeHtml(t("wizard.step2.btn_custom_path"))}</button>
      </div>
      <p class="card-sub" style="margin:0;font-size:11.5px;color:var(--text-muted)">${escapeHtml(t("wizard.step2.default_dir_hint"))}</p>
      ${
        state.wizardShowRdPathEdit
          ? `<div class="input-with-actions" style="max-width:560px">
               <input id="wiz-rd-custom-path" class="mono" type="text" placeholder="${escapeHtml(t("settings.custom_rustdesk_placeholder"))}" value="${escapeHtml(state.wizardRdPathDraft)}" />
               <button type="button" class="btn btn-sm btn-primary" data-action="save-wiz-rd-path">${escapeHtml(t("term.btn_save"))}</button>
               <button type="button" class="btn btn-sm" data-action="reset-wiz-rd-path">${escapeHtml(t("wizard.step2.btn_reset_path"))}</button>
             </div>`
          : ""
      }

      <div class="guide-box" style="display:flex;flex-direction:column;gap:8px">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
          <strong>${escapeHtml(t("wizard.step3.security_title"))}</strong>
          <span class="badge ${env.rustdesk.hasPermanentPassword ? "badge-ok" : "badge-warn"}">${escapeHtml(env.rustdesk.hasPermanentPassword ? t("wizard.step3.pwd_set") : t("wizard.step3.pwd_missing"))}</span>
        </div>
        <div class="form-grid">
          <div class="field">
            <label for="wiz-permanent-pwd">${escapeHtml(t("wizard.step3.pwd_label"))}</label>
            <input id="wiz-permanent-pwd" type="password" autocomplete="new-password" value="${escapeHtml(state.wizardPermanentPassword)}" placeholder="${escapeHtml(t("wizard.step3.pwd_placeholder"))}" />
            <div id="wiz-pwd-rule-hint" class="card-sub" style="font-size:11.5px;margin-top:4px;color:${
              state.wizardPermanentPassword.length === 0
                ? "var(--text-muted)"
                : validatePermanentPassword(state.wizardPermanentPassword)
                ? "var(--ok)"
                : "var(--err)"
            }">${escapeHtml(
              state.wizardPermanentPassword.length > 0 && validatePermanentPassword(state.wizardPermanentPassword)
                ? t("wizard.step3.pwd_valid")
                : t("wizard.step3.pwd_rules")
            )}</div>
          </div>
          <div class="field">
            <label for="wiz-verify-method">${escapeHtml(t("wizard.step3.verify_label"))}</label>
            <select id="wiz-verify-method" style="${
              !env.rustdesk.hasPermanentPassword
                ? "border-color:var(--warn);background:color-mix(in srgb, var(--warn) 8%, transparent)"
                : ""
            }">
              <option value="" ${state.wizardVerificationMethod === "" ? "selected" : ""}>${escapeHtml(t("wizard.step3.verify_keep"))}</option>
              <option value="use-both-passwords" ${state.wizardVerificationMethod === "use-both-passwords" ? "selected" : ""}>${escapeHtml(t("wizard.step3.verify_both"))}</option>
              <option value="use-permanent-password" ${state.wizardVerificationMethod === "use-permanent-password" ? "selected" : ""}>${escapeHtml(t("wizard.step3.verify_permanent"))}</option>
            </select>
            ${
              !env.rustdesk.hasPermanentPassword
                ? `<div class="card-sub" style="font-size:11.5px;margin-top:4px;color:var(--warn)">${escapeHtml(t("wizard.step3.verify_warn_hint"))}</div>`
                : ""
            }
          </div>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
          <label class="check-row" style="margin:0">
            <input type="checkbox" id="wiz-allow-remote-cfg" ${state.wizardAllowRemoteCfg ? "checked" : ""} />
            <span>${escapeHtml(t("wizard.step3.allow_remote_cfg"))}</span>
          </label>
          <button type="button" class="btn btn-sm btn-primary" data-action="deploy-rd-security" ${state.busy ? "disabled" : ""}>${btnContent(state.activeAction === "deploy-rd-security", t("wizard.step2.btn_apply_security"))}</button>
        </div>
      </div>
    </div>

    <div class="panel-card">
      <div class="panel-head">
        <h2 class="panel-title">${escapeHtml(t("wizard.step3.title"))}</h2>
        ${step3Badge}
      </div>
      ${
        isSelfHostedStep
          ? `<div class="banner banner-info" style="font-size:12px"><span>${escapeHtml(t("wizard.step3.self_hosted_banner"))}</span></div>
             <label class="check-row">
               <input type="checkbox" id="wiz-disable-broad" ${state.wizardDisableBroadFw ? "checked" : ""} />
               <span>${escapeHtml(t("wizard.step3.disable_broad_fw"))}</span>
             </label>
             <details class="adv-dl-details">
               <summary>${escapeHtml(t("wizard.step3.self_hosted_direct_toggle"))}</summary>
               <div style="display:flex;flex-direction:column;gap:8px;margin-top:10px">
                 <label class="check-row" style="margin:0">
                   <input type="checkbox" id="wiz-enable-direct" ${state.wizardEnableDirect ? "checked" : ""} />
                   <span>${escapeHtml(t("wizard.step3.enable_direct_ip"))}</span>
                 </label>
                 <div class="field" style="max-width:200px">
                   <label for="wiz-port">${escapeHtml(t("wizard.step3.port_label"))}</label>
                   <input id="wiz-port" type="number" min="1" max="65535" value="${state.wizardPort}" />
                 </div>
                 <label class="check-row" style="margin:0">
                   <input type="checkbox" id="wiz-strict-fw" ${state.wizardStrictFw ? "checked" : ""} />
                   <span>${escapeHtml(t("wizard.step3.strict_fw"))}</span>
                 </label>
               </div>
             </details>`
          : `<label class="check-row">
               <input type="checkbox" id="wiz-enable-direct" ${state.wizardEnableDirect ? "checked" : ""} />
               <span>${escapeHtml(t("wizard.step3.enable_direct_ip"))}</span>
             </label>
             <div class="field" style="max-width:200px">
               <label for="wiz-port">${escapeHtml(t("wizard.step3.port_label"))}</label>
               <input id="wiz-port" type="number" min="1" max="65535" value="${state.wizardPort}" />
             </div>
             <label class="check-row">
               <input type="checkbox" id="wiz-strict-fw" ${state.wizardStrictFw ? "checked" : ""} />
               <span>${escapeHtml(t("wizard.step3.strict_fw"))}</span>
             </label>
             <label class="check-row">
               <input type="checkbox" id="wiz-disable-broad" ${state.wizardDisableBroadFw ? "checked" : ""} />
               <span>${escapeHtml(t("wizard.step3.disable_broad_fw"))}</span>
             </label>`
      }

      <div class="toolbar">
        <button class="btn btn-primary" data-action="deploy-rd" ${state.busy ? "disabled" : ""}>${btnContent(state.activeAction === "deploy-rd", t("wizard.step3.btn_apply"))}</button>
      </div>
    </div>

    <div class="panel-card">
      <div class="panel-head">
        <h2 class="panel-title">${escapeHtml(t("wizard.step4.title"))}</h2>
      </div>
      <div class="checklist">
        <div class="check-item">
          <span>${escapeHtml(isSelfHostedStep ? t("wizard.step4.check_hbbs") : t("wizard.step4.check_ts"))}</span>
          <span class="badge ${isSelfHostedStep ? (hbbsReady ? "badge-ok" : "badge-warn") : tsOk ? "badge-ok" : "badge-warn"}">${escapeHtml(
            isSelfHostedStep
              ? hbbsReady
                ? t("status.ready")
                : sc.hasSelfHosted
                ? t("status.self_hosted_no_key")
                : t("status.self_hosted_unset")
              : tsOk
              ? t("status.ready")
              : t("status.needs_login")
          )}</span>
        </div>
        <div class="check-item">
          <span>${escapeHtml(t("wizard.step4.check_rd"))}</span>
          <span class="badge ${rdOk ? "badge-ok" : "badge-warn"}">${escapeHtml(rdOk ? t("status.running") : t("status.stopped"))}</span>
        </div>
        <div class="check-item">
          <span>${escapeHtml(t("wizard.step4.check_port"))}</span>
          <span class="badge ${portOk ? "badge-ok" : "badge-warn"}">${escapeHtml(
            isSelfHostedStep && !env.rustdesk.directIpEnabled
              ? t("wizard.step4.direct_off_safe")
              : portOk
              ? `${t("status.listening")} (${env.rustdesk.directAccessPort ?? ""})`
              : t("status.not_listening")
          )}</span>
        </div>
        <div class="check-item">
          <span>${escapeHtml(t("wizard.step4.check_fw"))}</span>
          <span class="badge ${fw.badgeClass}">${escapeHtml(fw.label)}</span>
        </div>
        <div class="check-item">
          <span>${escapeHtml(t("wizard.step4.check_pwd"))}</span>
          <span class="badge ${env.rustdesk.hasPermanentPassword ? "badge-ok" : "badge-warn"}">${escapeHtml(env.rustdesk.hasPermanentPassword ? t("status.configured") : t("status.not_configured"))}</span>
        </div>
        <div class="check-item">
          <span>${escapeHtml(t("wizard.step4.check_power"))}</span>
          <span class="badge ${env.power.warning ? "badge-warn" : "badge-ok"}">${escapeHtml(env.power.warning ?? t("wizard.step4.power_ok"))}</span>
        </div>
        ${
          env.os === "windows" && !isSelfHostedStep && env.tailscale.installed
            ? (() => {
                const unatOk =
                  env.tailscale.unattended === true &&
                  (env.tailscale.serviceStartMode === "DelayedAuto" ||
                    env.tailscale.serviceStartMode === "Auto");
                const unatLabel =
                  env.tailscale.unattended === true
                    ? `${t("status.unattended_on")} · ${env.tailscale.serviceStartMode || "Auto"}`
                    : t("status.unattended_off");
                return `<div class="check-item">
                  <span>${escapeHtml(t("wizard.step4.check_unattended"))}</span>
                  <span class="badge ${unatOk ? "badge-ok" : "badge-warn"}">${escapeHtml(unatLabel)}</span>
                </div>`;
              })()
            : ""
        }
        ${
          !isSelfHostedStep && env.tailscale.loggedIn
            ? (() => {
                const expRaw = env.tailscale.selfKeyExpiry;
                let expBadge = "badge-ok";
                let expText = t("status.key_never_expires");
                if (expRaw) {
                  const expMs = Date.parse(expRaw);
                  const dateShort = expRaw.slice(0, 10);
                  if (!Number.isNaN(expMs) && expMs - Date.now() < 14 * 24 * 3600 * 1000) {
                    expBadge = "badge-warn";
                    expText = t("status.key_expiring_soon", { date: dateShort });
                  } else {
                    expText = t("status.key_valid", { date: dateShort });
                  }
                }
                return `<div class="check-item">
                  <span>${escapeHtml(t("wizard.step4.check_key_expiry"))}</span>
                  <span class="badge ${expBadge}">${escapeHtml(expText)}</span>
                </div>`;
              })()
            : ""
        }
      </div>
      <div class="toolbar">
        <button class="btn" data-action="open-power">${escapeHtml(t("wizard.step4.btn_power_settings"))}</button>
        <button class="btn btn-primary" data-nav="dashboard">${escapeHtml(t("wizard.step4.btn_finish"))}</button>
      </div>
    </div>
  `;
}

function renderProxyRulePanel(clientId: string, diag: ClashBypassSnippets): string {
  if (clientId === "clash_verge") {
    const jsCode =
      state.diagJsMode === "merge" ? diag.jsMergeSnippet : diag.jsOverrideSnippet;
    return `
      <div class="panel-head">
        <strong>${escapeHtml(t("diag.clash_js_title"))}</strong>
        <div class="toolbar">
          <button class="btn btn-sm ${state.diagJsMode === "new" ? "btn-primary" : ""}" data-js-mode="new">${escapeHtml(t("diag.js_mode_new"))}</button>
          <button class="btn btn-sm ${state.diagJsMode === "merge" ? "btn-primary" : ""}" data-js-mode="merge">${escapeHtml(t("diag.js_mode_merge"))}</button>
          <button class="btn btn-sm btn-primary" data-copy-snippet="js">${escapeHtml(t("diag.btn_copy"))}</button>
        </div>
      </div>
      <div class="guide-box">
        <p>${escapeHtml(t("diag.clash_guide_1"))}</p>
        <p>${escapeHtml(t("diag.clash_guide_2"))}</p>
        <p>${escapeHtml(t("diag.clash_guide_3"))}</p>
      </div>
      <pre class="code-block">${escapeHtml(jsCode)}</pre>
    `;
  }
  if (clientId === "v2rayn") {
    return `
      <div class="panel-head">
        <strong>${escapeHtml(t("diag.v2rayn_title"))}</strong>
        <button class="btn btn-sm btn-primary" data-copy-snippet="v2rayn">${escapeHtml(t("diag.btn_copy"))}</button>
      </div>
      <div class="guide-box">
        <p>${escapeHtml(t("diag.v2rayn_guide_1"))}</p>
        <p>${escapeHtml(t("diag.v2rayn_guide_2"))}</p>
        <p>${escapeHtml(t("diag.v2rayn_guide_3"))}</p>
      </div>
      <pre class="code-block">${escapeHtml(diag.v2raynSnippet)}</pre>
    `;
  }
  if (clientId === "singbox") {
    return `
      <div class="panel-head">
        <strong>${escapeHtml(t("diag.singbox_title"))}</strong>
        <button class="btn btn-sm btn-primary" data-copy-snippet="singbox">${escapeHtml(t("diag.btn_copy"))}</button>
      </div>
      <div class="guide-box">
        <p>${escapeHtml(t("diag.singbox_guide_1"))}</p>
        <p>${escapeHtml(t("diag.singbox_guide_2"))}</p>
        <p>${escapeHtml(t("diag.singbox_guide_3"))}</p>
      </div>
      <pre class="code-block">${escapeHtml(diag.singboxSnippet)}</pre>
    `;
  }
  return `
    <div class="panel-head">
      <strong>${escapeHtml(t("diag.clash_yaml_title"))}</strong>
      <button class="btn btn-sm btn-primary" data-copy-snippet="yaml">${escapeHtml(t("diag.btn_copy"))}</button>
    </div>
    <div class="guide-box">
      <p>${escapeHtml(t("diag.yaml_guide_1"))}</p>
      <p>${escapeHtml(t("diag.yaml_guide_2"))}</p>
      <p>${escapeHtml(t("diag.yaml_guide_3"))}</p>
    </div>
    <pre class="code-block">${escapeHtml(diag.yamlSnippet)}</pre>
  `;
}

function renderDiagPortPill(label: string, host: string, port: number, fallbackOpen?: boolean): string {
  const detail = state.endpointLatencyMap[`${host}:${port}`];
  const open = detail ? detail.open : fallbackOpen;
  if (open === true) {
    const msText = detail?.latencyMs != null ? ` ${detail.latencyMs}ms` : "";
    return `<span class="diag-port-pill open mono">${escapeHtml(label)}:${port}${escapeHtml(msText)} ✓</span>`;
  }
  if (open === false) {
    return `<span class="diag-port-pill closed mono">${escapeHtml(label)}:${port} ✕</span>`;
  }
  return `<span class="diag-port-pill mono">${escapeHtml(label)}:${port} —</span>`;
}

function renderDiagnostics(env: EnvOverview): string {
  const diag = state.diagnostics;
  const onlinePeers = env.tailscale.peers.filter((p) => p.online);
  const peerKeySet = new Set(onlinePeers.map((p) => p.hostname));

  interface DiagHostCard {
    hostKey: string;
    displayName: string;
    os: string;
    peer?: PeerInfo;
    netGroups: Array<{ host: string; ports: Array<{ proto: string; port: number }> }>;
  }

  const hostCards: DiagHostCard[] = [];
  for (const p of onlinePeers) {
    const linked = state.vault.sessions.filter(
      (s) =>
        !isTailscaleIpAddr(s.host) &&
        (s.linkedHost === p.hostname || s.hostname === p.hostname)
    );
    const netMap = new Map<string, Array<{ proto: string; port: number }>>();
    for (const s of linked) {
      const h = (s.host || "").trim();
      if (!h || !s.port) continue;
      const list = netMap.get(h) ?? [];
      const proto = s.protocol === "direct" ? "RD" : s.protocol.toUpperCase();
      if (!list.some((x) => x.proto === proto && x.port === s.port)) {
        list.push({ proto, port: s.port });
      }
      netMap.set(h, list);
    }
    hostCards.push({
      hostKey: p.hostname,
      displayName: getHostDisplayName(p.hostname, p.hostname),
      os: p.os || "",
      peer: p,
      netGroups: Array.from(netMap.entries()).map(([host, ports]) => ({ host, ports })),
    });
  }

  const customMap = new Map<string, DiagHostCard>();
  for (const s of state.vault.sessions) {
    if (!s.isCustomHost) continue;
    if (s.linkedHost && peerKeySet.has(s.linkedHost)) continue;
    const h = (s.host || "").trim();
    if (!h || !s.port) continue;
    const hk = s.linkedHost || s.hostname || h;
    if (peerKeySet.has(hk)) continue;
    let card = customMap.get(hk);
    if (!card) {
      card = {
        hostKey: hk,
        displayName: getHostDisplayName(hk, s.hostname || s.label || h),
        os: "",
        netGroups: [],
      };
      customMap.set(hk, card);
    }
    let grp = card.netGroups.find((g) => g.host === h);
    if (!grp) {
      grp = { host: h, ports: [] };
      card.netGroups.push(grp);
    }
    const proto = s.protocol === "direct" ? "RD" : s.protocol.toUpperCase();
    if (!grp.ports.some((x) => x.proto === proto && x.port === s.port)) {
      grp.ports.push({ proto, port: s.port });
    }
  }
  for (const c of customMap.values()) hostCards.push(c);

  const peerRows =
    hostCards.length === 0
      ? `<div style="color:var(--text-muted);font-size:13px">${escapeHtml(t("diag.no_hosts"))}</div>`
      : `<div class="diag-host-list">
          ${hostCards
            .map((hc) => {
              const p = hc.peer;
              const isBusy = !!state.retestingHosts[hc.hostKey] || (p ? !!state.pingingIps[p.tailscaleIp] : false);

              let bestMs: number | null = null;
              let bestVia = "";
              if (p) {
                const ping = state.pingMap[p.tailscaleIp];
                if (ping?.reachable && ping.latencyMs != null) {
                  const ms = Math.round(ping.latencyMs);
                  bestMs = ms;
                  bestVia = ping.mode === "direct" ? "TS P2P" : "TS DERP";
                }
              }
              for (const ng of hc.netGroups) {
                for (const pt of ng.ports) {
                  const d = state.endpointLatencyMap[`${ng.host}:${pt.port}`];
                  if (d?.open && d.latencyMs != null && (bestMs === null || d.latencyMs < bestMs)) {
                    bestMs = d.latencyMs;
                    bestVia = "NET";
                  }
                }
              }

              const fastestBadge =
                bestMs !== null
                  ? `<span class="badge badge-ok mono" style="font-size:11px">${escapeHtml(t("diag.fastest_badge", { ms: bestMs, via: bestVia }))}</span>`
                  : "";

              const tsStrip = p
                ? (() => {
                    const rdP = state.config.peerPorts[p.hostname] ?? p.effectivePort ?? state.config.defaultPort;
                    const rdpP = state.config.peerRdpPorts?.[p.hostname] ?? 3389;
                    const sshP = state.config.peerSshPorts?.[p.hostname] ?? 22;
                    const probe = state.probeMap[p.tailscaleIp];
                    return `
                      <div class="diag-chan-row">
                        <span class="badge badge-muted mono diag-chan-tag">${escapeHtml(t("diag.channel_ts"))}</span>
                        <span class="mono diag-chan-addr">${escapeHtml(p.tailscaleIp)}${p.ipv6 ? ` <span style="opacity:0.65">${escapeHtml(p.ipv6)}</span>` : ""}</span>
                        ${renderRouteBadge(p)}
                        <div class="diag-port-pills">
                          ${renderDiagPortPill("RD", p.tailscaleIp, rdP, probe?.rustdeskOpen)}
                          ${renderDiagPortPill("SSH", p.tailscaleIp, sshP, probe?.sshOpen)}
                          ${renderDiagPortPill("RDP", p.tailscaleIp, rdpP, probe?.rdpOpen)}
                        </div>
                      </div>
                    `;
                  })()
                : "";

              const netStrips = hc.netGroups
                .map(
                  (ng) => `
                  <div class="diag-chan-row">
                    <span class="badge badge-muted mono diag-chan-tag">${escapeHtml(t("diag.channel_net"))}</span>
                    <span class="mono diag-chan-addr">${escapeHtml(ng.host)}</span>
                    <div class="diag-port-pills">
                      ${ng.ports.map((pt) => renderDiagPortPill(pt.proto, ng.host, pt.port)).join("")}
                    </div>
                  </div>
                `
                )
                .join("");

              return `
                <div class="diag-host-card">
                  <div class="diag-host-head">
                    <div class="toolbar" style="gap:8px;flex-wrap:wrap">
                      <span class="status-dot ${p ? "online" : ""}" style="${p ? "" : "background:var(--primary)"}"></span>
                      <strong>${escapeHtml(hc.displayName)}</strong>
                      ${hc.os ? `<span class="badge badge-muted" style="font-size:10.5px">${escapeHtml(hc.os)}</span>` : ""}
                      ${fastestBadge}
                    </div>
                    <button class="btn btn-sm" data-diag-retest-host="${escapeHtml(hc.hostKey)}" ${isBusy ? "disabled" : ""}>${btnContent(isBusy, t("diag.retest_host"))}</button>
                  </div>
                  ${tsStrip}
                  ${netStrips}
                </div>
              `;
            })
            .join("")}
         </div>`;

  const clients: DetectedProxyClient[] = diag?.detectedClients ?? [];
  let proxyHeaderRight = "";
  let proxyBody = "";

  if (state.diagLoading && clients.length === 0) {
    proxyHeaderRight = `<span class="badge badge-muted" style="display:inline-flex;align-items:center;gap:6px"><span class="spinner"></span><span>${escapeHtml(t("diag.scanning"))}</span></span>`;
  } else if (clients.length > 0) {
    const activeId = state.selectedProxyId ?? clients[0].id;
    proxyHeaderRight = `
      <div class="proxy-bubbles">
        ${clients
          .map((c) => {
            const isActive = c.id === activeId;
            const statusText =
              c.status === "running" ? t("diag.proxy_running") : t("diag.proxy_installed");
            const namesTip = c.matchedNames.join(", ");
            return `<button class="proxy-bubble ${c.status} ${isActive ? "active" : ""}" data-proxy-id="${escapeHtml(c.id)}" title="${escapeHtml(namesTip)}">
              <span>${escapeHtml(c.label)}</span>
              <span style="opacity:0.75;font-size:11px">${escapeHtml(statusText)}</span>
            </button>`;
          })
          .join("")}
      </div>
    `;
    if (diag) {
      proxyBody = renderProxyRulePanel(activeId, diag);
    }
  } else {
    proxyHeaderRight = `
      <div class="toolbar">
        <span class="badge badge-muted">${escapeHtml(t("diag.proxy_none"))}</span>
        <button class="btn btn-sm" data-action="toggle-generic-rules">${escapeHtml(state.showGenericRules ? t("diag.hide_generic") : t("diag.show_generic"))}</button>
      </div>
    `;
    if (state.showGenericRules && diag) {
      const fallbackId = state.selectedProxyId ?? "clash_verge";
      proxyBody = `
        <div class="proxy-bubbles">
          ${[
            { id: "clash_verge", label: "Clash Verge / Mihomo" },
            { id: "clash_yaml", label: "Clash YAML" },
            { id: "v2rayn", label: "v2rayN" },
            { id: "singbox", label: "sing-box" },
          ]
            .map(
              (item) =>
                `<button class="proxy-bubble ${fallbackId === item.id ? "active" : ""}" data-proxy-id="${item.id}">${item.label}</button>`
            )
            .join("")}
        </div>
        ${renderProxyRulePanel(fallbackId, diag)}
      `;
    }
  }

function renderNetcheckCard(): string {
  const nc = state.netcheck;
  const loading = state.netcheckLoading;
  let body = "";
  if (loading && !nc) {
    body = `<div class="muted-note" style="display:inline-flex;align-items:center;gap:6px"><span class="spinner"></span><span>${escapeHtml(t("diag.netcheck_loading"))}</span></div>`;
  } else if (!nc) {
    body = `<div class="muted-note">${escapeHtml(t("diag.netcheck_unavailable"))}</div>`;
  } else if (!nc.available) {
    body = `<span class="badge badge-err">${escapeHtml(nc.error || t("diag.netcheck_unavailable"))}</span>`;
  } else {
    const natBadge =
      nc.mappingVariesByDestIp === false
        ? `<span class="badge badge-ok">${escapeHtml(t("diag.netcheck_nat_easy"))}</span>`
        : nc.mappingVariesByDestIp === true
        ? `<span class="badge badge-warn">${escapeHtml(t("diag.netcheck_nat_hard"))}</span>`
        : `<span class="badge badge-muted">${escapeHtml(t("diag.netcheck_nat_unknown"))}</span>`;
    const portMapOn = nc.upnp || nc.pmp || nc.pcp;
    const derpText = nc.preferredDerpCode
      ? `${nc.preferredDerpCode.toUpperCase()}${nc.preferredDerpMs != null ? ` ${nc.preferredDerpMs}ms` : ""}`
      : "-";
    const tipsHtml = nc.tipCodes
      .map((code) => {
        const isGood = code === "p2p_optimal";
        return `<li class="netcheck-tip ${isGood ? "ok" : ""}">${escapeHtml(t(`diag.tip.${code}`))}</li>`;
      })
      .join("");
    body = `
      <div class="netcheck-grid">
        <span class="badge ${nc.udp ? "badge-ok" : "badge-err"}">${escapeHtml(t("diag.netcheck_udp"))}: ${nc.udp ? "✓" : "✕"}</span>
        <span class="badge ${nc.ipv4 ? "badge-ok" : "badge-muted"}">${escapeHtml(t("diag.netcheck_ipv4"))}: ${nc.ipv4 ? "✓" : "—"}</span>
        <span class="badge ${nc.ipv6 ? "badge-ok" : "badge-warn"}">${escapeHtml(t("diag.netcheck_ipv6"))}: ${nc.ipv6 ? "✓" : "—"}</span>
        ${natBadge}
        <span class="badge ${portMapOn ? "badge-ok" : "badge-muted"}">${escapeHtml(t("diag.netcheck_portmap"))}: ${portMapOn ? "✓" : "—"}</span>
        <span class="badge badge-muted">${escapeHtml(t("diag.netcheck_derp"))}: <strong class="mono">${escapeHtml(derpText)}</strong></span>
      </div>
      ${tipsHtml ? `<ul class="netcheck-tips">${tipsHtml}</ul>` : ""}
    `;
  }
  return `
    <div class="panel-card">
      <div class="panel-head">
        <h2 class="panel-title">${escapeHtml(t("diag.netcheck_title"))}</h2>
        <button class="btn btn-sm" data-action="run-netcheck" ${loading ? "disabled" : ""}>${btnContent(loading, t("diag.netcheck_btn"))}</button>
      </div>
      ${body}
    </div>
  `;
}

function renderSelfHostedDiagCard(env: EnvOverview): string {
  const sc = env.rustdesk.serverConfig;
  if (!sc.hasSelfHosted && !isSelfHostedPrimary(env)) return "";
  const idTarget = parseHostAndDefaultPort(sc.customRendezvousServer || sc.rendezvousServer, 21116);
  const relayTarget = parseHostAndDefaultPort(sc.relayServer, 21117);
  if (!idTarget && !relayTarget) return "";
  const items: Array<{ label: string; host: string; port: number }> = [];
  if (idTarget) {
    items.push({ label: t("diag.hbbs_nat_port"), host: idTarget.host, port: 21115 });
    items.push({ label: t("diag.hbbs_id_port"), host: idTarget.host, port: idTarget.port });
  }
  if (relayTarget) {
    items.push({ label: t("diag.hbbr_relay_port"), host: relayTarget.host, port: relayTarget.port });
  } else if (idTarget) {
    items.push({ label: t("diag.hbbr_relay_port"), host: idTarget.host, port: 21117 });
  }
  const gridHtml = items
    .map((it) => {
      const k = `${it.host}:${it.port}`;
      const res = state.hbbsProbeMap[k];
      const badge = !res
        ? `<span class="badge badge-muted">...</span>`
        : res.open
        ? `<span class="badge badge-ok mono">${res.latencyMs ?? "?"} ms</span>`
        : `<span class="badge badge-err">×</span>`;
      return `<div class="hbbs-probe-item">
        <div>
          <strong>${escapeHtml(it.label)}</strong>
          <div class="mono" style="color:var(--text-muted);font-size:11px">${escapeHtml(k)}</div>
        </div>
        ${badge}
      </div>`;
    })
    .join("");
  return `
    <div class="panel-card">
      <div class="panel-head">
        <h2 class="panel-title">${escapeHtml(t("diag.hbbs_title"))}</h2>
        <button class="btn btn-sm" data-action="retest-hbbs" ${state.hbbsProbing ? "disabled" : ""}>${btnContent(state.hbbsProbing, t("diag.hbbs_btn_retest"))}</button>
      </div>
      <div class="hbbs-probe-grid">${gridHtml}</div>
    </div>
  `;
}

  return `
    <div class="page-header">
      <h1 class="page-title">${escapeHtml(t("diag.title"))}</h1>
      <button class="btn" data-action="refresh-diag" ${state.refreshing || state.diagLoading ? "disabled" : ""}>${btnContent(state.refreshing || state.diagLoading, t("diag.btn_refresh"))}</button>
    </div>

    ${renderSelfHostedDiagCard(env)}

    <div class="panel-card">
      <div class="panel-head">
        <h2 class="panel-title">${escapeHtml(t("diag.peers_title"))}</h2>
      </div>
      ${peerRows}
    </div>

    ${renderNetcheckCard()}

    <div class="panel-card">
      <div class="panel-head">
        <h2 class="panel-title">${escapeHtml(t("diag.proxy_title"))}</h2>
        ${proxyHeaderRight}
      </div>
      <label class="check-row" style="margin-bottom:10px;font-size:12.5px">
        <input type="checkbox" id="diag-include-custom-hosts" ${state.diagIncludeCustomHosts ? "checked" : ""} />
        <span>${escapeHtml(t("diag.include_custom_hosts"))}</span>
      </label>
      ${proxyBody}
    </div>

    ${renderDiagExportCard()}
  `;
}

function collectDiagPeerLinks(): DiagPeerLinkInput[] {
  const peers = state.overview?.tailscale.peers ?? [];
  return peers.map((p) => {
    const ping = state.pingMap[p.tailscaleIp];
    const probe = state.probeMap[p.tailscaleIp];
    return {
      hostname: p.hostname,
      tailscaleIp: p.tailscaleIp,
      pingMode: ping?.mode ?? null,
      pingEndpoint: ping?.endpoint ?? null,
      pingLatencyMs: ping?.latencyMs ?? null,
      rustdeskOpen: probe ? probe.rustdeskOpen : null,
      rdpOpen: probe ? probe.rdpOpen : null,
      sshOpen: probe ? probe.sshOpen : null,
    };
  });
}

async function generateDiagReport(): Promise<DiagnosticReportResult> {
  return invoke<DiagnosticReportResult>("generate_diagnostic_report", {
    sanitize: state.diagSanitize,
    peerPings: collectDiagPeerLinks(),
  });
}

function renderDiagExportCard(): string {
  const busy = state.diagReportBusy;
  const warnHtml = !state.diagSanitize
    ? `<div class="muted-note" style="color:var(--warn);font-size:12px">${escapeHtml(t("diag.report.sanitize_warn"))}</div>`
    : "";
  return `
    <div class="panel-card">
      <div class="panel-head">
        <h2 class="panel-title">${escapeHtml(t("diag.report.title"))}</h2>
        <span class="badge ${state.diagSanitize ? "badge-ok" : "badge-warn"}">${escapeHtml(
          state.diagSanitize ? t("diag.report.badge_sanitized") : t("diag.report.badge_unsanitized")
        )}</span>
      </div>
      <p class="panel-desc">${escapeHtml(t("diag.report.desc"))}</p>
      <label class="check-row" style="font-size:12.5px">
        <input type="checkbox" data-diag-sanitize ${state.diagSanitize ? "checked" : ""} />
        <span>${escapeHtml(t("diag.report.sanitize"))}</span>
      </label>
      ${warnHtml}
      <div class="toolbar">
        <button class="btn btn-primary btn-sm" data-action="diag-copy-report" ${busy ? "disabled" : ""}>${btnContent(
          busy,
          busy ? t("diag.report.generating") : t("diag.report.btn_copy")
        )}</button>
        <button class="btn btn-sm" data-action="diag-export-file" ${busy ? "disabled" : ""}>${escapeHtml(t("diag.report.btn_export"))}</button>
        <button class="btn btn-sm" data-action="diag-preview-report" ${busy ? "disabled" : ""}>${escapeHtml(t("diag.report.btn_preview"))}</button>
        <button class="btn btn-sm" data-open-url="https://github.com/yuzhoujun/RustDeskTailscale/issues/new/choose">${escapeHtml(t("diag.report.btn_issues"))}</button>
      </div>
    </div>
  `;
}

function renderDiagPreviewModal(): string {
  const rep = state.diagPreviewReport;
  if (!rep) return "";
  return `
    <div class="modal-backdrop" id="diag-preview-backdrop">
      <div class="modal-dialog" style="width:min(760px,calc(100vw - 32px))">
        <div class="modal-head">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <h3 class="modal-title">${escapeHtml(t("diag.report.preview_title"))}</h3>
            <span class="badge ${rep.sanitized ? "badge-ok" : "badge-warn"}">${escapeHtml(
              rep.sanitized ? t("diag.report.badge_sanitized") : t("diag.report.badge_unsanitized")
            )}</span>
            <span class="badge badge-muted">${escapeHtml(
              t("diag.report.meta_logs", { count: String(rep.logCount) })
            )}</span>
          </div>
          <button class="icon-btn" data-action="diag-close-preview">×</button>
        </div>
        <div class="modal-body">
          <pre class="diag-preview-pre">${escapeHtml(rep.markdown)}</pre>
        </div>
        <div class="modal-footer">
          <button class="btn btn-sm" data-open-url="https://github.com/yuzhoujun/RustDeskTailscale/issues/new/choose">${escapeHtml(t("diag.report.btn_issues"))}</button>
          <button class="btn btn-sm" data-action="diag-export-file" ${state.diagReportBusy ? "disabled" : ""}>${escapeHtml(t("diag.report.btn_export"))}</button>
          <button class="btn btn-primary btn-sm" data-action="diag-copy-report" ${state.diagReportBusy ? "disabled" : ""}>${escapeHtml(t("diag.report.btn_copy"))}</button>
          <button class="btn btn-sm" data-action="diag-close-preview">${escapeHtml(t("diag.report.btn_close"))}</button>
        </div>
      </div>
    </div>
  `;
}

function renderUpdatesCard(): string {
  const rt = state.runtime;
  const isPortable = rt?.mode === "portable";
  const modePill = isPortable
    ? `<span class="badge badge-warn">${escapeHtml(t("settings.updates.mode_portable"))}</span>`
    : `<span class="badge badge-ok">${escapeHtml(t("settings.updates.mode_installed"))}</span>`;

  const up = state.updateResult;
  let updateBox = "";
  if (up) {
    const statusBadge = up.error
      ? `<span class="badge badge-err">${escapeHtml(up.error)}</span>`
      : up.hasUpdate
      ? `<span class="badge badge-ok">${escapeHtml(t("settings.updates.new_available", { version: up.latestVersion }))}</span>`
      : `<span class="badge badge-ok">${escapeHtml(t("settings.updates.up_to_date", { version: up.currentVersion || up.latestVersion }))}</span>`;
    const actionBtn =
      up.assetUrl && up.assetName
        ? `<button class="btn btn-primary" data-action="apply-update" ${state.busy ? "disabled" : ""}>${btnContent(
            state.activeAction === "apply-update",
            up.hasUpdate
              ? t("settings.updates.btn_upgrade", { version: up.latestVersion })
              : t("settings.updates.btn_reinstall", { version: up.latestVersion })
          )}</button>`
        : "";
    const sourceBadge =
      up.source === "atomgit" && state.config.includePrerelease
        ? `<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap"><span class="badge badge-warn">${escapeHtml(t("settings.updates.atomgit_no_pre"))}</span><span class="mono" style="font-size:11.5px">${escapeHtml(t("settings.updates.source", { source: up.source }))}</span></div>`
        : `<span class="mono" style="font-size:11.5px">${escapeHtml(t("settings.updates.source", { source: up.source }))}</span>`;
    updateBox = `
      <div class="guide-box" style="display:flex;flex-direction:column;gap:8px">
        <div class="panel-head">
          ${statusBadge}
          ${sourceBadge}
        </div>
        ${up.releaseNotes ? `<div class="update-notes">${escapeHtml(up.releaseNotes)}</div>` : ""}
        <div class="toolbar">${actionBtn}</div>
      </div>
    `;
  }

  const customClass = state.config.mirrorPreset === "custom" ? "field" : "field hidden";
  const releasesBtnUrl =
    up?.releasePageUrl ??
    (state.config.mirrorPreset === "atomgit"
      ? "https://gitcode.com/yuzhoujun111/RustDeskTailscale/releases"
      : "https://github.com/yuzhoujun/RustDeskTailscale/releases");

  return `
    <div class="panel-card">
      <div class="panel-head">
        <h2 class="panel-title">${escapeHtml(t("settings.updates.title"))}</h2>
        ${modePill}
      </div>

      <div class="runtime-pill">
        <span style="color:var(--text-muted)">${escapeHtml(t("settings.updates.runtime_mode"))}</span>
        <span class="mono" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(rt?.exeDir ?? "")}</span>
      </div>

      <div class="form-grid">
        <div class="field">
          <label for="set-mirror">${escapeHtml(t("settings.updates.mirror_label"))}</label>
          <select id="set-mirror">
            <option value="auto" ${state.config.mirrorPreset === "auto" ? "selected" : ""}>${escapeHtml(t("settings.updates.mirror_auto"))}</option>
            <option value="atomgit" ${state.config.mirrorPreset === "atomgit" ? "selected" : ""}>${escapeHtml(t("settings.updates.mirror_atomgit"))}</option>
            <option value="github_direct" ${state.config.mirrorPreset === "github_direct" ? "selected" : ""}>${escapeHtml(t("settings.updates.mirror_direct"))}</option>
            <option value="ghfast" ${state.config.mirrorPreset === "ghfast" ? "selected" : ""}>${escapeHtml(t("settings.updates.mirror_ghfast"))}</option>
            <option value="gh_proxy" ${state.config.mirrorPreset === "gh_proxy" ? "selected" : ""}>${escapeHtml(t("settings.updates.mirror_ghproxy"))}</option>
            <option value="custom" ${state.config.mirrorPreset === "custom" ? "selected" : ""}>${escapeHtml(t("settings.updates.mirror_custom"))}</option>
          </select>
        </div>
        <div id="set-custom-mirror-wrap" class="${customClass}">
          <label for="set-custom-mirror">${escapeHtml(t("settings.updates.custom_prefix"))}</label>
          <input id="set-custom-mirror" type="text" placeholder="https://ghfast.top/" value="${escapeHtml(state.config.customMirrorPrefix)}" />
        </div>
      </div>

      <label class="check-row">
        <input type="checkbox" id="set-auto-update" ${state.config.autoCheckUpdates ? "checked" : ""} />
        <span>${escapeHtml(t("settings.updates.auto_check"))}</span>
      </label>

      <label class="check-row">
        <input type="checkbox" id="set-auto-update-schedule" ${state.config.autoUpdateScheduleEnabled ? "checked" : ""} />
        <span>${escapeHtml(t("settings.updates.schedule_check"))}</span>
      </label>
      <div class="preset-row" style="padding-left:24px">
        ${[
          { h: 1, key: "settings.updates.interval_1h" },
          { h: 6, key: "settings.updates.interval_6h" },
          { h: 12, key: "settings.updates.interval_12h" },
          { h: 24, key: "settings.updates.interval_24h" },
          { h: 168, key: "settings.updates.interval_7d" },
        ]
          .map(
            (opt) =>
              `<button type="button" class="preset-chip ${(state.config.autoUpdateIntervalHours || 6) === opt.h && state.config.autoUpdateScheduleEnabled ? "active" : ""}" data-update-interval="${opt.h}">${escapeHtml(t(opt.key))}</button>`
          )
          .join("")}
      </div>

      <label class="check-row">
        <input type="checkbox" id="set-prerelease" ${state.config.includePrerelease ? "checked" : ""} />
        <span>${escapeHtml(t("settings.updates.prerelease"))}</span>
      </label>

      <div class="toolbar">
        <button class="btn btn-primary" data-action="check-update" ${state.checkingUpdate ? "disabled" : ""}>${btnContent(state.checkingUpdate, t("settings.updates.btn_check"))}</button>
        <button class="btn" data-open-url="${escapeHtml(releasesBtnUrl)}">${escapeHtml(t("settings.updates.btn_releases"))}</button>
      </div>

      ${updateBox}
      ${
        state.companionUpdates
          ? (() => {
              const cu = state.companionUpdates!;
              const renderItem = (comp: typeof cu.tailscale) => {
                const verTxt = comp.currentVersion ? `v${comp.currentVersion}` : "";
                if (!comp.installed) {
                  return `<span class="companion-ver-item"><strong class="mono">${escapeHtml(comp.name)}</strong><span class="badge badge-muted">${escapeHtml(t("settings.updates.companion_not_installed"))}</span></span>`;
                }
                if (comp.hasUpdate && comp.latestVersion) {
                  return `<span class="companion-ver-item"><strong class="mono">${escapeHtml(comp.name)}</strong><span class="mono" style="color:var(--text-muted)">${escapeHtml(verTxt)}</span><button type="button" class="companion-ver-link" data-nav="wizard">${escapeHtml(t("settings.updates.companion_update_link", { version: comp.latestVersion }))}</button></span>`;
                }
                return `<span class="companion-ver-item"><strong class="mono">${escapeHtml(comp.name)}</strong><span class="mono" style="color:var(--text-muted)">${escapeHtml(verTxt)}</span><span class="badge badge-ok">${escapeHtml(t("settings.updates.companion_up_to_date"))}</span></span>`;
              };
              return `
                <div class="companion-ver-strip">
                  <span style="color:var(--text-muted);font-weight:600">${escapeHtml(t("settings.updates.companions_label"))}</span>
                  ${renderItem(cu.tailscale)}
                  ${renderItem(cu.rustdesk)}
                </div>
              `;
            })()
          : ""
      }
    </div>
  `;
}

function renderOpenSshCard(): string {
  const ssh = state.openssh;
  const badge = !ssh
    ? `<span class="badge badge-muted">...</span>`
    : ssh.running
    ? `<span class="badge badge-ok">${escapeHtml(t("status.running"))}</span>`
    : ssh.installed
    ? `<span class="badge badge-warn">${escapeHtml(t("status.stopped"))}</span>`
    : `<span class="badge badge-muted">${escapeHtml(t("status.not_installed"))}</span>`;
  return `
    <div class="panel-card">
      <div class="panel-head">
        <h2 class="panel-title">${escapeHtml(t("settings.openssh.title"))}</h2>
        ${badge}
      </div>
      <p class="panel-desc">${escapeHtml(ssh?.details ?? t("settings.openssh.desc"))}</p>
      <label class="check-row">
        <input type="checkbox" id="set-openssh-tsfw" ${state.opensshTailscaleOnlyFw ? "checked" : ""} />
        <span>${escapeHtml(t("settings.openssh.ts_fw"))}</span>
      </label>
      <div class="toolbar">
        <button class="btn ${ssh?.running ? "" : "btn-primary"}" data-action="install-openssh" ${state.opensshInstalling ? "disabled" : ""}>${btnContent(state.opensshInstalling, ssh?.running ? t("settings.openssh.btn_reapply") : t("settings.openssh.btn_install"))}</button>
        <button class="btn" data-action="refresh-openssh">${escapeHtml(t("wizard.step4.btn_recheck"))}</button>
      </div>
    </div>
  `;
}

function renderRdpServerCard(): string {
  const rdp = state.rdpServer;
  const port = rdp?.port ?? 3389;
  const badge = !rdp
    ? `<span class="badge badge-muted">...</span>`
    : !rdp.supported
    ? `<span class="badge badge-muted">${escapeHtml(t("status.fw_os_managed"))}</span>`
    : rdp.running
    ? `<span class="badge badge-ok">${escapeHtml(t("status.running"))}</span>`
    : rdp.installed
    ? `<span class="badge badge-warn">${escapeHtml(t("status.stopped"))}</span>`
    : `<span class="badge badge-muted">${escapeHtml(t("status.not_installed"))}</span>`;
  return `
    <div class="panel-card">
      <div class="panel-head">
        <h2 class="panel-title">${escapeHtml(t("settings.rdp.title", { port }))}</h2>
        ${badge}
      </div>
      <p class="panel-desc">${escapeHtml(rdp?.details ?? t("settings.rdp.desc"))}</p>
      <label class="check-row">
        <input type="checkbox" id="set-rdp-tsfw" ${state.rdpTailscaleOnlyFw ? "checked" : ""} ${rdp && !rdp.supported ? "disabled" : ""} />
        <span>${escapeHtml(t("settings.rdp.ts_fw", { port }))}</span>
      </label>
      <div class="toolbar">
        <button class="btn ${rdp?.running ? "" : "btn-primary"}" data-action="install-rdp" ${state.rdpInstalling || (rdp && !rdp.supported) ? "disabled" : ""}>${btnContent(state.rdpInstalling, rdp?.running ? t("settings.openssh.btn_reapply") : t("settings.rdp.btn_install"))}</button>
        <button class="btn" data-action="refresh-rdp">${escapeHtml(t("wizard.step4.btn_recheck"))}</button>
      </div>
    </div>
  `;
}

function renderLockPolicyCard(): string {
  const p = state.vault.status.lockPolicy ?? DEFAULT_LOCK_POLICY;
  const isTimeout = p.mode !== "trigger";
  const presets = [
    { min: 15, label: t("vault.preset_15m") },
    { min: 60, label: t("vault.preset_1h") },
    { min: 480, label: t("vault.preset_8h") },
    { min: 1440, label: t("vault.preset_1d") },
    { min: 10080, label: t("vault.preset_7d") },
    { min: 43200, label: t("vault.preset_30d") },
  ];
  return `
    <div class="panel-card">
      <div class="panel-head">
        <h2 class="panel-title">${escapeHtml(t("vault.lock_policy_title"))}</h2>
      </div>
      <p class="panel-desc">${escapeHtml(t("vault.lock_policy_desc"))}</p>
      <form id="vault-policy-form" style="display:flex;flex-direction:column;gap:10px">
        <div class="radio-group">
          <label class="check-row">
            <input type="radio" name="vp-mode" value="timeout" ${isTimeout ? "checked" : ""} />
            <span>${escapeHtml(t("vault.lock_mode_timeout"))}</span>
          </label>
          <div id="vp-timeout-box" class="${isTimeout ? "" : "hidden"}" style="padding-left:24px;display:flex;flex-direction:column;gap:8px">
            <div class="preset-row">
              ${presets
                .map(
                  (pr) =>
                    `<button type="button" class="preset-chip ${p.timeoutMinutes === pr.min ? "active" : ""}" data-vp-preset="${pr.min}">${escapeHtml(pr.label)}</button>`
                )
                .join("")}
            </div>
            <div class="field" style="max-width:200px">
              <label>${escapeHtml(t("vault.lock_timeout_minutes"))}</label>
              <input id="vp-minutes" type="number" min="1" max="43200" value="${p.timeoutMinutes || 60}" />
            </div>
          </div>
          <label class="check-row">
            <input type="radio" name="vp-mode" value="trigger" ${!isTimeout ? "checked" : ""} />
            <span>${escapeHtml(t("vault.lock_mode_trigger"))}</span>
          </label>
          <div id="vp-trigger-box" class="${!isTimeout ? "" : "hidden"}" style="padding-left:24px;display:flex;flex-direction:column;gap:6px">
            <label class="check-row">
              <input type="checkbox" id="vp-on-hide" ${p.lockOnHide ? "checked" : ""} />
              <span>${escapeHtml(t("vault.trigger_hide"))}</span>
            </label>
            <label class="check-row">
              <input type="checkbox" id="vp-on-blur" ${p.lockOnBlur ? "checked" : ""} />
              <span>${escapeHtml(t("vault.trigger_blur"))}</span>
            </label>
            <label class="check-row">
              <input type="checkbox" id="vp-on-close" ${p.lockOnClose ? "checked" : ""} />
              <span>${escapeHtml(t("vault.trigger_close"))}</span>
            </label>
          </div>
        </div>
        <label class="check-row">
          <input type="checkbox" id="vp-allow-launch" ${p.allowLaunchWhileLocked ? "checked" : ""} />
          <span>${escapeHtml(t("vault.allow_launch_while_locked"))}</span>
        </label>
        <div class="toolbar">
          <button type="submit" class="btn btn-sm btn-primary">${escapeHtml(t("term.btn_save"))}</button>
        </div>
      </form>
    </div>
  `;
}

function renderVaultSection(): string {
  const v = state.vault;
  const locked = v.status.masterProtected && !v.status.unlocked;
  const isSoftLocked = v.status.lockState === "softLocked";

  const banner = v.status.masterProtected
    ? `<div class="vault-banner ${isSoftLocked ? "warn" : "ok"}">
         <span style="display:inline-flex;align-items:center;gap:8px">${ICONS.shield}<span>${escapeHtml(
           isSoftLocked
             ? t("vault.status_soft_locked")
             : locked
             ? t("vault.status_locked")
             : t("vault.status_protected")
         )}</span></span>
         <div class="toolbar" style="gap:6px">
           ${
             locked
               ? isSoftLocked
                 ? `<button class="btn btn-sm" data-vault-action="hard-lock">${escapeHtml(t("vault.btn_hard_lock"))}</button>`
                 : ""
               : `<button class="btn btn-sm" data-vault-action="lock">${escapeHtml(t("vault.btn_lock"))}</button>
                  <button class="btn btn-sm" data-vault-action="open-change-master">${escapeHtml(t("vault.btn_change_master"))}</button>
                  <button class="btn btn-sm" data-vault-action="open-disable-master">${escapeHtml(t("vault.btn_disable_master"))}</button>`
           }
         </div>
       </div>`
    : `<div class="vault-banner warn">
         <span style="display:inline-flex;align-items:center;gap:8px">${ICONS.shield}<span>${escapeHtml(t("vault.status_unprotected"))}</span></span>
         <button class="btn btn-sm btn-primary" data-vault-action="open-enable-master">${escapeHtml(t("vault.btn_enable_master"))}</button>
       </div>`;

  if (locked) {
    return `
      ${banner}
      <div class="panel-card">
        <h2 class="panel-title">${escapeHtml(t("vault.unlock_title"))}</h2>
        <form id="vault-unlock-form" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <div class="eye-input-wrap" style="flex:1;min-width:220px">
            <input id="vault-unlock-pwd" type="password" placeholder="${escapeHtml(t("vault.master_placeholder"))}" autocomplete="current-password" required />
            <button type="button" class="icon-btn icon-btn-bordered" data-main-eye="vault-unlock-pwd">${ICONS.eye}</button>
          </div>
          <button type="submit" class="btn btn-primary">${escapeHtml(t("vault.btn_unlock"))}</button>
        </form>
        ${state.vaultError ? `<div class="badge badge-err">${escapeHtml(state.vaultError)}</div>` : ""}
      </div>
    `;
  }

  const credRows =
    v.credentials.length === 0
      ? `<div class="panel-desc">${escapeHtml(t("vault.creds_empty"))}</div>`
      : `<div class="vault-list">
          ${v.credentials
            .map(
              (c) => `
            <div class="vault-row">
              <div class="vault-row-meta">
                <strong>${escapeHtml(c.nickname)}</strong>
                <span class="vault-row-sub mono">${escapeHtml(c.username)} • ${escapeHtml(c.hasPassword ? t("vault.pwd_saved_masked") : t("status.not_configured"))}</span>
              </div>
              <div class="toolbar" style="gap:6px">
                <button class="btn btn-sm" data-vault-edit-cred="${escapeHtml(c.id)}">${escapeHtml(t("vault.btn_reset_pwd"))}</button>
                <button class="btn btn-sm" data-vault-del-cred="${escapeHtml(c.id)}" title="${escapeHtml(t("term.ctx_delete"))}">${ICONS.trash}</button>
              </div>
            </div>`
            )
            .join("")}
         </div>`;

  const keyRows =
    v.deviceKeys.length === 0
      ? `<div class="panel-desc">${escapeHtml(t("vault.keys_empty"))}</div>`
      : `<div class="vault-list">
          ${v.deviceKeys
            .map(
              (k) => `
            <div class="vault-row">
              <div class="vault-row-meta">
                <strong>${escapeHtml(k.nickname)}</strong>
                <span class="vault-row-sub mono">${escapeHtml(k.username)}@${escapeHtml(k.host)} • ${escapeHtml(k.keyPath)}${k.hasPassphrase ? " • 🔒" : ""}</span>
              </div>
              <div class="toolbar" style="gap:6px">
                <button class="btn btn-sm" data-vault-edit-key="${escapeHtml(k.id)}">${escapeHtml(t("vault.btn_edit"))}</button>
                <button class="btn btn-sm" data-vault-del-key="${escapeHtml(k.id)}" title="${escapeHtml(t("term.ctx_delete"))}">${ICONS.trash}</button>
              </div>
            </div>`
            )
            .join("")}
         </div>`;

  return `
    ${banner}
    ${v.status.masterProtected ? renderLockPolicyCard() : ""}
    <div class="panel-card">
      <div class="panel-head">
        <h2 class="panel-title">${escapeHtml(t("vault.creds_title"))}</h2>
        <button class="btn btn-sm btn-primary" data-vault-action="open-add-cred">${escapeHtml(t("vault.btn_add_cred"))}</button>
      </div>
      <p class="panel-desc">${escapeHtml(t("vault.no_peek_hint"))}</p>
      ${credRows}
    </div>
    <div class="panel-card">
      <div class="panel-head">
        <h2 class="panel-title">${escapeHtml(t("vault.keys_title"))}</h2>
        <button class="btn btn-sm btn-primary" data-vault-action="open-add-key">${escapeHtml(t("vault.btn_add_key"))}</button>
      </div>
      ${keyRows}
    </div>
    <div class="panel-card">
      <div class="panel-head">
        <h2 class="panel-title">${escapeHtml(t("vault.backup_title"))}</h2>
        <div class="toolbar" style="gap:6px">
          <button class="btn btn-sm" data-vault-action="open-export-backup">${escapeHtml(t("vault.btn_export_backup"))}</button>
          <button class="btn btn-sm" data-vault-action="open-import-backup">${escapeHtml(t("vault.btn_import_backup"))}</button>
        </div>
      </div>
      <p class="panel-desc" style="margin-bottom:0">${escapeHtml(t("vault.backup_desc"))}</p>
    </div>
  `;
}

function renderEnvOverviewCards(): string {
  const env = state.overview;
  const selfHostedPrimary = isSelfHostedPrimary(env);
  const sc = env?.rustdesk.serverConfig;
  const hbbsOk = Boolean(sc?.hasSelfHosted && sc.key && sc.key.trim());
  const tsOk = !!(env && env.tailscale.installed && env.tailscale.loggedIn && env.tailscale.running);
  const rdOk = !!(env && env.rustdesk.installed && env.rustdesk.serviceRunning);
  const portOk = selfHostedPrimary
    ? Boolean(env && (!env.rustdesk.directIpEnabled || env.rustdesk.portListening))
    : !!(env && env.rustdesk.portListening);
  const fw = env ? getFirewallPresentation(env) : { label: "...", badgeClass: "badge-muted" };
  const pwdOk = !!(env && env.rustdesk.hasPermanentPassword);
  const pwrOk = !!(env && !env.power.warning);

  const nc = state.netcheck;
  const proxyClients = state.diagnostics?.detectedClients ?? [];
  const runningProxies = proxyClients.filter((c) => c.status === "running");

  return `
    <div class="env-overview-grid">
      <div class="panel-card" style="gap:10px">
        <div class="panel-head">
          <h2 class="panel-title" style="font-size:14px">${escapeHtml(t("settings.env.overview_wizard_title"))}</h2>
          <button class="btn btn-sm" data-nav="wizard">${escapeHtml(t("settings.env.btn_goto_wizard"))}</button>
        </div>
        <div class="env-mini-chips">
          ${
            selfHostedPrimary
              ? `<span class="badge ${hbbsOk ? "badge-ok" : "badge-warn"}">HBBS: ${escapeHtml(
                  hbbsOk ? t("status.ready") : sc?.hasSelfHosted ? t("status.self_hosted_no_key") : t("status.self_hosted_unset")
                )}</span>`
              : state.companionUpdates?.tailscale.hasUpdate && state.companionUpdates.tailscale.latestVersion
              ? `<button type="button" class="badge badge-warn chip-link" data-nav="wizard" title="${escapeHtml(`${state.companionUpdates.tailscale.currentVersion ?? "?"} → ${state.companionUpdates.tailscale.latestVersion}`)}">${escapeHtml(t("settings.env.chip_update_avail", { name: "TS" }))}</button>`
              : `<span class="badge ${tsOk ? "badge-ok" : "badge-warn"}" title="${escapeHtml(env?.tailscale.version ? `v${env.tailscale.version}` : "")}">TS: ${escapeHtml(tsOk ? t("status.ready") : t("status.needs_login"))}</span>`
          }
          ${
            state.companionUpdates?.rustdesk.hasUpdate && state.companionUpdates.rustdesk.latestVersion
              ? `<button type="button" class="badge badge-warn chip-link" data-nav="wizard" title="${escapeHtml(`${state.companionUpdates.rustdesk.currentVersion ?? "?"} → ${state.companionUpdates.rustdesk.latestVersion}`)}">${escapeHtml(t("settings.env.chip_update_avail", { name: "RD" }))}</button>`
              : `<span class="badge ${rdOk ? "badge-ok" : "badge-warn"}" title="${escapeHtml(env?.rustdesk.version ? `v${env.rustdesk.version}` : "")}">RD: ${escapeHtml(rdOk ? t("status.running") : t("status.stopped"))}</span>`
          }
          <span class="badge ${portOk ? "badge-ok" : "badge-warn"}">${escapeHtml(t("wizard.step4.check_port"))}: ${escapeHtml(
            selfHostedPrimary && env && !env.rustdesk.directIpEnabled
              ? t("wizard.step4.direct_off_safe")
              : portOk
              ? String(env?.rustdesk.directAccessPort ?? "")
              : t("status.not_listening")
          )}</span>
          <span class="badge ${fw.badgeClass}">${escapeHtml(fw.label)}</span>
          <span class="badge ${pwdOk ? "badge-ok" : "badge-warn"}">${escapeHtml(t("wizard.step4.check_pwd"))}: ${escapeHtml(pwdOk ? t("status.configured") : t("status.not_configured"))}</span>
          <span class="badge ${pwrOk ? "badge-ok" : "badge-warn"}">${escapeHtml(t("wizard.step4.check_power"))}: ${escapeHtml(pwrOk ? t("wizard.step4.power_ok") : "!")}</span>
        </div>
      </div>

      <div class="panel-card" style="gap:10px">
        <div class="panel-head">
          <h2 class="panel-title" style="font-size:14px">${escapeHtml(t("settings.env.overview_net_title"))}</h2>
          <button class="btn btn-sm" data-nav="diagnostics">${escapeHtml(t("settings.env.btn_goto_diag"))}</button>
        </div>
        <div class="env-mini-chips">
          ${
            nc && nc.available
              ? `
            <span class="badge ${nc.udp ? "badge-ok" : "badge-err"}">UDP: ${nc.udp ? "✓" : "✕"}</span>
            <span class="badge ${nc.ipv6 ? "badge-ok" : "badge-warn"}">IPv6: ${nc.ipv6 ? "✓" : "—"}</span>
            <span class="badge ${nc.mappingVariesByDestIp === false ? "badge-ok" : nc.mappingVariesByDestIp === true ? "badge-warn" : "badge-muted"}">${escapeHtml(nc.mappingVariesByDestIp === false ? t("diag.netcheck_nat_easy") : nc.mappingVariesByDestIp === true ? t("diag.netcheck_nat_hard") : t("diag.netcheck_nat_unknown"))}</span>
            ${nc.preferredDerpCode ? `<span class="badge badge-muted mono">DERP: ${escapeHtml(nc.preferredDerpCode.toUpperCase())}${nc.preferredDerpMs != null ? ` ${nc.preferredDerpMs}ms` : ""}</span>` : ""}
          `
              : `<span class="badge badge-muted">${escapeHtml(state.netcheckLoading ? t("diag.netcheck_loading") : t("diag.netcheck_unavailable"))}</span>`
          }
          <span class="badge ${runningProxies.length > 0 ? "badge-warn" : "badge-ok"}">${escapeHtml(runningProxies.length > 0 ? runningProxies.map((c) => c.label).join(", ") : t("diag.proxy_none"))}</span>
        </div>
      </div>
    </div>
  `;
}

function syncUserAccessDraft(status: UserAccessStatus) {
  state.userAccess = status;
  const initialUsers =
    status.policy.allowedUsers.length > 0
      ? [...status.policy.allowedUsers]
      : status.currentUser
      ? [status.currentUser]
      : [];
  state.userAccessDraft = {
    enabled: status.policy.enabled,
    allowedUsers: initialUsers,
    restrictShortcuts: status.policy.restrictShortcuts ?? true,
    extraUsers: "",
  };
}

async function loadUserAccessStatus() {
  try {
    const st = await invoke<UserAccessStatus>("get_user_access_status");
    syncUserAccessDraft(st);
    if (state.tab === "settings" && state.settingsSection === "advanced") render();
  } catch {
    // Ignore transient read error
  }
}

function sameOsUser(a: string, b: string): boolean {
  const isWin = (state.runtime?.os ?? state.overview?.os ?? "").toLowerCase() === "windows";
  return isWin ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function dedupeOsUsers(list: string[]): string[] {
  const out: string[] = [];
  for (const item of list) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (!out.some((x) => sameOsUser(x, trimmed))) {
      out.push(trimmed);
    }
  }
  return out;
}

function renderUserAccessCard(): string {
  const st = state.userAccess;
  const draft = state.userAccessDraft;
  const activeCount = st?.policy.enabled ? st.policy.allowedUsers.length : 0;
  const badgeHtml = !st
    ? `<span class="badge badge-muted">...</span>`
    : st.policy.enabled
    ? `<span class="badge badge-ok">${escapeHtml(t("settings.adv.access_badge_on", { count: activeCount }))}</span>`
    : `<span class="badge badge-muted">${escapeHtml(t("settings.adv.access_badge_off"))}</span>`;

  if (!st || !draft) {
    return `
      <div class="panel-card">
        <div class="panel-head">
          <h2 class="panel-title">${escapeHtml(t("settings.adv.access_title"))}</h2>
          ${badgeHtml}
        </div>
        <p class="panel-desc">${escapeHtml(t("settings.adv.access_desc"))}</p>
      </div>
    `;
  }

  const allUsers = dedupeOsUsers([...st.systemUsers, ...draft.allowedUsers]);
  const chipsHtml = allUsers
    .map((u) => {
      const checked = draft.allowedUsers.some((x) => sameOsUser(x, u));
      const isCur = sameOsUser(u, st.currentUser);
      return `
        <label class="access-user-chip ${checked ? "selected" : ""}">
          <input type="checkbox" data-access-user="${escapeHtml(u)}" ${checked ? "checked" : ""} />
          <span class="mono">${escapeHtml(u)}</span>
          ${isCur ? `<span class="badge badge-muted" style="font-size:10px">${escapeHtml(t("settings.adv.access_current_tag"))}</span>` : ""}
        </label>
      `;
    })
    .join("");

  return `
    <div class="panel-card">
      <div class="panel-head">
        <h2 class="panel-title">${escapeHtml(t("settings.adv.access_title"))}</h2>
        ${badgeHtml}
      </div>
      <p class="panel-desc">${escapeHtml(t("settings.adv.access_desc"))}</p>
      <label class="check-row">
        <input type="checkbox" id="set-access-enabled" ${draft.enabled ? "checked" : ""} />
        <span>${escapeHtml(t("settings.adv.access_enable"))}</span>
      </label>
      <div class="${draft.enabled ? "" : "hidden"}" id="set-access-options" style="display:flex;flex-direction:column;gap:10px;padding-left:2px">
        <div class="field">
          <label>${escapeHtml(t("settings.adv.access_users_label"))}</label>
          <div class="access-user-grid">${chipsHtml}</div>
        </div>
        <div class="field" style="max-width:360px">
          <input id="set-access-extra" type="text" value="${escapeHtml(draft.extraUsers)}" placeholder="${escapeHtml(t("settings.adv.access_extra_ph"))}" />
        </div>
        <label class="check-row">
          <input type="checkbox" id="set-access-shortcuts" ${draft.restrictShortcuts ? "checked" : ""} />
          <span>${escapeHtml(t("settings.adv.access_restrict_shortcuts"))}</span>
        </label>
      </div>
      <div class="runtime-pill">
        <span style="color:var(--text-muted)">${escapeHtml(t("settings.adv.access_policy_path"))}</span>
        <span class="mono" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(st.policyPath)}</span>
      </div>
      <div class="toolbar">
        <button type="button" class="btn btn-primary" data-action="apply-user-access" ${state.userAccessApplying ? "disabled" : ""}>${btnContent(state.userAccessApplying, t("settings.adv.access_btn_apply"))}</button>
      </div>
    </div>
  `;
}

function renderAdvancedDownloadCard(): string {
  const globalVal = state.config.sftpDownloadDir ?? "";
  const effectiveDefault = state.defaultDownloadDir || "";
  const displayGlobal = globalVal || effectiveDefault;
  const globalNoPrompt = !!state.config.sftpDownloadNoPrompt;
  const sessPrefs = state.config.sftpSessionDownloadPrefs ?? {};
  const savedSsh: SavedSession[] = state.vault.sessions.filter((s) => s.protocol === "ssh");
  const seenKeys = new Set<string>(savedSsh.map((s) => s.id));
  const extraKeys = Object.keys(sessPrefs).filter((k) => !seenKeys.has(k));

  const rowsHtml = [
    ...savedSsh.map((s) => {
      const pref = sessPrefs[s.id] ?? { downloadDir: "", noPrompt: false };
      const title = s.label || `${s.username ? `${s.username}@` : ""}${s.host}:${s.port}`;
      return `
        <div class="adv-dl-row">
          <div class="adv-dl-row-top">
            <strong class="mono">${escapeHtml(title)}</strong>
            <label class="check-row" style="font-size:11.5px;margin:0">
              <input type="checkbox" data-sftp-sess-noprompt="${escapeHtml(s.id)}" ${pref.noPrompt ? "checked" : ""} />
              <span>${escapeHtml(t("settings.adv.sftp_dl_sess_noprompt"))}</span>
            </label>
          </div>
          <div class="adv-dl-row-ctrl">
            <input class="mono" type="text" data-sftp-sess-dir="${escapeHtml(s.id)}" value="${escapeHtml(pref.downloadDir)}" placeholder="${escapeHtml(t("settings.adv.sftp_dl_inherit_ph", { dir: displayGlobal }))}" />
            <button type="button" class="btn btn-sm" data-sftp-sess-browse="${escapeHtml(s.id)}">${escapeHtml(t("term.sftp_dl_browse"))}</button>
          </div>
        </div>
      `;
    }),
    ...extraKeys.map((k) => {
      const pref = sessPrefs[k] ?? { downloadDir: "", noPrompt: false };
      return `
        <div class="adv-dl-row">
          <div class="adv-dl-row-top">
            <strong class="mono">${escapeHtml(k)}</strong>
            <label class="check-row" style="font-size:11.5px;margin:0">
              <input type="checkbox" data-sftp-sess-noprompt="${escapeHtml(k)}" ${pref.noPrompt ? "checked" : ""} />
              <span>${escapeHtml(t("settings.adv.sftp_dl_sess_noprompt"))}</span>
            </label>
          </div>
          <div class="adv-dl-row-ctrl">
            <input class="mono" type="text" data-sftp-sess-dir="${escapeHtml(k)}" value="${escapeHtml(pref.downloadDir)}" placeholder="${escapeHtml(t("settings.adv.sftp_dl_inherit_ph", { dir: displayGlobal }))}" />
            <button type="button" class="btn btn-sm" data-sftp-sess-browse="${escapeHtml(k)}">${escapeHtml(t("term.sftp_dl_browse"))}</button>
          </div>
        </div>
      `;
    }),
  ].join("");

  const totalCount = savedSsh.length + extraKeys.length;
  return `
    <div class="panel-card">
      <h2 class="panel-title">${escapeHtml(t("settings.adv.sftp_dl_title"))}</h2>
      <div class="field">
        <label for="set-sftp-dl-dir">${escapeHtml(t("settings.adv.sftp_dl_global_label"))}</label>
        <div class="input-with-actions">
          <input id="set-sftp-dl-dir" class="mono" type="text" value="${escapeHtml(displayGlobal)}" placeholder="${escapeHtml(effectiveDefault)}" />
          <button type="button" class="btn btn-sm" data-action="browse-sftp-dl-dir">${escapeHtml(t("term.sftp_dl_browse"))}</button>
          <button type="button" class="btn btn-sm" data-action="reset-sftp-dl-dir">${escapeHtml(t("term.sftp_dl_reset_default"))}</button>
        </div>
      </div>
      <label class="check-row">
        <input type="checkbox" id="set-sftp-dl-noprompt" ${globalNoPrompt ? "checked" : ""} />
        <span>${escapeHtml(t("settings.adv.sftp_dl_global_noprompt"))}</span>
      </label>
      <details class="adv-dl-details">
        <summary>${escapeHtml(t("settings.adv.sftp_dl_sessions_toggle", { count: totalCount }))}</summary>
        ${
          totalCount === 0
            ? `<div class="muted-note" style="font-size:12px;margin-top:8px">${escapeHtml(t("settings.adv.sftp_dl_sessions_empty"))}</div>`
            : `<div class="adv-dl-list">${rowsHtml}</div>`
        }
      </details>
    </div>
  `;
}

function renderSettings(): string {
  const activeCode = getActiveLocaleCode();
  const localeOptions = [
    `<option value="auto" ${state.config.language === "auto" ? "selected" : ""}>Auto (${escapeHtml(activeCode)})</option>`,
    ...state.locales.map(
      (l) =>
        `<option value="${escapeHtml(l.code)}" ${state.config.language === l.code ? "selected" : ""}>${escapeHtml(l.nativeName)} (${escapeHtml(l.code)}${l.source === "external" ? " • external" : ""})</option>`
    ),
  ].join("");

  const sec = state.settingsSection;
  const navItems: { id: SettingsSection; icon: string; label: string }[] = [
    { id: "general", icon: ICONS.sliders, label: t("settings.sec.general") },
    { id: "appearance", icon: ICONS.palette, label: t("settings.sec.appearance") },
    { id: "environment", icon: ICONS.server, label: t("settings.sec.environment") },
    { id: "vault", icon: ICONS.key, label: t("settings.sec.vault") },
    { id: "advanced", icon: ICONS.folder, label: t("settings.sec.advanced") },
    { id: "about", icon: ICONS.info, label: t("settings.sec.about") },
  ];

  let sectionHtml = "";
  if (sec === "general") {
    sectionHtml = `
      <div class="panel-card">
        <h2 class="panel-title">${escapeHtml(t("settings.sec.general"))}</h2>
        <div class="input-with-actions" style="max-width:360px">
          <select id="set-lang" aria-label="${escapeHtml(t("settings.language"))}">${localeOptions}</select>
          <button class="icon-btn icon-btn-bordered" data-action="open-locales" title="${escapeHtml(t("settings.btn_open_locales"))}" aria-label="${escapeHtml(t("settings.btn_open_locales"))}">${ICONS.folder}</button>
          <button class="icon-btn icon-btn-bordered" data-action="reload-locales" title="${escapeHtml(t("settings.btn_reload_locales"))}" aria-label="${escapeHtml(t("settings.btn_reload_locales"))}">${ICONS.reload}</button>
        </div>
        <div class="check-matrix-grid">
          <label class="check-row" style="margin:0">
            <input type="checkbox" id="set-autostart" ${state.autostart ? "checked" : ""} />
            <span>${escapeHtml(t("settings.autostart"))}</span>
          </label>
          <label class="check-row" style="margin:0">
            <input type="checkbox" id="set-close-tray" ${state.config.closeToTray ? "checked" : ""} />
            <span>${escapeHtml(t("settings.close_to_tray"))}</span>
          </label>
          <label class="check-row" style="margin:0">
            <input type="checkbox" id="set-auto-ping" ${state.config.autoPingOnOpen ? "checked" : ""} />
            <span>${escapeHtml(t("settings.auto_ping"))}</span>
          </label>
          <label class="check-row" style="margin:0">
            <input type="checkbox" id="set-show-tips" ${state.config.showStartupTips ? "checked" : ""} />
            <span>${escapeHtml(t("settings.show_tips"))}</span>
          </label>
        </div>
        ${
          state.runtime && !state.runtime.traySupported
            ? `<div class="banner banner-warn" style="padding:7px 11px;font-size:12px"><span>${escapeHtml(t("settings.tray_unavailable_hint"))}</span></div>`
            : ""
        }
        <div class="form-grid">
          <div class="field">
            <label for="set-ext-editor">${escapeHtml(t("settings.external_editor"))}</label>
            <select id="set-ext-editor">
              ${(() => {
                const cur = state.config.externalEditorPreset || "system";
                const validCur =
                  cur === "system" ||
                  cur === "custom" ||
                  state.detectedEditors.some((e) => e.id === cur)
                    ? cur
                    : "system";
                const opts = [
                  `<option value="system" ${validCur === "system" ? "selected" : ""}>${escapeHtml(t("settings.ext_editor.system"))}</option>`,
                  ...state.detectedEditors.map(
                    (ed) =>
                      `<option value="${escapeHtml(ed.id)}" ${validCur === ed.id ? "selected" : ""}>${escapeHtml(ed.label)}</option>`
                  ),
                  `<option value="custom" ${validCur === "custom" ? "selected" : ""}>${escapeHtml(t("settings.ext_editor.custom"))}</option>`,
                ];
                return opts.join("");
              })()}
            </select>
            ${
              state.detectedEditors.length === 0
                ? `<span style="font-size:11.5px;color:var(--text-muted)">${escapeHtml(t("settings.ext_editor.none_detected"))}</span>`
                : ""
            }
          </div>
          <div class="field ${(state.config.externalEditorPreset || "system") === "custom" ? "" : "hidden"}" id="set-ext-editor-path-wrap">
            <label for="set-ext-editor-path">${escapeHtml(t("settings.ext_editor.custom_path"))}</label>
            <input id="set-ext-editor-path" type="text" placeholder="${escapeHtml(t("settings.ext_editor.custom_placeholder"))}" value="${escapeHtml(state.config.externalEditorPath ?? "")}" />
          </div>
        </div>
      </div>
    `;
  } else if (sec === "appearance") {
    sectionHtml = `
      <div class="panel-card">
        <h2 class="panel-title">${escapeHtml(t("settings.sec.appearance"))}</h2>
        <div class="form-grid">
          <div class="field">
            <label for="set-theme">${escapeHtml(t("settings.theme"))}</label>
            <select id="set-theme">
              <option value="system" ${state.config.theme === "system" ? "selected" : ""}>${escapeHtml(t("settings.theme.system"))}</option>
              <option value="dark" ${state.config.theme === "dark" ? "selected" : ""}>${escapeHtml(t("settings.theme.dark"))}</option>
              <option value="light" ${state.config.theme === "light" ? "selected" : ""}>${escapeHtml(t("settings.theme.light"))}</option>
            </select>
          </div>
          <div class="field">
            <label for="set-term-font">${escapeHtml(t("settings.terminal_font_size"))}</label>
            <input id="set-term-font" type="number" min="10" max="24" value="${state.config.terminalFontSize || 13}" />
          </div>
        </div>
        <label class="check-row">
          <input type="checkbox" id="set-sidebar-collapsed" ${state.config.sidebarCollapsed ? "checked" : ""} />
          <span>${escapeHtml(t("settings.sidebar_collapsed_default"))}</span>
        </label>
      </div>
    `;
  } else if (sec === "environment") {
    const envNow = state.overview;
    const privacyBadges: string[] = [];
    if (state.activeAction === "apply-privacy-mode") {
      privacyBadges.push(
        `<span class="badge badge-muted">${btnContent(true, t("settings.env.privacy_status_applying"))}</span>`
      );
    } else {
      if (envNow?.rustdesk.enablePrivacyMode) {
        if (envNow.os === "macos") {
          privacyBadges.push(
            `<span class="badge badge-ok">${escapeHtml(t("settings.env.privacy_badge_mac"))}</span>`
          );
        } else if (envNow.rustdesk.privacyModeImpl === "privacy_mode_impl_virtual_display") {
          const hasVdd = !!envNow.rustdesk.virtualDisplayDriverInstalled;
          privacyBadges.push(
            `<span class="badge ${hasVdd ? "badge-ok" : "badge-warn"}">${escapeHtml(
              hasVdd
                ? t("settings.env.privacy_badge_mode2")
                : t("settings.env.privacy_badge_mode2_novdd")
            )}</span>`
          );
        } else {
          privacyBadges.push(
            `<span class="badge badge-ok">${escapeHtml(t("settings.env.privacy_badge_mode1"))}</span>`
          );
        }
      }
      if (envNow?.os === "windows" && envNow.rustdesk.virtualDisplayDriverInstalled) {
        privacyBadges.push(
          `<span class="badge badge-ok">${escapeHtml(t("settings.env.privacy_badge_vdd"))}</span>`
        );
      }
      if (state.config.autoRequestPrivacyOnConnect) {
        privacyBadges.push(
          `<span class="badge badge-ok">${escapeHtml(t("settings.env.privacy_badge_auto"))}</span>`
        );
      }
      if (privacyBadges.length === 0) {
        privacyBadges.push(
          `<span class="badge badge-muted">${escapeHtml(t("settings.env.privacy_status_unconfigured"))}</span>`
        );
      }
    }
    const privacyBadgeHtml = `<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;justify-content:flex-end">${privacyBadges.join("")}</div>`;
    const autoPrivacyToggleHtml = `
      <label class="check-row" style="margin-top:8px">
        <input type="checkbox" id="set-auto-privacy-connect" ${state.config.autoRequestPrivacyOnConnect ? "checked" : ""} ${state.busy ? "disabled" : ""} />
        <span>${escapeHtml(t("settings.env.privacy_auto_connect"))}</span>
      </label>
      <div class="card-sub" style="font-size:11.5px;color:var(--text-muted);margin-top:4px">${escapeHtml(t("settings.env.privacy_auto_connect_hint"))}</div>
    `;
    const privacyCardHtml =
      envNow?.os === "windows"
        ? `<div class="panel-card">
            <div class="panel-head">
              <h2 class="panel-title">${escapeHtml(t("settings.env.privacy_card_title"))}</h2>
              ${privacyBadgeHtml}
            </div>
            <div class="field">
              <label for="set-privacy-mode">${escapeHtml(t("settings.env.privacy_host_label"))}</label>
            </div>
            <div class="form-grid" style="align-items:center">
              <div class="field">
                <select id="set-privacy-mode" aria-label="${escapeHtml(t("wizard.step3.privacy_label"))}" ${state.busy ? "disabled" : ""}>
                  <option value="off" ${state.wizardPrivacyMode === "off" ? "selected" : ""}>${escapeHtml(t("wizard.step3.privacy_off"))}</option>
                  <option value="overlay" ${state.wizardPrivacyMode === "overlay" ? "selected" : ""}>${escapeHtml(t("wizard.step3.privacy_overlay"))}</option>
                  <option value="black" ${state.wizardPrivacyMode === "black" ? "selected" : ""}>${escapeHtml(t("wizard.step3.privacy_black"))}</option>
                </select>
              </div>
              <div class="toolbar" style="gap:8px;flex-wrap:wrap">
                ${
                  !envNow.rustdesk.virtualDisplayDriverInstalled
                    ? `<button type="button" class="btn btn-sm" data-action="install-vdd" ${
                        state.busy || !envNow.rustdesk.virtualDisplayInfAvailable ? "disabled" : ""
                      }>${btnContent(state.activeAction === "install-vdd", t("wizard.step3.vdd_btn_install"))}</button>`
                    : ""
                }
                <button type="button" class="btn btn-sm" data-action="reset-privacy-screen" ${state.busy ? "disabled" : ""}>${btnContent(state.activeAction === "reset-privacy-screen", t("settings.env.privacy_btn_reset"))}</button>
              </div>
            </div>
            ${
              state.wizardPrivacyMode === "black" && !envNow.rustdesk.virtualDisplayDriverInstalled
                ? `<div class="card-sub" style="font-size:11.5px;color:#d97706;margin-top:4px">${escapeHtml(t("wizard.step3.vdd_missing"))} — ${escapeHtml(t("wizard.step3.vdd_hint"))}</div>`
                : `<div class="card-sub" style="font-size:11.5px;color:var(--text-muted);margin-top:4px">${escapeHtml(t("wizard.step3.vdd_hint"))}</div>`
            }
            ${autoPrivacyToggleHtml}
          </div>`
        : envNow?.os === "macos"
        ? `<div class="panel-card">
            <div class="panel-head">
              <h2 class="panel-title">${escapeHtml(t("settings.env.privacy_card_title"))}</h2>
              ${privacyBadgeHtml}
            </div>
            <div class="field" style="max-width:320px">
              <label for="set-privacy-mode">${escapeHtml(t("settings.env.privacy_host_label"))}</label>
              <select id="set-privacy-mode" aria-label="${escapeHtml(t("wizard.step3.privacy_label"))}" ${state.busy ? "disabled" : ""}>
                <option value="off" ${state.wizardPrivacyMode === "off" ? "selected" : ""}>${escapeHtml(t("wizard.step3.privacy_off"))}</option>
                <option value="black" ${state.wizardPrivacyMode === "black" ? "selected" : ""}>${escapeHtml(t("wizard.step3.privacy_mac_on"))}</option>
              </select>
            </div>
            ${autoPrivacyToggleHtml}
          </div>`
        : `<div class="panel-card">
            <div class="panel-head">
              <h2 class="panel-title">${escapeHtml(t("settings.env.privacy_card_title"))}</h2>
              ${privacyBadgeHtml}
            </div>
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
              <p class="panel-desc" style="margin:0">${escapeHtml(t("wizard.step3.privacy_linux_unsupported"))}</p>
              <button type="button" class="btn btn-sm" disabled title="${escapeHtml(t("wizard.step3.privacy_linux_unsupported"))}">${escapeHtml(t("wizard.step3.vdd_btn_install"))}</button>
            </div>
            ${autoPrivacyToggleHtml}
          </div>`;

    sectionHtml = `
      ${renderEnvOverviewCards()}
      <div class="panel-card">
        <h2 class="panel-title">${escapeHtml(t("settings.env.conn_title"))}</h2>
        <div class="form-grid">
          <div class="field">
            <label for="set-port">${escapeHtml(t("settings.default_port"))}</label>
            <input id="set-port" type="number" min="1" max="65535" value="${state.config.defaultPort}" />
          </div>
          <div class="field">
            <label for="set-conn-mode">${escapeHtml(t("settings.connection_mode"))}</label>
            <select id="set-conn-mode">
              <option value="tailscaleDirect" ${state.config.connectionMode === "tailscaleDirect" ? "selected" : ""}>${escapeHtml(t("settings.mode.direct"))}</option>
              <option value="selfHostedPublic" ${state.config.connectionMode === "selfHostedPublic" ? "selected" : ""}>${escapeHtml(t("settings.mode.self_hosted"))}</option>
            </select>
          </div>
        </div>
        <div class="field">
          <label for="set-rdp-quality">${escapeHtml(t("settings.rdp_quality"))}</label>
          <select id="set-rdp-quality">
            <option value="smooth" ${(state.config.rdpQuality || "smooth") === "smooth" ? "selected" : ""}>${escapeHtml(t("settings.rdp_quality.smooth"))}</option>
            <option value="low_bw" ${state.config.rdpQuality === "low_bw" ? "selected" : ""}>${escapeHtml(t("settings.rdp_quality.low_bw"))}</option>
            <option value="quality" ${state.config.rdpQuality === "quality" ? "selected" : ""}>${escapeHtml(t("settings.rdp_quality.quality"))}</option>
          </select>
        </div>
        <label class="check-row">
          <input type="checkbox" id="set-auto-ssh-probe" ${state.config.autoSshDisplayProbe !== false ? "checked" : ""} />
          <span>${escapeHtml(t("settings.auto_ssh_display_probe"))}</span>
        </label>
        <label class="check-row">
          <input type="checkbox" id="set-ssh-keepalive" ${state.config.sshKeepaliveEnabled !== false ? "checked" : ""} />
          <span>${escapeHtml(t("settings.ssh_keepalive"))}</span>
        </label>
        <div class="preset-row" style="padding-left:24px">
          ${[
            { sec: 15, key: "settings.ssh_keepalive_15s" },
            { sec: 30, key: "settings.ssh_keepalive_30s" },
            { sec: 60, key: "settings.ssh_keepalive_60s" },
            { sec: 120, key: "settings.ssh_keepalive_120s" },
          ]
            .map(
              (opt) =>
                `<button type="button" class="preset-chip ${(state.config.sshKeepaliveIntervalSec || 30) === opt.sec && state.config.sshKeepaliveEnabled !== false ? "active" : ""}" data-ssh-keepalive-sec="${opt.sec}">${escapeHtml(t(opt.key))}</button>`
            )
            .join("")}
        </div>
        <div class="muted-note" style="font-size:11.5px;padding-left:24px">${escapeHtml(t("settings.ssh_keepalive_hint"))}</div>
        <label class="check-row">
          <input type="checkbox" id="set-ssh-auto-reconnect" ${state.config.sshAutoReconnect ? "checked" : ""} />
          <span>${escapeHtml(t("settings.ssh_auto_reconnect"))}</span>
        </label>
      </div>
      ${privacyCardHtml}
      <div class="service-cards-grid">
        ${renderOpenSshCard()}
        ${renderRdpServerCard()}
      </div>
    `;
  } else if (sec === "vault") {
    sectionHtml = renderVaultSection();
  } else if (sec === "advanced") {
    const rt = state.runtime;
    sectionHtml = `
      ${renderUserAccessCard()}
      ${renderAdvancedDownloadCard()}
      <div class="panel-card">
        <h2 class="panel-title">${escapeHtml(t("settings.adv.dirs_title"))}</h2>
        <div class="runtime-pill">
          <span style="color:var(--text-muted)">${escapeHtml(t("settings.updates.runtime_mode"))}</span>
          <span class="mono">${escapeHtml(rt?.mode === "portable" ? t("settings.updates.mode_portable") : t("settings.updates.mode_installed"))}</span>
        </div>
        <div class="runtime-pill">
          <span style="color:var(--text-muted)">${escapeHtml(t("settings.adv.config_dir"))}</span>
          <span class="mono" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(rt?.configDir ?? "")}</span>
        </div>
        <div class="runtime-pill">
          <span style="color:var(--text-muted)">${escapeHtml(t("settings.adv.locales_dir"))}</span>
          <span class="mono" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(rt?.localesDir ?? "")}</span>
        </div>
        <div class="toolbar">
          <button class="btn btn-sm" data-action="open-config-dir">${escapeHtml(t("settings.adv.open_config_dir"))}</button>
          <button class="btn btn-sm" data-action="open-locales">${escapeHtml(t("settings.btn_open_locales"))}</button>
          <button class="btn btn-sm" data-action="reload-locales">${escapeHtml(t("settings.btn_reload_locales"))}</button>
        </div>
      </div>
    `;
  } else {
    sectionHtml = `
      <div class="panel-card">
        <div class="panel-head">
          <h2 class="panel-title">${escapeHtml(t("settings.about.title"))}</h2>
          <span class="mono" style="font-size:12px;color:var(--text-muted)">v${escapeHtml(state.runtime?.version ?? "0.6.5-beta.1")} • AGPL-3.0</span>
        </div>
        <p class="panel-desc">${escapeHtml(t("settings.about.body"))}</p>
        <div class="toolbar">
          <button class="btn btn-sm" data-open-url="https://github.com/yuzhoujun/RustDeskTailscale">GitHub</button>
          <button class="btn btn-sm" data-open-url="https://gitcode.com/yuzhoujun111/RustDeskTailscale">AtomGit</button>
          <button class="btn btn-sm" data-open-url="https://yuzhoujun.github.io/RustDeskTailscale/">Docs</button>
        </div>
      </div>
      ${renderDiagExportCard()}
      ${renderUpdatesCard()}
    `;
  }

  return `
    <div class="page-header">
      <h1 class="page-title">${escapeHtml(t("settings.title"))}</h1>
      <button class="btn" data-action="quit-app">${escapeHtml(t("settings.btn_quit"))}</button>
    </div>
    <div class="settings-shell">
      <nav class="settings-nav">
        ${navItems
          .map(
            (n) =>
              `<button class="settings-nav-btn ${sec === n.id ? "active" : ""}" data-settings-sec="${n.id}">${n.icon}<span>${escapeHtml(n.label)}</span></button>`
          )
          .join("")}
      </nav>
      <div class="settings-content">${sectionHtml}</div>
    </div>
  `;
}

function renderVaultModal(): string {
  if (!state.vaultModal) return "";
  const m = state.vaultModal;
  const errHtml = state.vaultError
    ? `<div class="badge badge-err" style="white-space:normal;padding:6px 10px">${escapeHtml(state.vaultError)}</div>`
    : "";

  if (m === "cred") {
    const existing = state.vaultEditId
      ? state.vault.credentials.find((c) => c.id === state.vaultEditId)
      : undefined;
    return `
      <div class="modal-backdrop" id="vault-modal-backdrop">
        <div class="modal-dialog" style="width:min(440px,calc(100vw - 32px))">
          <div class="modal-head">
            <h3 class="modal-title">${escapeHtml(existing ? t("vault.btn_reset_pwd") : t("vault.btn_add_cred"))}</h3>
            <button class="icon-btn" data-vault-action="close-modal">×</button>
          </div>
          <form class="modal-body" id="vault-cred-form">
            <div class="field">
              <label>${escapeHtml(t("vault.nickname"))}</label>
              <input id="vc-nick" type="text" required value="${escapeHtml(existing?.nickname ?? "")}" placeholder="Server Account" />
            </div>
            <div class="field">
              <label>${escapeHtml(t("term.username"))}</label>
              <input id="vc-user" type="text" required value="${escapeHtml(existing?.username ?? "")}" placeholder="user" />
            </div>
            <div class="field">
              <label>${escapeHtml(existing ? t("vault.new_pwd_optional") : t("term.password"))}</label>
              <div class="eye-input-wrap">
                <input id="vc-pwd" type="password" ${existing ? "" : "required"} autocomplete="new-password" />
                <button type="button" class="icon-btn icon-btn-bordered" data-main-eye="vc-pwd" title="${escapeHtml(t("vault.toggle_eye"))}">${ICONS.eye}</button>
              </div>
              <div class="card-sub" style="font-size:11.5px;color:var(--text-muted)">${escapeHtml(t("vault.one_time_eye_hint"))}</div>
            </div>
            ${errHtml}
            <div class="modal-footer" style="padding:10px 0 0;background:transparent;border-top:none">
              <button type="button" class="btn" data-vault-action="close-modal">${escapeHtml(t("term.btn_cancel"))}</button>
              <button type="submit" class="btn btn-primary">${escapeHtml(t("term.btn_save"))}</button>
            </div>
          </form>
        </div>
      </div>`;
  }

  if (m === "key") {
    const existing = state.vaultEditId
      ? state.vault.deviceKeys.find((k) => k.id === state.vaultEditId)
      : undefined;
    const localKeyOpts = [
      `<option value="">${escapeHtml(state.localSshKeys.length > 0 ? t("vault.pick_local_key") : t("vault.no_local_keys"))}</option>`,
      ...state.localSshKeys.map(
        (k) => `<option value="${escapeHtml(k)}" ${existing?.keyPath === k ? "selected" : ""}>${escapeHtml(k)}</option>`
      ),
    ].join("");
    return `
      <div class="modal-backdrop" id="vault-modal-backdrop">
        <div class="modal-dialog" style="width:min(460px,calc(100vw - 32px))">
          <div class="modal-head">
            <h3 class="modal-title">${escapeHtml(existing ? t("vault.btn_edit") : t("vault.btn_add_key"))}</h3>
            <button class="icon-btn" data-vault-action="close-modal">×</button>
          </div>
          <form class="modal-body" id="vault-key-form">
            <div class="field">
              <label>${escapeHtml(t("vault.nickname"))}</label>
              <input id="vk-nick" type="text" value="${escapeHtml(existing?.nickname ?? "")}" placeholder="My Server Key" />
            </div>
            <div class="form-grid">
              <div class="field">
                <label>${escapeHtml(t("term.host"))}</label>
                <input id="vk-host" type="text" required value="${escapeHtml(existing?.host ?? "")}" placeholder="100.64.x.x" />
              </div>
              <div class="field">
                <label>${escapeHtml(t("term.username"))}</label>
                <input id="vk-user" type="text" required value="${escapeHtml(existing?.username ?? "")}" placeholder="user" />
              </div>
            </div>
            <div class="field">
              <label>${escapeHtml(t("vault.local_key_picker_label"))}</label>
              <select id="vk-key-picker">${localKeyOpts}</select>
            </div>
            <div class="field">
              <label>${escapeHtml(t("term.key_path"))}</label>
              <input id="vk-path" type="text" required value="${escapeHtml(existing?.keyPath ?? "")}" placeholder="~/.ssh/id_ed25519" />
            </div>
            <div class="field">
              <label>${escapeHtml(t("term.passphrase"))}</label>
              <div class="eye-input-wrap">
                <input id="vk-pass" type="password" autocomplete="new-password" placeholder="${escapeHtml(existing?.hasPassphrase ? t("vault.pwd_saved_masked") : t("term.passphrase_hint"))}" />
                <button type="button" class="icon-btn icon-btn-bordered" data-main-eye="vk-pass" title="${escapeHtml(t("vault.toggle_eye"))}">${ICONS.eye}</button>
              </div>
            </div>
            ${errHtml}
            <div class="modal-footer" style="padding:10px 0 0;background:transparent;border-top:none">
              <button type="button" class="btn" data-vault-action="close-modal">${escapeHtml(t("term.btn_cancel"))}</button>
              <button type="submit" class="btn btn-primary">${escapeHtml(t("term.btn_save"))}</button>
            </div>
          </form>
        </div>
      </div>`;
  }

  if (m === "exportBackup") {
    return `
      <div class="modal-backdrop" id="vault-modal-backdrop">
        <div class="modal-dialog" style="width:min(440px,calc(100vw - 32px))">
          <div class="modal-head">
            <h3 class="modal-title">${escapeHtml(t("vault.export_modal_title"))}</h3>
            <button class="icon-btn" data-vault-action="close-modal">×</button>
          </div>
          <form class="modal-body" id="vault-export-form">
            <p class="panel-desc" style="margin:0">${escapeHtml(t("vault.backup_desc"))}</p>
            <div class="field">
              <label>${escapeHtml(t("vault.backup_pwd_label"))}</label>
              <div class="eye-input-wrap">
                <input id="vb-pwd" type="password" minlength="6" required placeholder="${escapeHtml(t("vault.backup_pwd_placeholder"))}" autocomplete="new-password" />
                <button type="button" class="icon-btn icon-btn-bordered" data-main-eye="vb-pwd">${ICONS.eye}</button>
              </div>
            </div>
            <div class="field">
              <label>${escapeHtml(t("vault.backup_pwd_confirm"))}</label>
              <div class="eye-input-wrap">
                <input id="vb-pwd2" type="password" minlength="6" required autocomplete="new-password" />
                <button type="button" class="icon-btn icon-btn-bordered" data-main-eye="vb-pwd2">${ICONS.eye}</button>
              </div>
            </div>
            ${errHtml}
            <div class="modal-footer" style="padding:10px 0 0;background:transparent;border-top:none">
              <button type="button" class="btn" data-vault-action="close-modal">${escapeHtml(t("term.btn_cancel"))}</button>
              <button type="submit" class="btn btn-primary">${escapeHtml(t("vault.btn_export_backup"))}</button>
            </div>
          </form>
        </div>
      </div>`;
  }

  if (m === "importBackup") {
    return `
      <div class="modal-backdrop" id="vault-modal-backdrop">
        <div class="modal-dialog" style="width:min(460px,calc(100vw - 32px))">
          <div class="modal-head">
            <h3 class="modal-title">${escapeHtml(t("vault.import_modal_title"))}</h3>
            <button class="icon-btn" data-vault-action="close-modal">×</button>
          </div>
          <form class="modal-body" id="vault-import-form">
            <div class="field">
              <label>${escapeHtml(t("vault.backup_file_label"))}</label>
              <div class="input-with-actions">
                <input id="vb-path" class="mono" type="text" required value="${escapeHtml(state.vaultBackupPath)}" placeholder="rustdesk-tailscale-vault.rtvault" />
                <button type="button" class="btn btn-sm" data-vault-action="pick-import-file">${escapeHtml(t("vault.backup_pick_file"))}</button>
              </div>
            </div>
            <div class="field">
              <label>${escapeHtml(t("vault.backup_pwd_label"))}</label>
              <div class="eye-input-wrap">
                <input id="vb-imp-pwd" type="password" required autocomplete="current-password" />
                <button type="button" class="icon-btn icon-btn-bordered" data-main-eye="vb-imp-pwd">${ICONS.eye}</button>
              </div>
            </div>
            ${errHtml}
            <div class="modal-footer" style="padding:10px 0 0;background:transparent;border-top:none">
              <button type="button" class="btn" data-vault-action="close-modal">${escapeHtml(t("term.btn_cancel"))}</button>
              <button type="submit" class="btn btn-primary">${escapeHtml(t("vault.btn_import_backup"))}</button>
            </div>
          </form>
        </div>
      </div>`;
  }

  const isEnable = m === "enableMaster";
  const isChange = m === "changeMaster";
  const title = isEnable
    ? t("vault.btn_enable_master")
    : isChange
    ? t("vault.btn_change_master")
    : t("vault.btn_disable_master");
  return `
    <div class="modal-backdrop" id="vault-modal-backdrop">
      <div class="modal-dialog" style="width:min(420px,calc(100vw - 32px))">
        <div class="modal-head">
          <h3 class="modal-title">${escapeHtml(title)}</h3>
          <button class="icon-btn" data-vault-action="close-modal">×</button>
        </div>
        <form class="modal-body" id="vault-master-form">
          ${
            !isEnable
              ? `<div class="field">
                   <label>${escapeHtml(t("vault.current_master"))}</label>
                   <div class="eye-input-wrap">
                     <input id="vm-cur" type="password" required autocomplete="current-password" />
                     <button type="button" class="icon-btn icon-btn-bordered" data-main-eye="vm-cur">${ICONS.eye}</button>
                   </div>
                 </div>`
              : ""
          }
          ${
            isEnable || isChange
              ? `<div class="field">
                   <label>${escapeHtml(t("vault.new_master"))}</label>
                   <div class="eye-input-wrap">
                     <input id="vm-new" type="password" minlength="6" required autocomplete="new-password" />
                     <button type="button" class="icon-btn icon-btn-bordered" data-main-eye="vm-new">${ICONS.eye}</button>
                   </div>
                 </div>`
              : `<p class="panel-desc">${escapeHtml(t("vault.disable_master_desc"))}</p>`
          }
          ${errHtml}
          <div class="modal-footer" style="padding:10px 0 0;background:transparent;border-top:none">
            <button type="button" class="btn" data-vault-action="close-modal">${escapeHtml(t("term.btn_cancel"))}</button>
            <button type="submit" class="btn btn-primary">${escapeHtml(t("term.perm_apply"))}</button>
          </div>
        </form>
      </div>
    </div>`;
}

function renderOnboardingModal(): string {
  if (!state.showOnboardingGuide) return "";
  const isZh = getActiveLocaleCode().toLowerCase().startsWith("zh");
  const docsUrl = `https://yuzhoujun.github.io/RustDeskTailscale/?lang=${isZh ? "zh" : "en"}#guide`;
  return `
    <div class="modal-backdrop" id="guide-modal-backdrop">
      <div class="modal-dialog" role="dialog" aria-modal="true" aria-labelledby="guide-modal-title">
        <div class="modal-head">
          <div>
            <h2 class="modal-title" id="guide-modal-title">${escapeHtml(t("guide.modal.title"))}</h2>
            <p class="modal-sub">${escapeHtml(t("guide.modal.subtitle"))}</p>
          </div>
          <button class="icon-btn" data-action="close-guide" aria-label="Close">×</button>
        </div>
        <div class="modal-body">
          <div class="guide-steps">
            <div class="guide-step">
              <div class="guide-step-num">1</div>
              <div class="guide-step-content">
                <strong>${escapeHtml(t("guide.modal.step1_title"))}</strong>
                <p>${escapeHtml(t("guide.modal.step1_desc"))}</p>
              </div>
            </div>
            <div class="guide-step">
              <div class="guide-step-num">2</div>
              <div class="guide-step-content">
                <strong>${escapeHtml(t("guide.modal.step2_title"))}</strong>
                <p>${escapeHtml(t("guide.modal.step2_desc"))}</p>
              </div>
            </div>
            <div class="guide-step">
              <div class="guide-step-num">3</div>
              <div class="guide-step-content">
                <strong>${escapeHtml(t("guide.modal.step3_title"))}</strong>
                <p>${escapeHtml(t("guide.modal.step3_desc"))}</p>
              </div>
            </div>
            <div class="guide-step">
              <div class="guide-step-num">4</div>
              <div class="guide-step-content">
                <strong>${escapeHtml(t("guide.modal.step4_title"))}</strong>
                <p>${escapeHtml(t("guide.modal.step4_desc"))}</p>
              </div>
            </div>
          </div>
          ${
            state.loginAuthUrl
              ? `<div class="auth-url-box">
                   <strong style="font-size:12.5px">${escapeHtml(t("guide.modal.auth_url_label"))}</strong>
                   <span class="auth-url-text">${escapeHtml(state.loginAuthUrl)}</span>
                   <div class="toolbar" style="gap:6px">
                     <button class="btn btn-sm btn-primary" data-open-url="${escapeHtml(state.loginAuthUrl)}">${escapeHtml(t("guide.modal.btn_open_login"))}</button>
                     <button class="btn btn-sm" data-copy-auth-url="${escapeHtml(state.loginAuthUrl)}">${escapeHtml(t("guide.modal.btn_copy_login"))}</button>
                   </div>
                 </div>`
              : ""
          }
          <div class="modal-links">
            <button class="btn btn-sm" data-open-url="${escapeHtml(docsUrl)}">${escapeHtml(t("guide.modal.btn_docs"))}</button>
            <button class="btn btn-sm" data-open-url="https://tailscale.com/docs/how-to/quickstart">${escapeHtml(t("guide.modal.btn_official_qs"))}</button>
            <button class="btn btn-sm" data-open-url="https://tailscale.com/docs/solutions/access-remote-desktops-with-rustdesk">${escapeHtml(t("guide.modal.btn_official_rd"))}</button>
          </div>
        </div>
        <div class="modal-footer">
          <button class="btn btn-primary" data-action="close-guide">${escapeHtml(t("guide.modal.btn_close"))}</button>
        </div>
      </div>
    </div>
  `;
}

function getPeerMatchingSavedSessions(peer: PeerInfo, protocol: "rdp" | "ssh"): SavedSession[] {
  return state.vault.sessions
    .filter(
      (s) =>
        s.protocol === protocol &&
        (s.host === peer.tailscaleIp ||
          s.hostname === peer.hostname ||
          s.linkedHost === peer.hostname)
    )
    .sort((a, b) => {
      const aAuth = Number(!!(a.credentialId || a.deviceKeyId));
      const bAuth = Number(!!(b.credentialId || b.deviceKeyId));
      if (bAuth !== aAuth) return bAuth - aAuth;
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    });
}

function getPeerActiveSshSessions(peer: PeerInfo) {
  return getActiveSshSessions().filter(
    (s) => s.host === peer.tailscaleIp || s.hostname === peer.hostname
  );
}

function renderDashboardPickerModal(): string {
  const picker = state.dashboardPicker;
  if (!picker) return "";
  const { kind, peer } = picker;
  const displayName = getHostDisplayName(peer.hostname, peer.hostname);
  const titleKey =
    kind === "rdp"
      ? "dashboard.picker.title_rdp"
      : kind === "ssh"
      ? "dashboard.picker.title_ssh"
      : "dashboard.picker.title_transfer";
  const newBtnKey =
    kind === "rdp"
      ? "dashboard.picker.btn_new_rdp"
      : kind === "ssh"
      ? "dashboard.picker.btn_new_ssh"
      : "dashboard.picker.btn_new_transfer";
  const probe = state.probeMap[peer.tailscaleIp];
  const isHeadless = !!state.config.headlessPeers?.[peer.hostname];
  const rdPort = state.config.peerPorts[peer.hostname] ?? peer.effectivePort ?? state.config.defaultPort;

  const rows: string[] = [];

  if (kind === "ssh" || kind === "transfer") {
    for (const act of getPeerActiveSshSessions(peer)) {
      const target = `${act.username ? `${act.username}@` : ""}${act.host}:${act.port}`;
      rows.push(`
        <div class="picker-row">
          <div class="picker-row-main">
            <div class="picker-row-title">
              <span class="badge badge-ok" style="font-size:10px">${escapeHtml(t("dashboard.picker.active_badge"))}</span>
              <span>${escapeHtml(act.label || displayName)}</span>
            </div>
            <div class="picker-row-sub mono">${escapeHtml(target)}</div>
          </div>
          <button type="button" class="btn btn-sm btn-primary" data-picker-active-id="${escapeHtml(act.id)}">${escapeHtml(t("dashboard.picker.btn_open"))}</button>
        </div>
      `);
    }
  }

  const savedProto: "rdp" | "ssh" = kind === "rdp" ? "rdp" : "ssh";
  for (const s of getPeerMatchingSavedSessions(peer, savedProto)) {
    const netTag = s.isCustomHost ? "NET" : "TS";
    const netCls = s.isCustomHost ? "badge-warn" : "badge-muted";
    const target = `${s.username ? `${s.username}@` : ""}${s.host}:${s.port}`;
    const remark = (s.label || "").trim();
    const rowTitle = remark && remark !== s.host && remark !== s.hostname ? remark : s.hostname || displayName;
    rows.push(`
      <div class="picker-row">
        <div class="picker-row-main">
          <div class="picker-row-title">
            <span class="badge ${netCls}" style="font-size:10px">${escapeHtml(netTag)}</span>
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(rowTitle)}</span>
          </div>
          <div class="picker-row-sub mono">${escapeHtml(target)}</div>
        </div>
        <button type="button" class="btn btn-sm btn-primary" data-picker-saved-id="${escapeHtml(s.id)}">${escapeHtml(t(kind === "transfer" ? "dashboard.picker.btn_open" : "dashboard.picker.btn_connect"))}</button>
      </div>
    `);
  }

  if (kind === "transfer" && peer.online && (probe ? probe.rustdeskOpen : true) && !isHeadless) {
    rows.push(`
      <div class="picker-row">
        <div class="picker-row-main">
          <div class="picker-row-title">
            <span class="badge badge-muted" style="font-size:10px">RD</span>
            <span>${escapeHtml(t("dashboard.picker.rd_ft_label"))}</span>
          </div>
          <div class="picker-row-sub mono">${escapeHtml(`${peer.tailscaleIp}:${rdPort}`)}</div>
        </div>
        <button type="button" class="btn btn-sm btn-primary" data-picker-rd-ft="1">${escapeHtml(t("dashboard.picker.btn_open"))}</button>
      </div>
    `);
  }

  return `
    <div class="modal-backdrop" id="picker-modal-backdrop">
      <div class="modal-dialog" role="dialog" aria-modal="true" style="width:min(460px,calc(100vw - 32px))">
        <div class="modal-head">
          <div>
            <h3 class="modal-title">${escapeHtml(t(titleKey))}</h3>
            <p class="modal-sub">${escapeHtml(displayName)} <span class="mono">(${escapeHtml(peer.tailscaleIp)})</span></p>
          </div>
          <button type="button" class="icon-btn" data-picker-close="1" aria-label="Close">×</button>
        </div>
        <div class="modal-body">
          <div class="picker-list">${rows.join("")}</div>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn" data-picker-close="1">${escapeHtml(t("term.btn_cancel"))}</button>
          <button type="button" class="btn btn-primary" data-picker-new="1">${escapeHtml(t(newBtnKey))}</button>
        </div>
      </div>
    </div>
  `;
}

function openSmartFileTransfer(target: {
  host: string;
  hostname: string;
  port: number;
  isTailscale: boolean;
  sshOpen: boolean;
  rustdeskOpen: boolean;
  rustdeskPort: number;
}) {
  if (target.sshOpen) {
    const active = getActiveSshSessions().find(
      (s) => s.host === target.host || s.hostname === target.hostname
    );
    if (active) {
      state.tab = "transfer";
      render(true);
      openFileTransferForSession(active.id);
      return;
    }
    void openTerminalConnectModal({
      protocol: "ssh",
      hostname: target.hostname,
      ip: target.host,
      port: target.port,
      isCustomHost: !target.isTailscale,
      onConnected: (sid) => {
        state.tab = "transfer";
        render(true);
        openFileTransferForSession(sid);
      },
    });
    return;
  }
  if (target.rustdeskOpen) {
    void (async () => {
      const res = await invoke<ActionResult>("connect_rustdesk_file_transfer", {
        ip: target.host,
        port: target.rustdeskPort,
      });
      showToast(
        res.success
          ? t("msg.rd_ft_launching", { target: `${target.host}:${target.rustdeskPort}` })
          : res.details
          ? `${res.message} (${res.details})`
          : res.message,
        !res.success
      );
    })();
    return;
  }
  state.tab = "transfer";
  render(true);
}

function ensureLayoutShell() {
  const root = document.getElementById("app");
  if (!root) return;
  if (document.getElementById("layout-shell")) return;
  root.innerHTML = `
    <div class="layout" id="layout-shell">
      <aside class="sidebar" id="sidebar-mount"></aside>
      <main class="main" id="main-mount"></main>
      <section class="terminal-layer hidden" id="terminal-mount"></section>
      <section class="terminal-layer hidden" id="transfer-mount"></section>
    </div>
    <div id="modal-mount"></div>
    <div id="term-modal-root"></div>
  `;
  const termMount = document.getElementById("terminal-mount");
  const transferMount = document.getElementById("transfer-mount");
  const termModalRoot = document.getElementById("term-modal-root") ?? undefined;
  if (termMount) {
    initTerminalWorkbench(termMount, {
      showToast,
      onSessionCountChange: (count) => {
        state.activeSshCount = count;
        const dot = document.getElementById("nav-ssh-dot");
        if (dot) dot.classList.toggle("hidden", count === 0);
      },
      onOpenTerminalTab: () => {
        if (state.tab !== "terminal") {
          state.tab = "terminal";
          render(true);
        }
      },
      getModalRoot: () => termModalRoot ?? null,
      getSavedSshPrefs: (hostname) => ({
        user: state.config.peerSshUsers?.[hostname],
        port: state.config.peerSshPorts?.[hostname],
      }),
      saveSshPrefs: (hostname, user, port, hostIp) => {
        const peer = state.overview?.tailscale.peers.find((p) => p.hostname === hostname);
        if (peer && hostIp && hostIp !== peer.tailscaleIp) {
          // Never let a public/FRP session overwrite a Tailscale peer's SSH port/user.
          return;
        }
        const nextUsers = { ...(state.config.peerSshUsers ?? {}), [hostname]: user };
        const nextPorts = { ...(state.config.peerSshPorts ?? {}), [hostname]: port };
        void saveConfig({ ...state.config, peerSshUsers: nextUsers, peerSshPorts: nextPorts });
      },
      getPeers: () => state.overview?.tailscale.peers ?? [],
      getVault: () => state.vault,
      setVault: (snap) => {
        state.vault = snap;
        refreshTerminalHome();
      },
      getTerminalFontSize: () => state.config.terminalFontSize || 13,
      getExternalEditorConfig: () => ({
        preset: state.config.externalEditorPreset || "system",
        path: state.config.externalEditorPath || "",
      }),
      getRdpQuality: () => state.config.rdpQuality || "smooth",
      openVaultSettings: () => {
        state.tab = "settings";
        state.settingsSection = "vault";
        render();
      },
      isPeerHeadless: (hostname) => !!state.config.headlessPeers?.[hostname],
      togglePeerHeadless: (hostname) => {
        const next = {
          ...(state.config.headlessPeers ?? {}),
          [hostname]: !state.config.headlessPeers?.[hostname],
        };
        void saveConfig({ ...state.config, headlessPeers: next }, true);
        render();
      },
      onConnectDirect: (peer) => {
        void connectPeer(peer);
      },
      onConnectDirectTarget: (targetIp, port) => {
        void (async () => {
          const res = await invoke<ActionResult>("connect_peer", { ip: targetIp, port });
          showToast(
            res.success
              ? t("msg.rd_launching", { target: `${targetIp}:${port}` })
              : res.details
              ? `${res.message} (${res.details})`
              : res.message,
            !res.success
          );
        })();
      },
      onConnectRdp: (ip, port, credentialId, username, password, quality) => {
        void launchRdp(ip, port, credentialId, username, password, quality);
      },
      getPeerPorts: (hostname) => ({
        rustdesk: state.config.peerPorts[hostname] ?? state.config.defaultPort,
        rdp: state.config.peerRdpPorts?.[hostname] ?? 3389,
        ssh: state.config.peerSshPorts?.[hostname] ?? 22,
      }),
      getPeerProbe: (ip) => state.probeMap[ip],
      getEndpointProbe: (host, port) => state.endpointProbeMap[`${host}:${port}`],
      getEndpointProbeDetail: (host, port) => state.endpointLatencyMap[`${host}:${port}`],
      onProbeEndpoints: () => {
        void probeCustomEndpoints();
      },
      onProbeSpecificEndpoints: async (endpoints) => {
        await probeSpecificEndpoints(endpoints);
      },
      getHostAlias: (key) => getHostAlias(key),
      getHostDisplayName: (key, fallback) => getHostDisplayName(key, fallback),
      setHostAlias: (key, alias) => {
        void setHostAlias(key, alias);
      },
      openHostAliasModal: (key, original) => {
        openHostAliasModal(key, original);
      },
      onSshSessionsChanged: () => {
        refreshFileTransferSessions();
      },
      onOpenFileTransferSession: (sessionId, cwd) => {
        state.tab = "transfer";
        render(true);
        openFileTransferForSession(sessionId, cwd);
      },
      getSftpDownloadPrefs: () => ({
        defaultDir: state.defaultDownloadDir,
        globalDir: state.config.sftpDownloadDir ?? "",
        globalNoPrompt: !!state.config.sftpDownloadNoPrompt,
        sessionPrefs: state.config.sftpSessionDownloadPrefs ?? {},
      }),
      saveSftpSessionDownloadPref: async (sessionKey, pref: SftpSessionDownloadPref) => {
        const next = { ...(state.config.sftpSessionDownloadPrefs ?? {}), [sessionKey]: pref };
        await saveConfig({ ...state.config, sftpSessionDownloadPrefs: next }, true);
      },
      onOpenFileTransfer: (target) => {
        openSmartFileTransfer(target);
      },
    });
  }
  if (transferMount) {
    initFileTransferWorkbench(transferMount, {
      showToast,
      getActiveSshSessions: () => getActiveSshSessions(),
      getPeers: () => state.overview?.tailscale.peers ?? [],
      getPeerPorts: (hostname) => ({
        rustdesk: state.config.peerPorts[hostname] ?? state.config.defaultPort,
        rdp: state.config.peerRdpPorts?.[hostname] ?? 3389,
        ssh: state.config.peerSshPorts?.[hostname] ?? 22,
      }),
      getPeerProbe: (ip) => state.probeMap[ip],
      getEndpointProbe: (host, port) => state.endpointLatencyMap[`${host}:${port}`],
      getSavedSessions: () => state.vault.sessions,
      getHostDisplayName: (key, fallback) => getHostDisplayName(key, fallback),
      isPeerHeadless: (hostname) => !!state.config.headlessPeers?.[hostname],
      getTransferDefault: (hostKey) => state.config.peerTransferDefaults?.[hostKey],
      setTransferDefault: async (hostKey, pref: TransferDefaultPref | null) => {
        const next = { ...(state.config.peerTransferDefaults ?? {}) };
        if (pref) next[hostKey] = pref;
        else delete next[hostKey];
        await saveConfig({ ...state.config, peerTransferDefaults: next }, true);
      },
      connectSavedSshForTransfer: (sess) => connectSavedSshForTransfer(sess),
      openConnectForTransfer: (prefill) => {
        void openTerminalConnectModal({
          protocol: "ssh",
          hostname: prefill?.hostname,
          ip: prefill?.ip,
          port: prefill?.port,
          username: prefill?.username,
          isCustomHost: prefill?.isCustomHost,
          onConnected: (sid) => {
            state.tab = "transfer";
            render(true);
            openFileTransferForSession(sid);
          },
        });
      },
      openRustDeskTransfer: (ip, port) => {
        void (async () => {
          const res = await invoke<ActionResult>("connect_rustdesk_file_transfer", { ip, port });
          showToast(
            res.success
              ? t("msg.rd_ft_launching", { target: `${ip}:${port}` })
              : res.details
              ? `${res.message} (${res.details})`
              : res.message,
            !res.success
          );
        })();
      },
      onActiveTransferCountChange: (count) => {
        state.activeTransferCount = count;
        const dot = document.getElementById("nav-ft-dot");
        if (dot) dot.classList.toggle("hidden", count === 0);
      },
      getModalRoot: () => termModalRoot ?? null,
    });
  }
}

async function launchRdp(
  ip: string,
  port: number,
  credentialId?: string | null,
  username?: string | null,
  password?: string | null,
  quality?: string | null
) {
  const res = await invoke<ActionResult>("connect_rdp_peer", {
    ip,
    port,
    credentialId: credentialId ?? null,
    username: username ?? null,
    password: password ?? null,
    quality: quality ?? state.config.rdpQuality ?? "smooth",
  });
  showToast(
    res.success
      ? t("msg.rdp_launching", { target: `${ip}:${port}` })
      : res.details
      ? `${res.message} (${res.details})`
      : res.message,
    !res.success
  );
}

function renderHeadlessConfirmModal(): string {
  const peer = state.headlessConfirmPeer;
  if (!peer) return "";
  const probe = state.probeMap[peer.tailscaleIp];
  const rdpReady = !!probe?.rdpOpen;
  return `
    <div class="modal-backdrop" id="headless-modal-backdrop">
      <div class="modal-dialog" style="width:min(450px,calc(100vw - 32px))">
        <div class="modal-head">
          <div>
            <h3 class="modal-title">${escapeHtml(t("dashboard.headless_modal_title"))}</h3>
            <p class="modal-sub">${escapeHtml(peer.hostname)} (${escapeHtml(peer.tailscaleIp)})</p>
          </div>
          <button class="icon-btn" data-headless-act="cancel">×</button>
        </div>
        <div class="modal-body">
          <div class="vault-banner warn" style="margin:0">
            <span>${escapeHtml(t("dashboard.headless_modal_body"))}</span>
          </div>
        </div>
        <div class="modal-footer">
          <button class="btn" data-headless-act="cancel">${escapeHtml(t("term.btn_cancel"))}</button>
          <button class="btn" data-headless-act="force-direct">${escapeHtml(t("dashboard.headless_modal_force"))}</button>
          ${
            rdpReady
              ? `<button class="btn btn-primary" data-headless-act="use-rdp">${escapeHtml(t("dashboard.headless_modal_rdp"))}</button>`
              : ""
          }
        </div>
      </div>
    </div>
  `;
}

function renderSidebar() {
  const layoutEl = document.getElementById("layout-shell");
  const sidebarEl = document.getElementById("sidebar-mount");
  if (!layoutEl || !sidebarEl) return;

  const env = state.overview;
  const tsOk = !!(env && env.tailscale.installed && env.tailscale.loggedIn && env.tailscale.running);
  const rdOk = !!(env && env.rustdesk.installed && env.rustdesk.serviceRunning);

  const tsQuick = env
    ? tsOk
      ? `<span class="badge badge-ok">${escapeHtml(env.tailscale.localIp ?? "OK")}</span>`
      : `<span class="badge badge-err">${escapeHtml(t("status.offline"))}</span>`
    : `<span class="badge badge-muted">...</span>`;

  const rdQuick = env
    ? rdOk
      ? `<span class="badge badge-ok">${escapeHtml(t("status.running"))}</span>`
      : `<span class="badge badge-err">${escapeHtml(t("status.stopped"))}</span>`
    : `<span class="badge badge-muted">...</span>`;

  const activeLocCode = getActiveLocaleCode();
  const activeLocale = state.locales.find((l) => l.code === activeLocCode);
  const shortLang = activeLocale?.shortCode || (activeLocCode.startsWith("zh") ? "简" : "En");

  const quickLangOpts = state.locales
    .map(
      (l) =>
        `<option value="${escapeHtml(l.code)}" ${activeLocCode === l.code ? "selected" : ""}>${escapeHtml(l.nativeName)}</option>`
    )
    .join("");

  const collapsed = state.sidebarCollapsed;
  layoutEl.classList.toggle("collapsed", collapsed);

  const selfHostedPrimary = isSelfHostedPrimary(env);
  const sc = env?.rustdesk.serverConfig;
  const hbbsOk = Boolean(sc?.hasSelfHosted && sc.key && sc.key.trim());
  const footerHtml = collapsed
    ? `
      <div class="compact-status-row">
        ${
          selfHostedPrimary && !tsOk
            ? `<div class="ring-chip ${env ? (sc?.hasSelfHosted ? (hbbsOk ? "ring-ok" : "ring-warn") : "ring-err") : ""}" title="${escapeHtml(t("status.self_hosted_node"))}: ${escapeHtml(sc?.customRendezvousServer ?? sc?.rendezvousServer ?? t("status.self_hosted_unset"))}">${escapeHtml(t("status.hbbs_short"))}</div>`
            : `<div class="ring-chip ${env ? (tsOk ? "ring-ok" : "ring-err") : ""}" title="Tailscale: ${escapeHtml(env?.tailscale.localIp ?? t("status.offline"))}">TS</div>`
        }
        <div class="ring-chip ${env ? (rdOk ? "ring-ok" : "ring-err") : ""}" title="RustDesk: ${escapeHtml(rdOk ? t("status.running") : t("status.stopped"))}">RD</div>
        <button class="lang-short-btn" data-action="cycle-lang" title="${escapeHtml(activeLocale?.nativeName ?? activeLocCode)}">${escapeHtml(shortLang)}</button>
      </div>
    `
    : `
      ${
        selfHostedPrimary && !tsOk
          ? `<div class="mini-stat ${env ? (sc?.hasSelfHosted ? (hbbsOk ? "ring-ok" : "ring-warn") : "ring-err") : ""}"><span>${escapeHtml(t("status.self_hosted_node"))}</span><span class="badge ${sc?.hasSelfHosted ? (hbbsOk ? "badge-ok" : "badge-warn") : "badge-err"}">${escapeHtml(sc?.hasSelfHosted ? (hbbsOk ? t("status.ready") : t("status.self_hosted_no_key")) : t("status.self_hosted_unset"))}</span></div>`
          : `<div class="mini-stat ${env ? (tsOk ? "ring-ok" : "ring-err") : ""}"><span>${escapeHtml(t("status.tailscale"))}</span>${tsQuick}</div>`
      }
      <div class="mini-stat ${env ? (rdOk ? "ring-ok" : "ring-err") : ""}"><span>${escapeHtml(t("status.rustdesk"))}</span>${rdQuick}</div>
      <select id="quick-lang" aria-label="Language">${quickLangOpts}</select>
    `;

  sidebarEl.innerHTML = `
    <div class="brand-row">
      <div class="brand">
        <div class="brand-mark">RT</div>
        <div class="brand-text">
          <div class="brand-name">${escapeHtml(t("app.title"))}</div>
          <div class="brand-ver">v${escapeHtml(state.runtime?.version ?? "0.6.5-beta.1")}</div>
        </div>
      </div>
      <button class="icon-btn" data-action="toggle-sidebar" title="Toggle sidebar">${collapsed ? ICONS.expand : ICONS.collapse}</button>
    </div>
    <nav class="nav">
      <button class="nav-btn ${state.tab === "dashboard" ? "active" : ""}" data-nav="dashboard" title="${escapeHtml(t("nav.dashboard"))}">${ICONS.dashboard}<span class="nav-label">${escapeHtml(t("nav.dashboard"))}</span></button>
      <button class="nav-btn ${state.tab === "terminal" ? "active" : ""}" data-nav="terminal" title="${escapeHtml(t("nav.terminal"))}">${ICONS.terminal}<span class="nav-label">${escapeHtml(t("nav.terminal"))}</span><span id="nav-ssh-dot" class="nav-ssh-dot ${state.activeSshCount > 0 ? "" : "hidden"}"></span></button>
      <button class="nav-btn ${state.tab === "transfer" ? "active" : ""}" data-nav="transfer" title="${escapeHtml(t("nav.transfer"))}">${ICONS.transfer}<span class="nav-label">${escapeHtml(t("nav.transfer"))}</span><span id="nav-ft-dot" class="nav-ssh-dot ${state.activeTransferCount > 0 ? "" : "hidden"}"></span></button>
      <button class="nav-btn ${state.tab === "wizard" ? "active" : ""}" data-nav="wizard" title="${escapeHtml(t("nav.wizard"))}">${ICONS.wizard}<span class="nav-label">${escapeHtml(t("nav.wizard"))}</span></button>
      <button class="nav-btn ${state.tab === "diagnostics" ? "active" : ""}" data-nav="diagnostics" title="${escapeHtml(t("nav.diagnostics"))}">${ICONS.network}<span class="nav-label">${escapeHtml(t("nav.diagnostics"))}</span></button>
      <button class="nav-btn ${state.tab === "settings" ? "active" : ""}" data-nav="settings" title="${escapeHtml(t("nav.settings"))}">${ICONS.settings}<span class="nav-label">${escapeHtml(t("nav.settings"))}</span></button>
    </nav>
    <div class="sidebar-footer">${footerHtml}</div>
  `;

  sidebarEl.querySelectorAll<HTMLElement>("[data-nav]").forEach((el) => {
    el.addEventListener("click", () => {
      const target = el.dataset.nav as TabId;
      if (target) {
        const changed = state.tab !== target;
        state.tab = target;
        if (state.config.sidebarCollapsed) state.sidebarCollapsed = true;
        render(changed);
        if (target === "diagnostics") {
          void refreshDiagnostics();
        } else if (target === "wizard" || target === "settings") {
          void runCompanionUpdateCheck(false, true);
        }
      }
    });
  });

  sidebarEl.querySelector<HTMLSelectElement>("#quick-lang")?.addEventListener("change", async (ev) => {
    const code = (ev.target as HTMLSelectElement).value;
    if (state.config.sidebarCollapsed) state.sidebarCollapsed = true;
    await loadLocale(code);
    await saveConfig({ ...state.config, language: code });
    render();
  });

  sidebarEl.querySelector<HTMLElement>('[data-action="toggle-sidebar"]')?.addEventListener("click", () => {
    // Runtime toggle only — preserves the user's "Collapse sidebar by default" setting.
    state.sidebarCollapsed = !state.sidebarCollapsed;
    renderSidebar();
  });

  sidebarEl.querySelector<HTMLElement>('[data-action="cycle-lang"]')?.addEventListener("click", async () => {
    if (state.locales.length === 0) return;
    const activeCode = getActiveLocaleCode();
    const curIdx = state.locales.findIndex((l) => l.code === activeCode);
    const nextLoc = state.locales[(curIdx + 1) % state.locales.length];
    await loadLocale(nextLoc.code);
    await saveConfig({ ...state.config, language: nextLoc.code });
    render();
  });
}

function render(resetScroll = false) {
  ensureLayoutShell();
  const layoutEl = document.getElementById("layout-shell");
  const sidebarEl = document.getElementById("sidebar-mount");
  const mainEl = document.getElementById("main-mount");
  const modalEl = document.getElementById("modal-mount");
  if (!layoutEl || !sidebarEl || !mainEl || !modalEl) return;

  const savedScroll = resetScroll ? 0 : mainEl.scrollTop;
  const env = state.overview;

  const isTerminal = state.tab === "terminal";
  const isTransfer = state.tab === "transfer";
  const isFullLayer = isTerminal || isTransfer;
  mainEl.classList.toggle("hidden", isFullLayer);
  setTerminalVisible(isTerminal);
  setFileTransferVisible(isTransfer);

  let bodyHtml = "";
  if (!isFullLayer) {
    if (!env) {
      bodyHtml = `
        <div class="page-header">
          <h1 class="page-title">${escapeHtml(t("dashboard.title"))}</h1>
        </div>
        <div class="cards-grid">
          <div class="card"><div class="card-label">${escapeHtml(t("status.tailscale"))}</div><div class="card-value">...</div></div>
          <div class="card"><div class="card-label">${escapeHtml(t("status.rustdesk"))}</div><div class="card-value">...</div></div>
          <div class="card"><div class="card-label">${escapeHtml(t("status.firewall"))}</div><div class="card-value">...</div></div>
        </div>
      `;
    } else if (state.tab === "dashboard") {
      bodyHtml = renderDashboard(env);
    } else if (state.tab === "wizard") {
      bodyHtml = renderWizard(env);
    } else if (state.tab === "diagnostics") {
      bodyHtml = renderDiagnostics(env);
    } else {
      bodyHtml = renderSettings();
    }
  }

  renderSidebar();

  if (!isFullLayer) {
    mainEl.innerHTML = bodyHtml;
    mainEl.scrollTop = savedScroll;
  }
  modalEl.innerHTML =
    renderOnboardingModal() +
    renderVaultModal() +
    renderHeadlessConfirmModal() +
    renderDashboardPickerModal() +
    renderHostAliasModal() +
    renderDiagPreviewModal();

  updateTerminalLocale();
  updateFileTransferLocale();
  refreshTerminalHome();
  bindEvents();
}

function bindEvents() {
  document.querySelectorAll<HTMLElement>("#main-mount [data-nav]").forEach((el) => {
    el.addEventListener("click", () => {
      const target = el.dataset.nav as TabId;
      if (target) {
        const changed = state.tab !== target;
        state.tab = target;
        if (state.config.sidebarCollapsed) state.sidebarCollapsed = true;
        render(changed);
        if (target === "diagnostics") {
          void refreshDiagnostics();
        } else if (target === "wizard" || target === "settings") {
          void runCompanionUpdateCheck(false, true);
        }
      }
    });
  });

  document.querySelectorAll<HTMLElement>("[data-edit-alias-key]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const key = btn.dataset.editAliasKey;
      const orig = btn.dataset.editAliasOrig || key;
      if (key && orig) openHostAliasModal(key, orig);
    });
    btn.addEventListener("dblclick", (e) => e.stopPropagation());
  });

  document.querySelectorAll<HTMLElement>("[data-open-url]").forEach((el) => {
    el.addEventListener("click", async () => {
      const url = el.dataset.openUrl;
      if (url) await invoke("open_external_url", { url });
    });
  });

  document.querySelectorAll<HTMLElement>("[data-copy-auth-url]").forEach((el) => {
    el.addEventListener("click", async () => {
      const url = el.dataset.copyAuthUrl;
      if (!url) return;
      await navigator.clipboard.writeText(url);
      showToast(t("msg.copied_text"));
    });
  });

  document.querySelectorAll<HTMLElement>("[data-copy-ip]").forEach((el) => {
    el.addEventListener("click", async (e) => {
      e.stopPropagation();
      const ip = el.dataset.copyIp;
      if (!ip) return;
      await navigator.clipboard.writeText(ip);
      showToast(t("msg.copied", { ip }));
    });
  });

  document.querySelectorAll<HTMLElement>("[data-proxy-id]").forEach((el) => {
    el.addEventListener("click", () => {
      const id = el.dataset.proxyId;
      if (id) {
        state.selectedProxyId = id;
        render();
      }
    });
  });

  document.querySelectorAll<HTMLElement>("[data-js-mode]").forEach((el) => {
    el.addEventListener("click", () => {
      const m = el.dataset.jsMode as "new" | "merge";
      if (m && m !== state.diagJsMode) {
        state.diagJsMode = m;
        render();
      }
    });
  });

  document.querySelectorAll<HTMLElement>("[data-copy-snippet]").forEach((el) => {
    el.addEventListener("click", async () => {
      const kind = el.dataset.copySnippet;
      let text: string | undefined;
      if (kind === "yaml") text = state.diagnostics?.yamlSnippet;
      else if (kind === "v2rayn") text = state.diagnostics?.v2raynSnippet;
      else if (kind === "singbox") text = state.diagnostics?.singboxSnippet;
      else {
        text =
          state.diagJsMode === "merge"
            ? state.diagnostics?.jsMergeSnippet
            : state.diagnostics?.jsOverrideSnippet;
      }
      if (!text) return;
      await navigator.clipboard.writeText(text);
      showToast(t("msg.copied_text"));
    });
  });

  document.querySelectorAll<HTMLElement>("[data-connect-idx]").forEach((el) => {
    el.addEventListener("click", async (e) => {
      e.stopPropagation();
      const idx = Number(el.dataset.connectIdx);
      const peer = state.overview?.tailscale.peers[idx];
      if (peer) await connectPeer(peer);
    });
  });

  document.querySelectorAll<HTMLElement>("[data-rdp-idx]").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      const idx = Number(el.dataset.rdpIdx);
      const peer = state.overview?.tailscale.peers[idx];
      if (!peer) return;
      const matching = getPeerMatchingSavedSessions(peer, "rdp");
      if (matching.length > 0) {
        state.dashboardPicker = { kind: "rdp", peer };
        render();
        return;
      }
      const port = state.config.peerRdpPorts?.[peer.hostname] ?? 3389;
      void openRdpConnectModal({
        hostname: peer.hostname,
        ip: peer.tailscaleIp,
        port,
      });
    });
  });

  document.querySelectorAll<HTMLElement>("[data-ssh-idx]").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      const idx = Number(el.dataset.sshIdx);
      const peer = state.overview?.tailscale.peers[idx];
      if (!peer || !peer.online) return;
      const active = getPeerActiveSshSessions(peer);
      const matching = getPeerMatchingSavedSessions(peer, "ssh");
      if (active.length + matching.length > 0) {
        state.dashboardPicker = { kind: "ssh", peer };
        render();
        return;
      }
      void openTerminalConnectModal({
        hostname: peer.hostname,
        ip: peer.tailscaleIp,
        port: state.config.peerSshPorts?.[peer.hostname] ?? 22,
      });
    });
  });

  document.querySelectorAll<HTMLElement>("[data-transfer-idx]").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      const idx = Number(el.dataset.transferIdx);
      const peer = state.overview?.tailscale.peers[idx];
      if (!peer) return;
      const active = getPeerActiveSshSessions(peer);
      const matching = getPeerMatchingSavedSessions(peer, "ssh");
      if (active.length + matching.length > 0) {
        state.dashboardPicker = { kind: "transfer", peer };
        render();
        return;
      }
      const probe = state.probeMap[peer.tailscaleIp];
      const rdPort = state.config.peerPorts[peer.hostname] ?? peer.effectivePort ?? state.config.defaultPort;
      const sshPort = state.config.peerSshPorts?.[peer.hostname] ?? 22;
      openSmartFileTransfer({
        host: peer.tailscaleIp,
        hostname: peer.hostname,
        port: sshPort,
        isTailscale: true,
        sshOpen: peer.online && probe?.sshOpen === true,
        rustdeskOpen: peer.online && (probe ? probe.rustdeskOpen : true),
        rustdeskPort: rdPort,
      });
    });
  });

  document.querySelectorAll<HTMLElement>("[data-ping-idx]").forEach((el) => {
    el.addEventListener("click", async (e) => {
      e.stopPropagation();
      const idx = Number(el.dataset.pingIdx);
      const peer = state.overview?.tailscale.peers[idx];
      if (peer) await runPingPeer(peer);
    });
  });

  document.querySelectorAll<HTMLElement>("[data-diag-retest-host]").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      const hk = el.dataset.diagRetestHost;
      if (hk) void retestDiagHost(hk);
    });
  });

  document.querySelectorAll<HTMLTableRowElement>("tr[data-peer-idx]").forEach((row) => {
    row.addEventListener("dblclick", async () => {
      const idx = Number(row.dataset.peerIdx);
      const peer = state.overview?.tailscale.peers[idx];
      if (peer) await connectPeer(peer);
    });
  });

  document.querySelectorAll<HTMLInputElement>("input[data-port-host]").forEach((input) => {
    input.addEventListener("click", (e) => e.stopPropagation());
    input.addEventListener("dblclick", (e) => e.stopPropagation());
    input.addEventListener("change", async () => {
      const host = input.dataset.portHost;
      const port = Number(input.value);
      if (!host) return;
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        showToast(t("msg.error_invalid_port"), true);
        input.value = String(state.config.peerPorts[host] ?? state.config.defaultPort);
        return;
      }
      const nextPorts = { ...state.config.peerPorts, [host]: port };
      await saveConfig({ ...state.config, peerPorts: nextPorts }, true);
    });
  });

  const selfIdInput = document.getElementById("self-hosted-id") as HTMLInputElement | null;
  selfIdInput?.addEventListener("input", () => {
    state.selfHostedIdInput = selfIdInput.value;
  });

  // Instant auto-save Settings bindings
  const setLang = document.getElementById("set-lang") as HTMLSelectElement | null;
  setLang?.addEventListener("change", async () => {
    const lang = setLang.value;
    await loadLocale(lang);
    await saveConfig({ ...state.config, language: lang }, true);
    render();
  });

  const setTheme = document.getElementById("set-theme") as HTMLSelectElement | null;
  setTheme?.addEventListener("change", async () => {
    await saveConfig({ ...state.config, theme: setTheme.value }, true);
  });

  const setPort = document.getElementById("set-port") as HTMLInputElement | null;
  setPort?.addEventListener("change", async () => {
    const port = Number(setPort.value);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      showToast(t("msg.error_invalid_port"), true);
      setPort.value = String(state.config.defaultPort);
      return;
    }
    await saveConfig({ ...state.config, defaultPort: port }, true);
  });

  const setConnMode = document.getElementById("set-conn-mode") as HTMLSelectElement | null;
  setConnMode?.addEventListener("change", async () => {
    const next = setConnMode.value as ConnectionMode;
    await saveConfig(
      { ...state.config, connectionMode: next },
      true
    );
    state.wizardNetMode = next === "selfHostedPublic" ? "selfHosted" : "tailscale";
    render();
  });

  const diagIncludeCustom = document.getElementById("diag-include-custom-hosts") as HTMLInputElement | null;
  diagIncludeCustom?.addEventListener("change", () => {
    state.diagIncludeCustomHosts = diagIncludeCustom.checked;
    void refreshDiagnostics(false);
  });

  document.querySelectorAll<HTMLInputElement>("[data-diag-sanitize]").forEach((cb) => {
    cb.addEventListener("change", () => {
      state.diagSanitize = cb.checked;
      render();
    });
  });

  document.getElementById("diag-preview-backdrop")?.addEventListener("click", (e) => {
    if ((e.target as HTMLElement).id === "diag-preview-backdrop") {
      state.diagPreviewReport = null;
      render();
    }
  });

  const setRdpQuality = document.getElementById("set-rdp-quality") as HTMLSelectElement | null;
  setRdpQuality?.addEventListener("change", async () => {
    await saveConfig({ ...state.config, rdpQuality: setRdpQuality.value || "smooth" }, true);
  });

  const setExtEditor = document.getElementById("set-ext-editor") as HTMLSelectElement | null;
  setExtEditor?.addEventListener("change", async () => {
    const preset = setExtEditor.value || "system";
    document.getElementById("set-ext-editor-path-wrap")?.classList.toggle("hidden", preset !== "custom");
    await saveConfig({ ...state.config, externalEditorPreset: preset }, true);
  });

  const setExtEditorPath = document.getElementById("set-ext-editor-path") as HTMLInputElement | null;
  setExtEditorPath?.addEventListener("change", async () => {
    await saveConfig({ ...state.config, externalEditorPath: setExtEditorPath.value.trim() }, true);
  });

  const setAutoSshProbe = document.getElementById("set-auto-ssh-probe") as HTMLInputElement | null;
  setAutoSshProbe?.addEventListener("change", async () => {
    await saveConfig({ ...state.config, autoSshDisplayProbe: setAutoSshProbe.checked }, true);
    if (setAutoSshProbe.checked && state.overview?.tailscale.peers) {
      sshDisplayProbedHosts.clear();
      void autoProbeDisplaysViaSsh(state.overview.tailscale.peers);
    }
  });

  const setSshKeepalive = document.getElementById("set-ssh-keepalive") as HTMLInputElement | null;
  setSshKeepalive?.addEventListener("change", async () => {
    await saveConfig({ ...state.config, sshKeepaliveEnabled: setSshKeepalive.checked }, true);
    render();
  });

  const setSshAutoReconnect = document.getElementById("set-ssh-auto-reconnect") as HTMLInputElement | null;
  setSshAutoReconnect?.addEventListener("change", async () => {
    setTerminalSshAutoReconnect(setSshAutoReconnect.checked);
    await saveConfig({ ...state.config, sshAutoReconnect: setSshAutoReconnect.checked }, true);
  });

  const wizDelayedAuto = document.getElementById("wiz-ts-delayed-auto") as HTMLInputElement | null;
  wizDelayedAuto?.addEventListener("change", () => {
    state.wizardDelayedAuto = wizDelayedAuto.checked;
  });

  const wizWatchdog = document.getElementById("wiz-ts-watchdog") as HTMLInputElement | null;
  wizWatchdog?.addEventListener("change", () => {
    state.wizardBootWatchdog = wizWatchdog.checked;
  });

  document.querySelectorAll<HTMLElement>("[data-ssh-keepalive-sec]").forEach((chip) => {
    chip.addEventListener("click", async () => {
      const secs = Number(chip.dataset.sshKeepaliveSec || "30");
      await saveConfig(
        {
          ...state.config,
          sshKeepaliveEnabled: true,
          sshKeepaliveIntervalSec: secs,
        },
        true
      );
      render();
    });
  });

  const setAutostart = document.getElementById("set-autostart") as HTMLInputElement | null;
  setAutostart?.addEventListener("change", async () => {
    const enabled = setAutostart.checked;
    await invoke("set_autostart_enabled", { enabled });
    state.autostart = enabled;
    showToast(t("msg.saved"));
  });

  const setCloseTray = document.getElementById("set-close-tray") as HTMLInputElement | null;
  setCloseTray?.addEventListener("change", async () => {
    await saveConfig({ ...state.config, closeToTray: setCloseTray.checked }, true);
  });

  const setAutoPing = document.getElementById("set-auto-ping") as HTMLInputElement | null;
  setAutoPing?.addEventListener("change", async () => {
    await saveConfig({ ...state.config, autoPingOnOpen: setAutoPing.checked }, true);
  });

  const setShowTips = document.getElementById("set-show-tips") as HTMLInputElement | null;
  setShowTips?.addEventListener("change", async () => {
    await saveConfig({ ...state.config, showStartupTips: setShowTips.checked }, true);
  });

  const setMirror = document.getElementById("set-mirror") as HTMLSelectElement | null;
  setMirror?.addEventListener("change", async () => {
    const preset = setMirror.value;
    const customWrap = document.getElementById("set-custom-mirror-wrap");
    if (customWrap) customWrap.classList.toggle("hidden", preset !== "custom");
    await saveConfig({ ...state.config, mirrorPreset: preset }, true);
  });

  const setCustomMirror = document.getElementById("set-custom-mirror") as HTMLInputElement | null;
  setCustomMirror?.addEventListener("change", async () => {
    await saveConfig({ ...state.config, customMirrorPrefix: setCustomMirror.value.trim() }, true);
  });

  const setAutoUpdate = document.getElementById("set-auto-update") as HTMLInputElement | null;
  setAutoUpdate?.addEventListener("change", async () => {
    await saveConfig({ ...state.config, autoCheckUpdates: setAutoUpdate.checked }, true);
  });

  const setAutoUpdateSched = document.getElementById("set-auto-update-schedule") as HTMLInputElement | null;
  setAutoUpdateSched?.addEventListener("change", async () => {
    await saveConfig(
      { ...state.config, autoUpdateScheduleEnabled: setAutoUpdateSched.checked },
      true
    );
    syncAutoUpdateTimer();
    render();
  });

  document.querySelectorAll<HTMLElement>("[data-update-interval]").forEach((chip) => {
    chip.addEventListener("click", async () => {
      const hours = Number(chip.dataset.updateInterval || "6");
      await saveConfig(
        {
          ...state.config,
          autoUpdateScheduleEnabled: true,
          autoUpdateIntervalHours: hours,
        },
        true
      );
      syncAutoUpdateTimer();
      render();
    });
  });

  const setPrerelease = document.getElementById("set-prerelease") as HTMLInputElement | null;
  setPrerelease?.addEventListener("change", async () => {
    await saveConfig({ ...state.config, includePrerelease: setPrerelease.checked }, true);
  });

  // Partitioned settings nav & extra bindings
  document.querySelectorAll<HTMLElement>("[data-settings-sec]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const sec = btn.dataset.settingsSec as SettingsSection;
      if (!sec) return;
      state.settingsSection = sec;
      state.vaultError = "";
      render();
      if (sec === "environment") {
        if (!state.netcheck && !state.netcheckLoading) {
          void refreshNetcheck();
        }
        if (!state.openssh) {
          void invoke<OpenSshStatus>("get_openssh_status").then((st) => {
            state.openssh = st;
            if (state.tab === "settings" && state.settingsSection === "environment") render();
          });
        }
        if (!state.rdpServer) {
          void invoke<RdpServerStatus>("get_rdp_server_status").then((st) => {
            state.rdpServer = st;
            if (state.tab === "settings" && state.settingsSection === "environment") render();
          });
        }
      }
      if (sec === "advanced") {
        void loadUserAccessStatus();
      }
      if (sec === "vault") {
        void invoke<DetectedEditor[]>("detect_external_editors")
    .then((list) => {
      state.detectedEditors = list;
      if (state.tab === "settings" && state.settingsSection === "environment") render();
    })
    .catch(() => {});

  void invoke<VaultSnapshot>("vault_get_snapshot").then((snap) => {
          state.vault = snap;
          if (state.tab === "settings" && state.settingsSection === "vault") render();
        });
      }
    });
  });

  const setTermFont = document.getElementById("set-term-font") as HTMLInputElement | null;
  setTermFont?.addEventListener("change", async () => {
    const size = Math.max(10, Math.min(24, Number(setTermFont.value) || 13));
    setTermFont.value = String(size);
    applyTerminalFontSize(size);
    await saveConfig({ ...state.config, terminalFontSize: size }, true);
  });

  const setSidebarDef = document.getElementById("set-sidebar-collapsed") as HTMLInputElement | null;
  setSidebarDef?.addEventListener("change", async () => {
    state.sidebarCollapsed = setSidebarDef.checked;
    await saveConfig({ ...state.config, sidebarCollapsed: setSidebarDef.checked }, true);
    render();
  });

  // Settings → Advanced: Multi-user access whitelist
  const setAccessEnabled = document.getElementById("set-access-enabled") as HTMLInputElement | null;
  setAccessEnabled?.addEventListener("change", () => {
    if (!state.userAccessDraft) return;
    state.userAccessDraft.enabled = setAccessEnabled.checked;
    if (
      setAccessEnabled.checked &&
      state.userAccessDraft.allowedUsers.length === 0 &&
      state.userAccess?.currentUser
    ) {
      state.userAccessDraft.allowedUsers = [state.userAccess.currentUser];
    }
    render();
  });
  document.querySelectorAll<HTMLInputElement>("[data-access-user]").forEach((chk) => {
    chk.addEventListener("change", () => {
      if (!state.userAccessDraft) return;
      const u = chk.dataset.accessUser ?? "";
      if (!u) return;
      if (chk.checked) {
        if (!state.userAccessDraft.allowedUsers.some((x) => sameOsUser(x, u))) {
          state.userAccessDraft.allowedUsers.push(u);
        }
      } else {
        state.userAccessDraft.allowedUsers = state.userAccessDraft.allowedUsers.filter(
          (x) => !sameOsUser(x, u)
        );
      }
      chk.closest(".access-user-chip")?.classList.toggle("selected", chk.checked);
    });
  });
  const setAccessExtra = document.getElementById("set-access-extra") as HTMLInputElement | null;
  setAccessExtra?.addEventListener("input", () => {
    if (state.userAccessDraft) state.userAccessDraft.extraUsers = setAccessExtra.value;
  });
  const setAccessShortcuts = document.getElementById("set-access-shortcuts") as HTMLInputElement | null;
  setAccessShortcuts?.addEventListener("change", () => {
    if (state.userAccessDraft) state.userAccessDraft.restrictShortcuts = setAccessShortcuts.checked;
  });

  // Settings → Advanced: SFTP side-pane download preferences
  const setSftpDlDir = document.getElementById("set-sftp-dl-dir") as HTMLInputElement | null;
  setSftpDlDir?.addEventListener("change", async () => {
    const val = setSftpDlDir.value.trim();
    const nextNoPrompt = val.length > 0 ? !!state.config.sftpDownloadNoPrompt : false;
    await saveConfig(
      { ...state.config, sftpDownloadDir: val, sftpDownloadNoPrompt: nextNoPrompt },
      true
    );
    if (!val && state.config.sftpDownloadNoPrompt === false) render();
  });
  const setSftpDlNoPrompt = document.getElementById("set-sftp-dl-noprompt") as HTMLInputElement | null;
  setSftpDlNoPrompt?.addEventListener("change", async () => {
    const wantOn = setSftpDlNoPrompt.checked;
    const effective = (setSftpDlDir?.value ?? state.config.sftpDownloadDir ?? state.defaultDownloadDir).trim();
    if (wantOn && !effective) {
      setSftpDlNoPrompt.checked = false;
      showToast(t("settings.adv.sftp_dl_global_empty_err"), true);
      return;
    }
    await saveConfig(
      {
        ...state.config,
        sftpDownloadDir: effective,
        sftpDownloadNoPrompt: wantOn,
      },
      true
    );
  });
  document.querySelectorAll<HTMLInputElement>("[data-sftp-sess-dir]").forEach((inp) => {
    inp.addEventListener("change", async () => {
      const k = inp.dataset.sftpSessDir;
      if (!k) return;
      const cur = state.config.sftpSessionDownloadPrefs?.[k] ?? { downloadDir: "", noPrompt: false };
      const next = {
        ...(state.config.sftpSessionDownloadPrefs ?? {}),
        [k]: { ...cur, downloadDir: inp.value.trim() },
      };
      await saveConfig({ ...state.config, sftpSessionDownloadPrefs: next }, true);
    });
  });
  document.querySelectorAll<HTMLInputElement>("[data-sftp-sess-noprompt]").forEach((chk) => {
    chk.addEventListener("change", async () => {
      const k = chk.dataset.sftpSessNoprompt;
      if (!k) return;
      const cur = state.config.sftpSessionDownloadPrefs?.[k] ?? { downloadDir: "", noPrompt: false };
      const next = {
        ...(state.config.sftpSessionDownloadPrefs ?? {}),
        [k]: { ...cur, noPrompt: chk.checked },
      };
      await saveConfig({ ...state.config, sftpSessionDownloadPrefs: next }, true);
    });
  });
  document.querySelectorAll<HTMLElement>("[data-sftp-sess-browse]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const k = btn.dataset.sftpSessBrowse;
      if (!k) return;
      const cur = state.config.sftpSessionDownloadPrefs?.[k] ?? { downloadDir: "", noPrompt: false };
      const initDir = cur.downloadDir || state.config.sftpDownloadDir || state.defaultDownloadDir || null;
      const picked = await invoke<string | null>("pick_local_folder", { initialDir: initDir });
      if (!picked) return;
      const next = {
        ...(state.config.sftpSessionDownloadPrefs ?? {}),
        [k]: { ...cur, downloadDir: picked },
      };
      await saveConfig({ ...state.config, sftpSessionDownloadPrefs: next }, true);
      render();
    });
  });

  const setOpenSshTsFw = document.getElementById("set-openssh-tsfw") as HTMLInputElement | null;
  setOpenSshTsFw?.addEventListener("change", () => {
    state.opensshTailscaleOnlyFw = setOpenSshTsFw.checked;
  });

  const setRdpTsFw = document.getElementById("set-rdp-tsfw") as HTMLInputElement | null;
  setRdpTsFw?.addEventListener("change", () => {
    state.rdpTailscaleOnlyFw = setRdpTsFw.checked;
  });

  const vkKeyPicker = document.getElementById("vk-key-picker") as HTMLSelectElement | null;
  vkKeyPicker?.addEventListener("change", () => {
    const picked = vkKeyPicker.value;
    if (!picked) return;
    const pathInp = document.getElementById("vk-path") as HTMLInputElement | null;
    if (pathInp) pathInp.value = picked;
    const nickInp = document.getElementById("vk-nick") as HTMLInputElement | null;
    if (nickInp && !nickInp.value.trim()) {
      const base = picked.split(/[\\/]/).pop() ?? "";
      if (base) nickInp.value = base;
    }
  });

  // Host alias modal actions
  document.getElementById("alias-modal-backdrop")?.addEventListener("click", (e) => {
    if ((e.target as HTMLElement).id === "alias-modal-backdrop") {
      state.aliasModal = null;
      render();
    }
  });
  document.querySelectorAll<HTMLElement>("[data-alias-close]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.aliasModal = null;
      render();
    });
  });
  document.getElementById("host-alias-reset")?.addEventListener("click", async () => {
    const m = state.aliasModal;
    state.aliasModal = null;
    if (m) await setHostAlias(m.key, "", m.original);
    else render();
  });
  document.getElementById("host-alias-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const m = state.aliasModal;
    const inp = document.getElementById("host-alias-input") as HTMLInputElement | null;
    const val = inp?.value ?? "";
    state.aliasModal = null;
    if (m) await setHostAlias(m.key, val, m.original);
    else render();
  });

  // Dashboard quick history picker modal
  document.getElementById("picker-modal-backdrop")?.addEventListener("click", (e) => {
    if ((e.target as HTMLElement).id === "picker-modal-backdrop") {
      state.dashboardPicker = null;
      render();
    }
  });
  document.querySelectorAll<HTMLElement>("[data-picker-close]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.dashboardPicker = null;
      render();
    });
  });
  document.querySelectorAll<HTMLElement>("[data-picker-active-id]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const picker = state.dashboardPicker;
      const sid = btn.dataset.pickerActiveId;
      state.dashboardPicker = null;
      if (!picker || !sid) {
        render();
        return;
      }
      if (picker.kind === "transfer") {
        state.tab = "transfer";
        render(true);
        openFileTransferForSession(sid);
      } else {
        render();
        activateActiveSshSession(sid);
      }
    });
  });
  document.querySelectorAll<HTMLElement>("[data-picker-saved-id]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const picker = state.dashboardPicker;
      const savedId = btn.dataset.pickerSavedId;
      state.dashboardPicker = null;
      render();
      if (!picker || !savedId) return;
      const sess = state.vault.sessions.find((s) => s.id === savedId);
      if (!sess) return;
      if (picker.kind === "rdp") {
        void launchSavedRdpSession(sess);
        return;
      }
      if (picker.kind === "ssh") {
        void launchSavedSshSession(sess);
        return;
      }
      const sid = await connectSavedSshForTransfer(sess);
      if (sid) {
        state.tab = "transfer";
        render(true);
        openFileTransferForSession(sid);
      } else {
        void openTerminalConnectModal({
          protocol: "ssh",
          hostname: sess.hostname || picker.peer.hostname,
          ip: sess.host,
          port: sess.port,
          username: sess.username || undefined,
          label: sess.label || undefined,
          credentialId: sess.credentialId || undefined,
          deviceKeyId: sess.deviceKeyId || undefined,
          isCustomHost: sess.isCustomHost,
          linkedHost: sess.linkedHost ?? null,
          onConnected: (newSid) => {
            state.tab = "transfer";
            render(true);
            openFileTransferForSession(newSid);
          },
        });
      }
    });
  });
  document.querySelectorAll<HTMLElement>("[data-picker-rd-ft]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const picker = state.dashboardPicker;
      state.dashboardPicker = null;
      render();
      if (!picker) return;
      const rdPort =
        state.config.peerPorts[picker.peer.hostname] ??
        picker.peer.effectivePort ??
        state.config.defaultPort;
      const res = await invoke<ActionResult>("connect_rustdesk_file_transfer", {
        ip: picker.peer.tailscaleIp,
        port: rdPort,
      });
      showToast(
        res.success
          ? t("msg.rd_ft_launching", { target: `${picker.peer.tailscaleIp}:${rdPort}` })
          : res.details
          ? `${res.message} (${res.details})`
          : res.message,
        !res.success
      );
    });
  });
  document.querySelectorAll<HTMLElement>("[data-picker-new]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const picker = state.dashboardPicker;
      state.dashboardPicker = null;
      render();
      if (!picker) return;
      const { kind, peer } = picker;
      if (kind === "rdp") {
        void openRdpConnectModal({
          hostname: peer.hostname,
          ip: peer.tailscaleIp,
          port: state.config.peerRdpPorts?.[peer.hostname] ?? 3389,
        });
      } else if (kind === "ssh") {
        void openTerminalConnectModal({
          hostname: peer.hostname,
          ip: peer.tailscaleIp,
          port: state.config.peerSshPorts?.[peer.hostname] ?? 22,
        });
      } else {
        void openTerminalConnectModal({
          protocol: "ssh",
          hostname: peer.hostname,
          ip: peer.tailscaleIp,
          port: state.config.peerSshPorts?.[peer.hostname] ?? 22,
          isCustomHost: false,
          onConnected: (sid) => {
            state.tab = "transfer";
            render(true);
            openFileTransferForSession(sid);
          },
        });
      }
    });
  });

  // Headless click-guard modal actions
  document.getElementById("headless-modal-backdrop")?.addEventListener("click", (e) => {
    if ((e.target as HTMLElement).id === "headless-modal-backdrop") {
      state.headlessConfirmPeer = null;
      render();
    }
  });
  document.querySelectorAll<HTMLElement>("[data-headless-act]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const act = btn.dataset.headlessAct;
      const peer = state.headlessConfirmPeer;
      state.headlessConfirmPeer = null;
      render();
      if (!peer) return;
      if (act === "force-direct") {
        await launchDirectRustDesk(peer);
      } else if (act === "use-rdp") {
        const port = state.config.peerRdpPorts?.[peer.hostname] ?? 3389;
        const matching = state.vault.sessions
          .filter(
            (s) =>
              s.protocol === "rdp" &&
              (s.host === peer.tailscaleIp ||
                s.hostname === peer.hostname ||
                s.linkedHost === peer.hostname)
          )
          .sort((a, b) => {
            const aHasCred = Number(!!a.credentialId);
            const bHasCred = Number(!!b.credentialId);
            if (bHasCred !== aHasCred) return bHasCred - aHasCred;
            return (b.updatedAt || 0) - (a.updatedAt || 0);
          });
        const savedRdp = matching[0];
        void openRdpConnectModal({
          hostname: peer.hostname,
          ip: peer.tailscaleIp,
          port,
          username: savedRdp?.username || undefined,
          credentialId: savedRdp?.credentialId || undefined,
        });
      }
    });
  });

  // Vault auto-lock policy form
  document.querySelectorAll<HTMLInputElement>("input[name='vp-mode']").forEach((radio) => {
    radio.addEventListener("change", () => {
      const isTimeout = radio.value === "timeout";
      document.getElementById("vp-timeout-box")?.classList.toggle("hidden", !isTimeout);
      document.getElementById("vp-trigger-box")?.classList.toggle("hidden", isTimeout);
    });
  });
  document.querySelectorAll<HTMLElement>("[data-vp-preset]").forEach((chip) => {
    chip.addEventListener("click", () => {
      const mins = Number(chip.dataset.vpPreset || "60");
      const inp = document.getElementById("vp-minutes") as HTMLInputElement | null;
      if (inp) inp.value = String(mins);
      document.querySelectorAll("[data-vp-preset]").forEach((el) => el.classList.remove("active"));
      chip.classList.add("active");
    });
  });
  document.getElementById("vault-policy-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const mode =
      (document.querySelector<HTMLInputElement>("input[name='vp-mode']:checked")?.value ?? "timeout") as
        | "timeout"
        | "trigger";
    const timeoutMinutes = Number((document.getElementById("vp-minutes") as HTMLInputElement | null)?.value ?? "60");
    const lockOnHide = (document.getElementById("vp-on-hide") as HTMLInputElement | null)?.checked ?? false;
    const lockOnBlur = (document.getElementById("vp-on-blur") as HTMLInputElement | null)?.checked ?? false;
    const lockOnClose = (document.getElementById("vp-on-close") as HTMLInputElement | null)?.checked ?? false;
    const allowLaunchWhileLocked = (document.getElementById("vp-allow-launch") as HTMLInputElement | null)?.checked ?? false;
    if (mode === "timeout" && (!Number.isInteger(timeoutMinutes) || timeoutMinutes < 1 || timeoutMinutes > 43200)) {
      showToast(t("vault.err_timeout_range"), true);
      return;
    }
    if (mode === "trigger" && !(lockOnHide || lockOnBlur || lockOnClose)) {
      showToast(t("vault.err_trigger_empty"), true);
      return;
    }
    try {
      state.vault = await invoke<VaultSnapshot>("vault_set_lock_policy", {
        policy: {
          mode,
          timeoutMinutes: Math.max(1, Math.min(43200, timeoutMinutes || 60)),
          lockOnHide,
          lockOnBlur,
          lockOnClose,
          allowLaunchWhileLocked,
        },
      });
      showToast(t("msg.saved"));
      render();
    } catch (err) {
      showToast(String(err), true);
    }
  });

  // One-time eye toggle in Vault / Settings modals
  document.querySelectorAll<HTMLElement>("[data-main-eye]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const inp = document.getElementById(btn.dataset.mainEye ?? "") as HTMLInputElement | null;
      if (!inp) return;
      const show = inp.type === "password";
      inp.type = show ? "text" : "password";
      btn.innerHTML = show ? ICONS.eyeOff : ICONS.eye;
    });
  });

  // Vault controls & forms
  document.querySelectorAll<HTMLElement>("[data-vault-action]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const act = btn.dataset.vaultAction;
      state.vaultError = "";
      if (act === "close-modal") {
        state.vaultModal = null;
        state.vaultEditId = null;
        render();
      } else if (act === "open-add-cred") {
        state.vaultEditId = null;
        state.vaultModal = "cred";
        render();
      } else if (act === "open-add-key") {
        state.vaultEditId = null;
        try {
          state.localSshKeys = await invoke<string[]>("list_local_ssh_keys");
        } catch {
          state.localSshKeys = [];
        }
        state.vaultModal = "key";
        render();
      } else if (act === "open-enable-master") {
        state.vaultModal = "enableMaster";
        render();
      } else if (act === "open-change-master") {
        state.vaultModal = "changeMaster";
        render();
      } else if (act === "open-disable-master") {
        state.vaultModal = "disableMaster";
        render();
      } else if (act === "open-export-backup") {
        state.vaultError = "";
        state.vaultModal = "exportBackup";
        render();
      } else if (act === "open-import-backup") {
        state.vaultError = "";
        state.vaultBackupPath = "";
        state.vaultModal = "importBackup";
        render();
      } else if (act === "pick-import-file") {
        const picked = await invoke<string | null>("pick_vault_backup_open_path");
        if (picked) {
          state.vaultBackupPath = picked;
          const inp = document.getElementById("vb-path") as HTMLInputElement | null;
          if (inp) inp.value = picked;
        }
      } else if (act === "lock") {
        try {
          state.vault = await invoke<VaultSnapshot>("vault_lock");
          showToast(
            state.vault.status.lockState === "softLocked"
              ? t("vault.status_soft_locked")
              : t("vault.status_locked")
          );
          render();
        } catch (err) {
          showToast(String(err), true);
        }
      } else if (act === "hard-lock") {
        try {
          state.vault = await invoke<VaultSnapshot>("vault_hard_lock");
          showToast(t("vault.status_locked"));
          render();
        } catch (err) {
          showToast(String(err), true);
        }
      }
    });
  });

  document.getElementById("vault-modal-backdrop")?.addEventListener("click", (e) => {
    if ((e.target as HTMLElement).id === "vault-modal-backdrop") {
      state.vaultModal = null;
      state.vaultEditId = null;
      state.vaultError = "";
      render();
    }
  });

  document.querySelectorAll<HTMLElement>("[data-vault-edit-cred]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.vaultEditId = btn.dataset.vaultEditCred ?? null;
      state.vaultModal = "cred";
      state.vaultError = "";
      render();
    });
  });

  document.querySelectorAll<HTMLElement>("[data-vault-del-cred]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.vaultDelCred;
      if (!id || !window.confirm(t("term.home_delete_confirm"))) return;
      try {
        state.vault = await invoke<VaultSnapshot>("vault_delete_credential", { id });
        render();
      } catch (err) {
        showToast(String(err), true);
      }
    });
  });

  document.querySelectorAll<HTMLElement>("[data-vault-edit-key]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      state.vaultEditId = btn.dataset.vaultEditKey ?? null;
      try {
        state.localSshKeys = await invoke<string[]>("list_local_ssh_keys");
      } catch {
        state.localSshKeys = [];
      }
      state.vaultModal = "key";
      state.vaultError = "";
      render();
    });
  });

  document.querySelectorAll<HTMLElement>("[data-vault-del-key]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.vaultDelKey;
      if (!id || !window.confirm(t("term.home_delete_confirm"))) return;
      try {
        state.vault = await invoke<VaultSnapshot>("vault_delete_device_key", { id });
        render();
      } catch (err) {
        showToast(String(err), true);
      }
    });
  });

  document.getElementById("vault-unlock-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const pwd = (document.getElementById("vault-unlock-pwd") as HTMLInputElement | null)?.value ?? "";
    try {
      state.vault = await invoke<VaultSnapshot>("vault_unlock", { masterPassword: pwd });
      state.vaultError = "";
      showToast(t("vault.unlocked_toast"));
      render();
    } catch (err) {
      state.vaultError = String(err);
      render();
    }
  });

  document.getElementById("vault-cred-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const nickname = (document.getElementById("vc-nick") as HTMLInputElement | null)?.value.trim() ?? "";
    const username = (document.getElementById("vc-user") as HTMLInputElement | null)?.value.trim() ?? "";
    const password = (document.getElementById("vc-pwd") as HTMLInputElement | null)?.value ?? "";
    try {
      state.vault = await invoke<VaultSnapshot>("vault_save_credential", {
        input: {
          id: state.vaultEditId,
          nickname,
          username,
          password: password || null,
        },
      });
      state.vaultModal = null;
      state.vaultEditId = null;
      state.vaultError = "";
      showToast(t("msg.saved"));
      render();
    } catch (err) {
      state.vaultError = String(err);
      render();
    }
  });

  document.getElementById("vault-key-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const nickname = (document.getElementById("vk-nick") as HTMLInputElement | null)?.value.trim() ?? "";
    const host = (document.getElementById("vk-host") as HTMLInputElement | null)?.value.trim() ?? "";
    const username = (document.getElementById("vk-user") as HTMLInputElement | null)?.value.trim() ?? "";
    const keyPath = (document.getElementById("vk-path") as HTMLInputElement | null)?.value.trim() ?? "";
    const passphrase = (document.getElementById("vk-pass") as HTMLInputElement | null)?.value ?? "";
    try {
      state.vault = await invoke<VaultSnapshot>("vault_save_device_key", {
        input: {
          id: state.vaultEditId,
          nickname,
          host,
          username,
          keyPath,
          passphrase: passphrase || null,
        },
      });
      state.vaultModal = null;
      state.vaultEditId = null;
      state.vaultError = "";
      showToast(t("msg.saved"));
      render();
    } catch (err) {
      state.vaultError = String(err);
      render();
    }
  });

  document.getElementById("vault-master-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const cur = (document.getElementById("vm-cur") as HTMLInputElement | null)?.value ?? "";
    const next = (document.getElementById("vm-new") as HTMLInputElement | null)?.value ?? "";
    try {
      if (state.vaultModal === "enableMaster") {
        state.vault = await invoke<VaultSnapshot>("vault_enable_master", { newPassword: next });
      } else if (state.vaultModal === "changeMaster") {
        state.vault = await invoke<VaultSnapshot>("vault_change_master", {
          currentPassword: cur,
          newPassword: next,
        });
      } else {
        state.vault = await invoke<VaultSnapshot>("vault_disable_master", {
          currentPassword: cur,
        });
      }
      state.vaultModal = null;
      state.vaultError = "";
      showToast(t("msg.saved"));
      render();
    } catch (err) {
      state.vaultError = String(err);
      render();
    }
  });

  document.getElementById("vault-export-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const p1 = (document.getElementById("vb-pwd") as HTMLInputElement | null)?.value ?? "";
    const p2 = (document.getElementById("vb-pwd2") as HTMLInputElement | null)?.value ?? "";
    if (p1.length < 6) {
      state.vaultError = "Backup password must be at least 6 characters.";
      render();
      return;
    }
    if (p1 !== p2) {
      state.vaultError = "Passwords do not match.";
      render();
      return;
    }
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const dest = await invoke<string | null>("pick_vault_backup_save_path", {
      defaultName: `rustdesk-tailscale-vault-${stamp}.rtvault`,
    });
    if (!dest) return;
    try {
      const saved = await invoke<string>("vault_export_backup", {
        password: p1,
        destPath: dest,
      });
      state.vaultModal = null;
      state.vaultError = "";
      showToast(t("vault.backup_exported", { path: saved }));
      render();
    } catch (err) {
      state.vaultError = String(err);
      render();
    }
  });

  document.getElementById("vault-import-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const srcPath = (document.getElementById("vb-path") as HTMLInputElement | null)?.value.trim() ?? "";
    const pwd = (document.getElementById("vb-imp-pwd") as HTMLInputElement | null)?.value ?? "";
    if (!srcPath || !pwd) return;
    try {
      const res = await invoke<{
        snapshot: VaultSnapshot;
        addedCredentials: number;
        addedDeviceKeys: number;
        addedSessions: number;
      }>("vault_import_backup", {
        password: pwd,
        srcPath,
      });
      state.vault = res.snapshot;
      const cfg = await invoke<AppConfig>("get_app_config");
      state.config = { ...state.config, peerAliases: cfg.peerAliases ?? {} };
      state.vaultModal = null;
      state.vaultBackupPath = "";
      state.vaultError = "";
      void probeCustomEndpoints();
      showToast(
        t("vault.backup_imported", {
          creds: res.addedCredentials,
          keys: res.addedDeviceKeys,
          sessions: res.addedSessions,
        })
      );
      render();
    } catch (err) {
      state.vaultError = String(err);
      render();
    }
  });

  // Wizard input bindings
  document.querySelectorAll<HTMLInputElement>("input[name='wiz-net-mode']").forEach((radio) => {
    radio.addEventListener("change", () => {
      const next = radio.value as "tailscale" | "selfHosted" | "preserve";
      state.wizardNetMode = next;
      if (next === "selfHosted") {
        state.wizardServerMode = "update";
        state.wizardEnableDirect = false;
        state.wizardStrictFw = false;
      } else if (next === "tailscale") {
        state.wizardServerMode = state.wizardClearSelfHosted ? "clear" : "preserve";
        state.wizardEnableDirect = true;
        state.wizardStrictFw = true;
      } else {
        state.wizardServerMode = "preserve";
      }
      render();
    });
  });
  const wizClearSh = document.getElementById("wiz-clear-self-hosted") as HTMLInputElement | null;
  wizClearSh?.addEventListener("change", () => {
    state.wizardClearSelfHosted = wizClearSh.checked;
    state.wizardServerMode = wizClearSh.checked ? "clear" : "preserve";
  });
  const wizRdCustomPath = document.getElementById("wiz-rd-custom-path") as HTMLInputElement | null;
  wizRdCustomPath?.addEventListener("input", () => (state.wizardRdPathDraft = wizRdCustomPath.value));

  const setPrivacy = document.getElementById("set-privacy-mode") as HTMLSelectElement | null;
  setPrivacy?.addEventListener("change", async () => {
    if (state.busy) return;
    const raw = setPrivacy.value;
    const nextVal: "off" | "overlay" | "black" =
      raw === "overlay" || raw === "black" ? raw : "off";
    const envNow = state.overview;
    const port = envNow?.rustdesk.directAccessPort ?? state.config.defaultPort ?? 21118;
    const opts: RustDeskDeployOptions = {
      enableDirectIp: envNow?.rustdesk.directIpEnabled ?? state.wizardEnableDirect,
      directPort: port,
      applyTailscaleFirewall: false,
      disableBroadFirewallRules: false,
      serverConfigAction: { type: "preserve" },
      allowRemoteConfigModification: null,
      verificationMethod: null,
      permanentPassword: null,
      enablePrivacyMode: nextVal !== "off",
      privacyModeImpl:
        nextVal === "overlay"
          ? "privacy_mode_impl_exclude_from_capture"
          : nextVal === "black" && envNow?.os === "windows"
          ? "privacy_mode_impl_virtual_display"
          : null,
    };
    state.wizardPrivacyMode = nextVal;
    state.busy = true;
    state.activeAction = "apply-privacy-mode";
    render();
    try {
      const res = await invoke<ActionResult>("deploy_rustdesk_config", { opts });
      await handleActionResult(res);
    } finally {
      state.busy = false;
      state.activeAction = null;
      syncPrivacyModeFromEnv(state.overview);
      render();
    }
  });

  const setAutoPrivacyConnect = document.getElementById("set-auto-privacy-connect") as HTMLInputElement | null;
  setAutoPrivacyConnect?.addEventListener("change", async () => {
    if (state.busy) return;
    const enabled = setAutoPrivacyConnect.checked;
    state.busy = true;
    state.activeAction = "set-auto-privacy-connect";
    render();
    try {
      const res = await invoke<ActionResult>("set_viewer_auto_privacy", { enabled });
      if (res.success) {
        state.config = { ...state.config, autoRequestPrivacyOnConnect: enabled };
        showToast(res.message);
      } else {
        showToast(res.details ? `${res.message} — ${res.details}` : res.message, true);
      }
    } catch (err) {
      showToast(String(err), true);
    } finally {
      state.busy = false;
      state.activeAction = null;
      render();
    }
  });

  const wizDirect = document.getElementById("wiz-enable-direct") as HTMLInputElement | null;
  wizDirect?.addEventListener("change", () => (state.wizardEnableDirect = wizDirect.checked));

  const wizPort = document.getElementById("wiz-port") as HTMLInputElement | null;
  wizPort?.addEventListener("change", () => (state.wizardPort = Number(wizPort.value) || 21118));

  const wizFw = document.getElementById("wiz-strict-fw") as HTMLInputElement | null;
  wizFw?.addEventListener("change", () => (state.wizardStrictFw = wizFw.checked));

  const wizBroad = document.getElementById("wiz-disable-broad") as HTMLInputElement | null;
  wizBroad?.addEventListener("change", () => (state.wizardDisableBroadFw = wizBroad.checked));

  document.querySelectorAll<HTMLInputElement>("input[name='wiz-server-mode']").forEach((radio) => {
    radio.addEventListener("change", () => {
      state.wizardServerMode = radio.value as "preserve" | "update" | "clear";
      const box = document.getElementById("wiz-server-fields");
      if (box) {
        box.classList.toggle("hidden", state.wizardServerMode !== "update");
      }
    });
  });

  const wizIdSrv = document.getElementById("wiz-id-server") as HTMLInputElement | null;
  wizIdSrv?.addEventListener("input", () => (state.wizardIdServer = wizIdSrv.value));
  const wizRelaySrv = document.getElementById("wiz-relay-server") as HTMLInputElement | null;
  wizRelaySrv?.addEventListener("input", () => (state.wizardRelayServer = wizRelaySrv.value));
  const wizApiSrv = document.getElementById("wiz-api-server") as HTMLInputElement | null;
  wizApiSrv?.addEventListener("input", () => (state.wizardApiServer = wizApiSrv.value));
  const wizKey = document.getElementById("wiz-key") as HTMLInputElement | null;
  wizKey?.addEventListener("input", () => (state.wizardKey = wizKey.value));
  const wizPwd = document.getElementById("wiz-permanent-pwd") as HTMLInputElement | null;
  wizPwd?.addEventListener("input", () => {
    state.wizardPermanentPassword = wizPwd.value;
    const hint = document.getElementById("wiz-pwd-rule-hint");
    if (hint) {
      if (wizPwd.value.length === 0) {
        hint.textContent = t("wizard.step3.pwd_rules");
        hint.style.color = "var(--text-muted)";
      } else if (validatePermanentPassword(wizPwd.value)) {
        hint.textContent = t("wizard.step3.pwd_valid");
        hint.style.color = "var(--ok)";
      } else {
        hint.textContent = t("wizard.step3.pwd_rules");
        hint.style.color = "var(--err)";
      }
    }
  });
  const wizVerify = document.getElementById("wiz-verify-method") as HTMLSelectElement | null;
  wizVerify?.addEventListener("change", () => (state.wizardVerificationMethod = wizVerify.value));
  const wizAllowCfg = document.getElementById("wiz-allow-remote-cfg") as HTMLInputElement | null;
  wizAllowCfg?.addEventListener("change", () => (state.wizardAllowRemoteCfg = wizAllowCfg.checked));
  const wizPrivacy = document.getElementById("wiz-privacy-mode") as HTMLSelectElement | null;
  wizPrivacy?.addEventListener("change", () => {
    const val = wizPrivacy.value;
    state.wizardPrivacyMode = val === "overlay" || val === "black" ? val : "off";
    render();
  });

  const guideBackdrop = document.getElementById("guide-modal-backdrop");
  guideBackdrop?.addEventListener("click", (e) => {
    if (e.target === guideBackdrop) {
      state.showOnboardingGuide = false;
      render();
    }
  });

  document.querySelectorAll<HTMLElement>("#main-mount [data-action], #modal-mount [data-action]").forEach((el) => {
    el.addEventListener("click", async () => {
      const action = el.dataset.action;
      if (!action) return;

      if (action === "quit-app") {
        await invoke("exit_application");
        return;
      }
      if (action === "toggle-sidebar") {
        // Runtime toggle only — preserves the user's "Collapse sidebar by default" setting.
        state.sidebarCollapsed = !state.sidebarCollapsed;
        render();
        return;
      }
      if (action === "cycle-lang") {
        if (state.locales.length === 0) return;
        const activeCode = getActiveLocaleCode();
        const curIdx = state.locales.findIndex((l) => l.code === activeCode);
        const nextLoc = state.locales[(curIdx + 1) % state.locales.length];
        await loadLocale(nextLoc.code);
        await saveConfig({ ...state.config, language: nextLoc.code });
        render();
        return;
      }
      if (action === "toggle-generic-rules") {
        state.showGenericRules = !state.showGenericRules;
        render();
        return;
      }
      if (action === "refresh") {
        bootPollAttempts = 0;
        sshDisplayProbedHosts.clear();
        await refreshAll({ pingPeers: true });
        return;
      }
      if (action === "run-netcheck") {
        void refreshNetcheck();
        return;
      }
      if (action === "diag-close-preview") {
        state.diagPreviewReport = null;
        render();
        return;
      }
      if (action === "diag-copy-report") {
        if (state.diagReportBusy) return;
        const cached =
          state.diagPreviewReport && state.diagPreviewReport.sanitized === state.diagSanitize
            ? state.diagPreviewReport
            : null;
        if (cached) {
          await navigator.clipboard.writeText(cached.markdown);
          showToast(t("diag.report.copied"));
          return;
        }
        state.diagReportBusy = true;
        render();
        try {
          const rep = await generateDiagReport();
          await navigator.clipboard.writeText(rep.markdown);
          showToast(t("diag.report.copied"));
        } catch (err) {
          showToast(t("diag.report.failed", { err: String(err) }), true);
        } finally {
          state.diagReportBusy = false;
          render();
        }
        return;
      }
      if (action === "diag-export-file") {
        if (state.diagReportBusy) return;
        state.diagReportBusy = true;
        render();
        try {
          const savePath = await invoke<string | null>("pick_diagnostic_save_path", {
            defaultName: null,
          });
          if (!savePath) {
            return;
          }
          const rep =
            state.diagPreviewReport && state.diagPreviewReport.sanitized === state.diagSanitize
              ? state.diagPreviewReport
              : await generateDiagReport();
          const res = await invoke<ActionResult>("save_diagnostic_report", {
            path: savePath,
            content: rep.markdown,
          });
          if (res.success) {
            showToast(t("diag.report.saved", { path: res.details || savePath }));
          } else {
            showToast(t("diag.report.failed", { err: res.message }), true);
          }
        } catch (err) {
          showToast(t("diag.report.failed", { err: String(err) }), true);
        } finally {
          state.diagReportBusy = false;
          render();
        }
        return;
      }
      if (action === "diag-preview-report") {
        if (state.diagReportBusy) return;
        state.diagReportBusy = true;
        render();
        try {
          state.diagPreviewReport = await generateDiagReport();
        } catch (err) {
          showToast(t("diag.report.failed", { err: String(err) }), true);
        } finally {
          state.diagReportBusy = false;
          render();
        }
        return;
      }
      if (action === "refresh-diag") {
        bootPollAttempts = 0;
        void refreshDiagnostics();
        void probeCustomEndpoints();
        await refreshAll({ pingPeers: true });
        return;
      }
      if (action === "open-power") {
        await invoke("open_power_settings");
        return;
      }
      if (action === "open-rd") {
        await invoke("open_rustdesk_app");
        return;
      }
      if (action === "refresh-openssh") {
        try {
          state.openssh = await invoke<OpenSshStatus>("get_openssh_status");
          render();
        } catch (err) {
          showToast(String(err), true);
        }
        return;
      }
      if (action === "install-openssh") {
        state.opensshInstalling = true;
        render();
        try {
          const res = await invoke<ActionResult>("install_openssh_server", {
            tailscaleOnlyFw: state.opensshTailscaleOnlyFw,
          });
          await handleActionResult(res, false);
          state.openssh = await invoke<OpenSshStatus>("get_openssh_status");
        } catch (err) {
          showToast(String(err), true);
        } finally {
          state.opensshInstalling = false;
          render();
        }
        return;
      }
      if (action === "refresh-rdp") {
        try {
          state.rdpServer = await invoke<RdpServerStatus>("get_rdp_server_status");
          render();
        } catch (err) {
          showToast(String(err), true);
        }
        return;
      }
      if (action === "install-rdp") {
        state.rdpInstalling = true;
        render();
        try {
          const res = await invoke<ActionResult>("install_rdp_server", {
            tailscaleOnlyFw: state.rdpTailscaleOnlyFw,
          });
          await handleActionResult(res, false);
          state.rdpServer = await invoke<RdpServerStatus>("get_rdp_server_status");
        } catch (err) {
          showToast(String(err), true);
        } finally {
          state.rdpInstalling = false;
          render();
        }
        return;
      }
      if (action === "open-locales") {
        await invoke("open_locales_dir");
        return;
      }
      if (action === "apply-user-access") {
        if (!state.userAccessDraft) return;
        const extra = state.userAccessDraft.extraUsers
          .split(/[,，]/)
          .map((x) => x.trim())
          .filter(Boolean);
        const merged = dedupeOsUsers([...state.userAccessDraft.allowedUsers, ...extra]);
        if (state.userAccessDraft.enabled && merged.length === 0) {
          showToast(t("settings.adv.access_empty_err"), true);
          return;
        }
        state.userAccessApplying = true;
        render();
        try {
          const res = await invoke<ActionResult>("apply_user_access_policy", {
            policy: {
              enabled: state.userAccessDraft.enabled,
              allowedUsers: merged,
              restrictShortcuts: state.userAccessDraft.restrictShortcuts,
            },
          });
          await handleActionResult(res, false);
          if (res.success) {
            await loadUserAccessStatus();
          }
        } catch (err) {
          showToast(String(err), true);
        } finally {
          state.userAccessApplying = false;
          render();
        }
        return;
      }
      if (action === "open-config-dir") {
        if (state.runtime?.configDir) {
          await invoke("local_fs_open_folder", { path: state.runtime.configDir });
        }
        return;
      }
      if (action === "browse-sftp-dl-dir") {
        const initDir = state.config.sftpDownloadDir || state.defaultDownloadDir || null;
        const picked = await invoke<string | null>("pick_local_folder", { initialDir: initDir });
        if (picked) {
          await saveConfig({ ...state.config, sftpDownloadDir: picked }, true);
          render();
        }
        return;
      }
      if (action === "reset-sftp-dl-dir") {
        if (state.defaultDownloadDir) {
          await saveConfig({ ...state.config, sftpDownloadDir: state.defaultDownloadDir }, true);
          render();
        }
        return;
      }
      if (action === "reload-locales") {
        state.locales = await loadLocalesList();
        await loadLocale(state.config.language);
        showToast(t("msg.locales_reloaded", { count: state.locales.length }));
        render();
        return;
      }
      if (action === "check-update") {
        await runUpdateCheck(false);
        return;
      }
      if (action === "apply-update") {
        const up = state.updateResult;
        if (!up?.assetUrl || !up?.assetName) return;
        state.busy = true;
        state.activeAction = "apply-update";
        render();
        showToast(t("msg.update_downloading"));
        try {
          const res = await invoke<ActionResult>("download_and_apply_update", {
            assetUrl: up.assetUrl,
            assetName: up.assetName,
            sha256sumsUrl: up.sha256sumsUrl,
          });
          if (!res.success) {
            await handleActionResult(res, false);
          }
        } finally {
          state.busy = false;
          state.activeAction = null;
          render();
        }
        return;
      }
      if (action === "connect-id") {
        const id = state.selfHostedIdInput.trim();
        if (!id) {
          showToast(t("msg.error_empty_id"), true);
          return;
        }
        const res = await invoke<ActionResult>("connect_rustdesk_id", { id });
        showToast(res.success ? t("msg.connecting", { target: id }) : res.message, !res.success);
        return;
      }
      if (action === "install-ts") {
        state.busy = true;
        state.activeAction = "install-ts";
        render();
        showToast(t("msg.install_running"));
        try {
          const res = await invoke<ActionResult>("install_tailscale");
          await handleActionResult(res);
          if (res.success) {
            state.companionUpdatesCheckedAt = 0;
            state.notifiedCompanionSig = "";
            void runCompanionUpdateCheck(true, true);
          }
        } finally {
          state.busy = false;
          state.activeAction = null;
          render();
        }
        return;
      }
      if (action === "open-guide") {
        state.showOnboardingGuide = true;
        render();
        return;
      }
      if (action === "close-guide") {
        state.showOnboardingGuide = false;
        render();
        return;
      }
      if (action === "login-ts") {
        const wasLoggedIn = !!(
          state.overview?.tailscale.loggedIn && state.overview?.tailscale.running
        );
        state.showOnboardingGuide = true;
        render();
        const res = await invoke<ActionResult>("start_tailscale_login");
        if (res.details && res.details.startsWith("https://")) {
          state.loginAuthUrl = res.details;
          render();
        }
        await handleActionResult(res, false);
        if (!wasLoggedIn) {
          loginPollExpectsTransition = true;
          window.clearInterval(loginPollTimer);
          loginPollTimer = window.setInterval(() => refreshAll(false), 3000);
        }
        return;
      }
      if (action === "unattended-ts") {
        state.busy = true;
        state.activeAction = "unattended-ts";
        render();
        try {
          const res = await invoke<ActionResult>("set_tailscale_unattended", {
            enabled: true,
            delayedAuto: state.wizardDelayedAuto,
            installWatchdog: state.wizardBootWatchdog,
          });
          await handleActionResult(res);
          if (res.success) {
            state.dismissedUnattendedWarn = false;
          }
        } finally {
          state.busy = false;
          state.activeAction = null;
          render();
        }
        return;
      }
      if (action === "disable-unattended-ts") {
        state.busy = true;
        state.activeAction = "disable-unattended-ts";
        render();
        try {
          const res = await invoke<ActionResult>("set_tailscale_unattended", {
            enabled: false,
            delayedAuto: false,
            installWatchdog: false,
          });
          await handleActionResult(res);
        } finally {
          state.busy = false;
          state.activeAction = null;
          render();
        }
        return;
      }
      if (action === "dismiss-unattended-warn") {
        state.dismissedUnattendedWarn = true;
        render();
        return;
      }
      if (action === "install-rd") {
        state.busy = true;
        state.activeAction = "install-rd";
        render();
        showToast(t("msg.install_running"));
        try {
          const res = await invoke<ActionResult>("install_rustdesk");
          await handleActionResult(res);
          if (res.success) {
            state.companionUpdatesCheckedAt = 0;
            state.notifiedCompanionSig = "";
            void runCompanionUpdateCheck(true, true);
          }
        } finally {
          state.busy = false;
          state.activeAction = null;
          render();
        }
        return;
      }
      if (action === "retest-hbbs") {
        await probeSelfHostedEndpoints();
        return;
      }
      if (action === "toggle-wiz-rd-path") {
        state.wizardShowRdPathEdit = !state.wizardShowRdPathEdit;
        state.wizardRdPathDraft = state.config.customRustdeskPath ?? "";
        render();
        return;
      }
      if (action === "save-wiz-rd-path") {
        await saveConfig({ ...state.config, customRustdeskPath: state.wizardRdPathDraft.trim() }, true);
        state.wizardShowRdPathEdit = false;
        await refreshAll(false);
        return;
      }
      if (action === "reset-wiz-rd-path") {
        state.wizardRdPathDraft = "";
        await saveConfig({ ...state.config, customRustdeskPath: "" }, true);
        state.wizardShowRdPathEdit = false;
        await refreshAll(false);
        return;
      }
      if (action === "apply-privacy-mode") {
        const envNow = state.overview;
        const port = envNow?.rustdesk.directAccessPort ?? state.config.defaultPort ?? 21118;
        const opts: RustDeskDeployOptions = {
          enableDirectIp: envNow?.rustdesk.directIpEnabled ?? state.wizardEnableDirect,
          directPort: port,
          applyTailscaleFirewall: false,
          disableBroadFirewallRules: false,
          serverConfigAction: { type: "preserve" },
          allowRemoteConfigModification: null,
          verificationMethod: null,
          permanentPassword: null,
          enablePrivacyMode: state.wizardPrivacyMode !== "off",
          privacyModeImpl:
            state.wizardPrivacyMode === "overlay"
              ? "privacy_mode_impl_exclude_from_capture"
              : state.wizardPrivacyMode === "black" && envNow?.os === "windows"
              ? "privacy_mode_impl_virtual_display"
              : null,
        };
        state.busy = true;
        state.activeAction = "apply-privacy-mode";
        render();
        try {
          const res = await invoke<ActionResult>("deploy_rustdesk_config", { opts });
          await handleActionResult(res);
        } finally {
          state.busy = false;
          state.activeAction = null;
          render();
        }
        return;
      }
      if (action === "deploy-rd-server") {
        const envNow = state.overview;
        const port = envNow?.rustdesk.directAccessPort ?? state.wizardPort ?? state.config.defaultPort ?? 21118;
        let serverConfigAction: ServerConfigAction = { type: "preserve" };
        let nextMode: ConnectionMode = state.config.connectionMode;
        if (state.wizardNetMode === "selfHosted") {
          serverConfigAction = {
            type: "update",
            data: {
              customRendezvousServer: state.wizardIdServer,
              relayServer: state.wizardRelayServer,
              apiServer: state.wizardApiServer,
              key: state.wizardKey,
            },
          };
          nextMode = "selfHostedPublic";
        } else if (state.wizardNetMode === "tailscale" && state.wizardClearSelfHosted) {
          serverConfigAction = { type: "clearToDefault" };
          nextMode = "tailscaleDirect";
        } else if (state.wizardNetMode === "tailscale") {
          nextMode = "tailscaleDirect";
        }
        const opts: RustDeskDeployOptions = {
          enableDirectIp:
            state.wizardNetMode === "selfHosted"
              ? false
              : envNow?.rustdesk.directIpEnabled ?? state.wizardEnableDirect,
          directPort: port,
          applyTailscaleFirewall: false,
          disableBroadFirewallRules: false,
          serverConfigAction,
          allowRemoteConfigModification: null,
          verificationMethod: null,
          permanentPassword: null,
          enablePrivacyMode: null,
          privacyModeImpl: null,
        };
        state.busy = true;
        state.activeAction = "deploy-rd-server";
        render();
        showToast(t("msg.deploy_running"));
        try {
          const res = await invoke<ActionResult>("deploy_rustdesk_config", { opts });
          if (res.success && state.config.connectionMode !== nextMode) {
            await saveConfig({ ...state.config, connectionMode: nextMode });
          }
          await handleActionResult(res);
        } finally {
          state.busy = false;
          state.activeAction = null;
          render();
        }
        return;
      }
      if (action === "deploy-rd-security") {
        const pwdRaw = state.wizardPermanentPassword;
        if (pwdRaw.length > 0 && !validatePermanentPassword(pwdRaw)) {
          showToast(t("msg.error_invalid_password"), true);
          return;
        }
        const envNow = state.overview;
        const port = envNow?.rustdesk.directAccessPort ?? state.wizardPort ?? state.config.defaultPort ?? 21118;
        const opts: RustDeskDeployOptions = {
          enableDirectIp: envNow?.rustdesk.directIpEnabled ?? state.wizardEnableDirect,
          directPort: port,
          applyTailscaleFirewall: false,
          disableBroadFirewallRules: false,
          serverConfigAction: { type: "preserve" },
          allowRemoteConfigModification: state.wizardAllowRemoteCfg,
          verificationMethod: state.wizardVerificationMethod || null,
          permanentPassword: pwdRaw.length > 0 ? pwdRaw : null,
          enablePrivacyMode: null,
          privacyModeImpl: null,
        };
        state.busy = true;
        state.activeAction = "deploy-rd-security";
        render();
        showToast(t("msg.deploy_running"));
        try {
          const res = await invoke<ActionResult>("deploy_rustdesk_config", { opts });
          if (res.success) {
            state.wizardPermanentPassword = "";
          }
          await handleActionResult(res);
        } finally {
          state.busy = false;
          state.activeAction = null;
          render();
        }
        return;
      }
      if (action === "install-vdd") {
        state.busy = true;
        state.activeAction = "install-vdd";
        render();
        showToast(t("msg.vdd_installing"));
        try {
          const res = await invoke<ActionResult>("install_rustdesk_virtual_display_driver");
          await handleActionResult(res);
        } catch (err) {
          showToast(String(err), true);
        } finally {
          state.busy = false;
          state.activeAction = null;
          render();
        }
        return;
      }
      if (action === "restart-rustdesk") {
        state.busy = true;
        state.activeAction = "restart-rustdesk";
        render();
        try {
          const res = await invoke<ActionResult>("restart_rustdesk_service");
          await handleActionResult(res);
        } finally {
          state.busy = false;
          state.activeAction = null;
          render();
        }
        return;
      }
      if (action === "reset-privacy-screen") {
        state.busy = true;
        state.activeAction = "reset-privacy-screen";
        render();
        try {
          const res = await invoke<ActionResult>("reset_rustdesk_privacy_screen");
          await handleActionResult(res);
        } catch (err) {
          showToast(String(err), true);
        } finally {
          state.busy = false;
          state.activeAction = null;
          render();
        }
        return;
      }
      if (action === "deploy-rd") {
        const port = Number(state.wizardPort);
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
          showToast(t("msg.error_invalid_port"), true);
          return;
        }
        let serverConfigAction: ServerConfigAction;
        if (state.wizardNetMode === "selfHosted") {
          serverConfigAction = {
            type: "update",
            data: {
              customRendezvousServer: state.wizardIdServer,
              relayServer: state.wizardRelayServer,
              apiServer: state.wizardApiServer,
              key: state.wizardKey,
            },
          };
        } else if (state.wizardNetMode === "tailscale" && state.wizardClearSelfHosted) {
          serverConfigAction = { type: "clearToDefault" };
        } else {
          serverConfigAction = { type: "preserve" };
        }

        const pwdRaw = state.wizardPermanentPassword;
        if (pwdRaw.length > 0 && !validatePermanentPassword(pwdRaw)) {
          showToast(t("msg.error_invalid_password"), true);
          return;
        }
        const opts: RustDeskDeployOptions = {
          enableDirectIp: state.wizardEnableDirect,
          directPort: port,
          applyTailscaleFirewall: state.wizardStrictFw,
          disableBroadFirewallRules: state.wizardDisableBroadFw,
          serverConfigAction,
          allowRemoteConfigModification: state.wizardAllowRemoteCfg,
          verificationMethod: state.wizardVerificationMethod || null,
          permanentPassword: pwdRaw.length > 0 ? pwdRaw : null,
          enablePrivacyMode: null,
          privacyModeImpl: null,
        };

        state.busy = true;
        state.activeAction = "deploy-rd";
        render();
        showToast(t("msg.deploy_running"));
        try {
          const res = await invoke<ActionResult>("deploy_rustdesk_config", { opts });
          if (res.success) {
            state.wizardPermanentPassword = "";
            const nextMode: ConnectionMode =
              state.wizardNetMode === "selfHosted"
                ? "selfHostedPublic"
                : state.wizardNetMode === "tailscale"
                ? "tailscaleDirect"
                : state.config.connectionMode;
            if (state.config.defaultPort !== port || state.config.connectionMode !== nextMode) {
              await saveConfig({ ...state.config, defaultPort: port, connectionMode: nextMode });
            }
          }
          await handleActionResult(res);
        } finally {
          state.busy = false;
          state.activeAction = null;
          render();
        }
      }
    });
  });
}

async function bootstrapDetachedWindow(winLabel: string) {
  try {
    installNativeDesktopGuards();
    const [handoff, cfg] = await Promise.all([
      invoke<DetachedTermHandoff | null>("take_detached_terminal_handoff", {
        key: winLabel,
      }),
      invoke<AppConfig>("get_app_config"),
    ]);
    const defDlDir = handoff?.defaultDownloadDir ?? "";
    state.defaultDownloadDir = defDlDir;
    state.config = {
      ...cfg,
      sftpDownloadDir: handoff?.sftpDownloadDir || cfg.sftpDownloadDir || defDlDir || "",
      sftpDownloadNoPrompt: handoff?.sftpDownloadNoPrompt ?? !!cfg.sftpDownloadNoPrompt,
      sftpSessionDownloadPrefs: cfg.sftpSessionDownloadPrefs ?? {},
      terminalFontSize: handoff?.terminalFontSize || cfg.terminalFontSize || 13,
      rdpQuality: cfg.rdpQuality || "smooth",
    };
    applyTheme(handoff?.theme || cfg.theme);
    await loadLocale(handoff?.language || cfg.language);

    const appEl = document.getElementById("app");
    if (!appEl) return;
    appEl.innerHTML = `<div class="detached-window-root"><div id="terminal-mount" class="term-mount"></div><div id="modal-root"></div></div>`;
    const termMount = document.getElementById("terminal-mount");
    if (!termMount) return;

    initTerminalWorkbench(termMount, {
      detachedWindowLabel: winLabel,
      showToast,
      onSessionCountChange: () => {},
      onOpenTerminalTab: () => {},
      getModalRoot: () => document.getElementById("modal-root"),
      getSavedSshPrefs: () => ({}),
      saveSshPrefs: () => {},
      getPeers: () => [],
      getVault: () => state.vault,
      setVault: (snap) => {
        state.vault = snap;
      },
      getTerminalFontSize: () => state.config.terminalFontSize || 13,
      getExternalEditorConfig: () => ({
        preset: state.config.externalEditorPreset || "system",
        path: state.config.externalEditorPath || "",
      }),
      getRdpQuality: () => state.config.rdpQuality || "smooth",
      openVaultSettings: () => {},
      isPeerHeadless: () => false,
      togglePeerHeadless: () => {},
      onConnectDirect: () => {},
      onConnectDirectTarget: () => {},
      onConnectRdp: () => {},
      getPeerPorts: () => ({ rustdesk: 21118, rdp: 3389, ssh: 22 }),
      getPeerProbe: () => undefined,
      getEndpointProbe: () => undefined,
      onProbeEndpoints: () => {},
      getHostAlias: () => "",
      getHostDisplayName: (_k, fb) => fb,
      setHostAlias: () => {},
      openHostAliasModal: () => {},
      onOpenFileTransferSession: (sessionId, cwd) => {
        void invoke("focus_main_window");
        void emit("open-transfer-in-main", { sessionId, cwd });
      },
      getSftpDownloadPrefs: () => ({
        defaultDir: state.defaultDownloadDir,
        globalDir: state.config.sftpDownloadDir ?? "",
        globalNoPrompt: !!state.config.sftpDownloadNoPrompt,
        sessionPrefs: state.config.sftpSessionDownloadPrefs ?? {},
      }),
      saveSftpSessionDownloadPref: async (sessionKey, pref) => {
        const next = { ...(state.config.sftpSessionDownloadPrefs ?? {}), [sessionKey]: pref };
        await saveConfig({ ...state.config, sftpSessionDownloadPrefs: next });
      },
    });
    setTerminalVisible(true);

    if (handoff) {
      adoptDetachedSession(handoff);
    }
    await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
    await invoke("reveal_detached_terminal_window", { windowLabel: winLabel });
    window.requestAnimationFrame(() => window.dispatchEvent(new Event("resize")));
  } catch (err) {
    const appEl = document.getElementById("app");
    if (appEl) {
      appEl.innerHTML = `<div style="padding:24px;font-family:system-ui,sans-serif;color:#ef4444;"><h3>Failed to initialize detached terminal window</h3><pre style="white-space:pre-wrap;font-size:12px;">${escapeHtml(String(err))}</pre></div>`;
    }
    await invoke("reveal_detached_terminal_window", { windowLabel: winLabel }).catch(() => {});
  }
}

async function bootstrap() {
  const currentWinLabel = getCurrentWebviewWindow().label;
  if (currentWinLabel.startsWith("term-")) {
    await bootstrapDetachedWindow(currentWinLabel);
    return;
  }
  const detachedWinLabel = new URLSearchParams(window.location.search).get("detachedWindow");
  if (detachedWinLabel) {
    await bootstrapDetachedWindow(detachedWinLabel);
    return;
  }
  installNativeDesktopGuards();

  void listen<DownloadProgressEvent>("download-progress", (event) => {
    renderDownloadProgress(event.payload);
  });

  void listen<boolean>("autostart-changed", (event) => {
    state.autostart = event.payload;
    const el = document.getElementById("set-autostart") as HTMLInputElement | null;
    if (el) el.checked = event.payload;
  });

  void listen("window-shown", () => {
    bootPollAttempts = 0;
    void refreshAll({ pingPeers: state.config.autoPingOnOpen });
  });

  void listen<SshDisplayStateEvent>("ssh-display-state", async (ev) => {
    const { host, label, headless } = ev.payload;
    const peer = state.overview?.tailscale.peers.find(
      (p) => p.tailscaleIp === host || (label && p.hostname === label)
    );
    const key = peer?.hostname || label || host;
    if (!key) return;
    if (state.config.headlessPeers?.[key] !== headless) {
      const next = { ...(state.config.headlessPeers ?? {}), [key]: headless };
      await saveConfig({ ...state.config, headlessPeers: next });
      if (headless) {
        showToast(t("dashboard.headless_detected_toast", { device: key }));
      }
      render();
    }
  });

  void listen("vault-locked", async () => {
    try {
      state.vault = await invoke<VaultSnapshot>("vault_get_snapshot");
      refreshTerminalHome();
      if (state.tab === "settings" && state.settingsSection === "vault") render();
    } catch {
      // Ignore
    }
  });

  let pointerDownPos: { x: number; y: number } | null = null;
  const collapseSidebarIfAuto = () => {
    if (state.config.sidebarCollapsed && !state.sidebarCollapsed) {
      state.sidebarCollapsed = true;
      renderSidebar();
    }
  };
  document.addEventListener(
    "pointerdown",
    (e) => {
      pointerDownPos = { x: e.clientX, y: e.clientY };
    },
    true
  );
  document.addEventListener(
    "click",
    (e) => {
      if (!state.config.sidebarCollapsed || state.sidebarCollapsed) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-action="toggle-sidebar"]') || target?.closest("#quick-lang")) {
        return;
      }
      if (pointerDownPos && Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y) > 6) {
        return;
      }
      window.setTimeout(() => collapseSidebarIfAuto(), 0);
    },
    true
  );
  window.addEventListener("resize", () => collapseSidebarIfAuto());

  window.addEventListener("blur", () => {
    collapseSidebarIfAuto();
    const pol = state.vault.status.lockPolicy;
    if (
      state.vault.status.masterProtected &&
      state.vault.status.unlocked &&
      pol?.mode === "trigger" &&
      pol.lockOnBlur
    ) {
      void invoke<VaultSnapshot>("vault_lock")
        .then((snap) => {
          state.vault = snap;
          refreshTerminalHome();
          if (state.tab === "settings" && state.settingsSection === "vault") render();
        })
        .catch(() => {});
    }
  });

  window.setInterval(() => {
    if (state.vault.status.masterProtected && state.vault.status.unlocked) {
      void invoke<DetectedEditor[]>("detect_external_editors")
    .then((list) => {
      state.detectedEditors = list;
      if (state.tab === "settings" && state.settingsSection === "environment") render();
    })
    .catch(() => {});

  void invoke<VaultSnapshot>("vault_get_snapshot")
        .then((snap) => {
          if (!snap.status.unlocked) {
            state.vault = snap;
            refreshTerminalHome();
            if (state.tab === "settings" && state.settingsSection === "vault") render();
          }
        })
        .catch(() => {});
    }
  }, 30_000);

  window.addEventListener("focus", () => {
    if (!document.hidden && !state.busy && Date.now() - lastRefreshAt > 20_000) {
      bootPollAttempts = 0;
      void refreshAll({ pingPeers: state.config.autoPingOnOpen });
    }
  });

  const [cfg, locales, runtime, autostart, defDlDir] = await Promise.all([
    invoke<AppConfig>("get_app_config"),
    loadLocalesList(),
    invoke<RuntimeInfo>("get_runtime_info"),
    invoke<boolean>("get_autostart_enabled"),
    invoke<string>("get_default_download_dir").catch(() => ""),
  ]);
  state.defaultDownloadDir = defDlDir;
  state.config = {
    ...cfg,
    autoUpdateScheduleEnabled: !!cfg.autoUpdateScheduleEnabled,
    autoUpdateIntervalHours: cfg.autoUpdateIntervalHours || 6,
    peerAliases: cfg.peerAliases ?? {},
    peerTransferDefaults: cfg.peerTransferDefaults ?? {},
    sftpDownloadDir: cfg.sftpDownloadDir || defDlDir || "",
    sftpDownloadNoPrompt: !!cfg.sftpDownloadNoPrompt,
    sftpSessionDownloadPrefs: cfg.sftpSessionDownloadPrefs ?? {},
    headlessPeers: cfg.headlessPeers ?? {},
    terminalFontSize: cfg.terminalFontSize || 13,
    sshKeepaliveEnabled: cfg.sshKeepaliveEnabled !== false,
    sshKeepaliveIntervalSec: cfg.sshKeepaliveIntervalSec || 30,
    sshAutoReconnect: !!cfg.sshAutoReconnect,
    rdpQuality: cfg.rdpQuality || "smooth",
    autoRequestPrivacyOnConnect: !!cfg.autoRequestPrivacyOnConnect,
  };
  setTerminalSshAutoReconnect(!!cfg.sshAutoReconnect);
  state.sidebarCollapsed = !!cfg.sidebarCollapsed;
  state.locales = locales;
  state.runtime = runtime;
  state.autostart = autostart;
  applyTheme(cfg.theme);
  await loadLocale(cfg.language);
  void invoke<DetectedEditor[]>("detect_external_editors")
    .then((list) => {
      state.detectedEditors = list;
      if (state.tab === "settings" && state.settingsSection === "environment") render();
    })
    .catch(() => {});

  void invoke<VaultSnapshot>("vault_get_snapshot")
    .then((snap) => {
      state.vault = snap;
      void probeCustomEndpoints();
      refreshTerminalHome();
    })
    .catch(() => {});
  render(true);
  await invoke("reveal_main_window");
  showStartupTip();

  try {
    const fast = await invoke<EnvOverview>("get_fast_overview");
    state.overview = fast;
    lastRefreshAt = Date.now();
    syncWizardDefaults(fast);
    if (!fast.setupComplete) {
      state.tab = "wizard";
      state.autoSwitchedToWizard = true;
    }
    render();
    if (fast.tailscale.loggedIn) {
      void probeOnlinePeers(fast.tailscale.peers);
      if (cfg.autoPingOnOpen) {
        void autoPingOnlinePeers(fast.tailscale.peers, false);
      }
    }
    maybeScheduleBootRecovery(fast);
  } catch (err) {
    showToast(String(err), true);
  }

  try {
    const port = state.overview?.rustdesk.directAccessPort ?? cfg.defaultPort;
    const [health, diag] = await Promise.all([
      invoke<SystemHealthResult>("get_system_health", { port }),
      invoke<ClashBypassSnippets>("get_network_diagnostics", {
        includeCustomHosts: state.diagIncludeCustomHosts,
      }),
    ]);
    syncDiagnosticsSelection(diag);
    if (state.overview) {
      state.overview.firewall = health.firewall;
      state.overview.power = health.power;
      state.overview.setupComplete =
        state.overview.tailscale.installed &&
        state.overview.tailscale.loggedIn &&
        state.overview.rustdesk.installed &&
        state.overview.rustdesk.serviceRunning &&
        state.overview.rustdesk.directIpEnabled &&
        (!health.firewall.supported || health.firewall.strictModeActive);
      if (!state.overview.setupComplete && state.tab === "dashboard") {
        state.tab = "wizard";
        state.autoSwitchedToWizard = true;
      } else if (state.autoSwitchedToWizard && state.overview.setupComplete) {
        state.tab = "dashboard";
        state.autoSwitchedToWizard = false;
      }
      render();
    }
  } catch (err) {
    showToast(String(err), true);
  }

  syncAutoUpdateTimer();
  if (cfg.autoCheckUpdates) {
    void runUpdateCheck(true);
  }
}

bootstrap();
