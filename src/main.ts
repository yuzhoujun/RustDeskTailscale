import "./styles.css";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getActiveLocaleCode, loadLocale, loadLocalesList, t } from "./i18n";
import type {
  ActionResult,
  AppConfig,
  ClashBypassSnippets,
  ConnectionMode,
  DownloadProgressEvent,
  EnvOverview,
  LocaleSummary,
  PeerInfo,
  PingResult,
  RuntimeInfo,
  RustDeskDeployOptions,
  ServerConfigAction,
  SystemHealthResult,
  UpdateCheckResult,
} from "./types";

type TabId = "dashboard" | "wizard" | "diagnostics" | "settings";

interface UiState {
  tab: TabId;
  runtime: RuntimeInfo | null;
  overview: EnvOverview | null;
  diagnostics: ClashBypassSnippets | null;
  diagJsMode: "new" | "merge";
  pingMap: Record<string, PingResult>;
  updateResult: UpdateCheckResult | null;
  checkingUpdate: boolean;
  config: AppConfig;
  locales: LocaleSummary[];
  autostart: boolean;
  busy: boolean;
  refreshing: boolean;
  activeAction: string | null;
  pingingIps: Record<string, boolean>;
  selfHostedIdInput: string;
  wizardPort: number;
  wizardEnableDirect: boolean;
  wizardStrictFw: boolean;
  wizardDisableBroadFw: boolean;
  wizardServerMode: "preserve" | "update" | "clear";
  wizardIdServer: string;
  wizardRelayServer: string;
  wizardApiServer: string;
  wizardKey: string;
  wizardInitializedFromEnv: boolean;
}

const state: UiState = {
  tab: "dashboard",
  runtime: null,
  overview: null,
  diagnostics: null,
  diagJsMode: "new",
  pingMap: {},
  updateResult: null,
  checkingUpdate: false,
  config: {
    language: "auto",
    defaultPort: 21118,
    peerPorts: {},
    connectionMode: "tailscaleDirect",
    closeToTray: true,
    theme: "system",
    mirrorPreset: "github_direct",
    customMirrorPrefix: "",
    autoCheckUpdates: false,
    includePrerelease: false,
    customRustdeskPath: "",
  },
  locales: [],
  autostart: false,
  busy: false,
  refreshing: false,
  activeAction: null,
  pingingIps: {},
  selfHostedIdInput: "",
  wizardPort: 21118,
  wizardEnableDirect: true,
  wizardStrictFw: true,
  wizardDisableBroadFw: true,
  wizardServerMode: "preserve",
  wizardIdServer: "",
  wizardRelayServer: "",
  wizardApiServer: "",
  wizardKey: "",
  wizardInitializedFromEnv: false,
};

let toastTimer: number | undefined;
let progressHideTimer: number | undefined;
let loginPollTimer: number | undefined;

function btnContent(spinning: boolean, label: string): string {
  return spinning ? `<span class="spinner"></span><span>${escapeHtml(label)}</span>` : escapeHtml(label);
}

function formatBytesMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function renderDownloadProgress(ev: DownloadProgressEvent) {
  const root = document.getElementById("progress-root");
  if (!root) return;
  window.clearTimeout(progressHideTimer);

  const stageKey = `progress.${ev.stage}`;
  const stageText = t(stageKey);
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

  root.innerHTML = `
    <div class="progress-dock">
      <div class="progress-head">
        <span style="display:inline-flex;align-items:center;gap:6px">
          ${ev.stage !== "done" && ev.stage !== "error" ? `<span class="spinner"></span>` : ""}
          <span>${escapeHtml(ev.filename)}</span>
        </span>
        <span class="mono">${escapeHtml(pctText || stageText)}</span>
      </div>
      ${barHtml}
      <div class="progress-meta">
        <span>${escapeHtml(stageText)}</span>
        <span class="mono">${escapeHtml(sizeText)}</span>
      </div>
    </div>
  `;

  if (ev.stage === "done" || ev.stage === "error") {
    progressHideTimer = window.setTimeout(() => {
      const el = document.getElementById("progress-root");
      if (el) el.innerHTML = "";
    }, 3000);
  }
}

function showToast(text: string, isError = false) {
  const toastRoot = document.getElementById("toast-root");
  if (!toastRoot) return;
  toastRoot.innerHTML = `<div class="toast ${isError ? "err" : ""}">${escapeHtml(text)}</div>`;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    const el = document.getElementById("toast-root");
    if (el) el.innerHTML = "";
  }, 5000);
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

function mirrorDisplayName(preset: string): string {
  switch (preset) {
    case "ghfast":
      return t("settings.updates.mirror_ghfast");
    case "gh_proxy":
      return t("settings.updates.mirror_ghproxy");
    case "custom":
      return state.config.customMirrorPrefix || t("settings.updates.mirror_custom");
    default:
      return t("settings.updates.mirror_direct");
  }
}

function syncWizardDefaults(env: EnvOverview) {
  if (state.wizardInitializedFromEnv) return;
  state.wizardInitializedFromEnv = true;
  state.wizardPort = env.rustdesk.directAccessPort ?? state.config.defaultPort ?? 21118;
  state.wizardEnableDirect = env.rustdesk.installed ? env.rustdesk.directIpEnabled || true : true;
  state.wizardIdServer = env.rustdesk.serverConfig.customRendezvousServer ?? "";
  state.wizardRelayServer = env.rustdesk.serverConfig.relayServer ?? "";
  state.wizardApiServer = env.rustdesk.serverConfig.apiServer ?? "";
  state.wizardKey = env.rustdesk.serverConfig.key ?? "";
}

async function refreshDiagnostics() {
  state.refreshing = true;
  render();
  try {
    state.diagnostics = await invoke<ClashBypassSnippets>("get_network_diagnostics");
  } catch (err) {
    showToast(String(err), true);
  } finally {
    state.refreshing = false;
    render();
  }
}

async function refreshAll(showWizardIfIncomplete = false) {
  state.refreshing = true;
  render();
  try {
    const [overview, cfg, autostart, runtime] = await Promise.all([
      invoke<EnvOverview>("get_env_overview"),
      invoke<AppConfig>("get_app_config"),
      invoke<boolean>("get_autostart_enabled"),
      invoke<RuntimeInfo>("get_runtime_info"),
    ]);
    state.overview = overview;
    state.config = cfg;
    state.autostart = autostart;
    state.runtime = runtime;
    applyTheme(cfg.theme);
    syncWizardDefaults(overview);
    if (showWizardIfIncomplete && !overview.setupComplete) {
      state.tab = "wizard";
    }
    if (overview.tailscale.loggedIn && loginPollTimer) {
      window.clearInterval(loginPollTimer);
      loginPollTimer = undefined;
    }
    if (state.tab === "diagnostics" || !state.diagnostics) {
      state.diagnostics = await invoke<ClashBypassSnippets>("get_network_diagnostics");
    }
  } catch (err) {
    showToast(String(err), true);
  } finally {
    state.refreshing = false;
    render();
  }
}

async function saveConfig(next: AppConfig) {
  state.config = next;
  applyTheme(next.theme);
  await invoke<ActionResult>("save_app_config", { cfg: next });
}

async function connectPeer(peer: PeerInfo) {
  if (!peer.online) {
    showToast(t("msg.peer_offline", { device: peer.hostname }), true);
    return;
  }
  const port = state.config.peerPorts[peer.hostname] ?? peer.effectivePort ?? state.config.defaultPort;
  const res = await invoke<ActionResult>("connect_peer", { ip: peer.tailscaleIp, port });
  showToast(
    res.success ? t("msg.connecting", { target: `${peer.tailscaleIp}:${port}` }) : res.message,
    !res.success
  );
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

async function runUpdateCheck(silentIfUpToDate = false) {
  state.checkingUpdate = true;
  render();
  if (!silentIfUpToDate) {
    showToast(t("msg.update_checking"));
  }
  try {
    const res = await invoke<UpdateCheckResult>("check_app_update");
    state.updateResult = res;
    if (res.error) {
      if (!silentIfUpToDate) showToast(res.error, true);
    } else if (res.hasUpdate) {
      showToast(t("msg.update_found_toast", { version: res.latestVersion }));
    } else if (!silentIfUpToDate) {
      showToast(t("settings.updates.up_to_date", { version: res.latestVersion }));
    }
  } catch (err) {
    if (!silentIfUpToDate) showToast(String(err), true);
  } finally {
    state.checkingUpdate = false;
    render();
  }
}

async function handleActionResult(res: ActionResult, refreshAfter = true) {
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
  return `<span class="badge badge-muted">-</span>`;
}

function renderStatusCards(env: EnvOverview): string {
  const tsBadge = !env.tailscale.installed
    ? `<span class="badge badge-err">${escapeHtml(t("status.not_installed"))}</span>`
    : env.tailscale.loggedIn && env.tailscale.running
    ? `<span class="badge badge-ok">${escapeHtml(t("status.logged_in"))}</span>`
    : `<span class="badge badge-warn">${escapeHtml(t("status.needs_login"))}</span>`;

  const rdBadge = !env.rustdesk.installed
    ? `<span class="badge badge-err">${escapeHtml(t("status.not_installed"))}</span>`
    : env.rustdesk.serviceRunning
    ? `<span class="badge badge-ok">${escapeHtml(t("status.running"))}</span>`
    : `<span class="badge badge-warn">${escapeHtml(t("status.stopped"))}</span>`;

  const fwBadge = !env.firewall.supported
    ? `<span class="badge badge-muted">${escapeHtml(env.os)}</span>`
    : env.firewall.strictModeActive
    ? `<span class="badge badge-ok">${escapeHtml(t("status.strict_active"))}</span>`
    : `<span class="badge badge-warn">${escapeHtml(t("status.strict_missing"))}</span>`;

  const port = env.rustdesk.directAccessPort ?? state.config.defaultPort;
  const portBadge = env.rustdesk.portListening
    ? `<span class="badge badge-ok">${escapeHtml(t("status.listening"))}</span>`
    : `<span class="badge badge-muted">${escapeHtml(t("status.not_listening"))}</span>`;

  return `
    <div class="cards-grid">
      <div class="card">
        <div class="card-label">${escapeHtml(t("status.tailscale"))} ${tsBadge}</div>
        <div class="card-value mono">${escapeHtml(env.tailscale.localIp ?? t("status.no_local_ip"))}</div>
        <div class="card-sub">${escapeHtml(env.tailscale.selfHostname ?? env.tailscale.backendState)}</div>
      </div>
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
        <div class="card-value">${
          env.firewall.strictModeActive
            ? escapeHtml(t("status.strict_active"))
            : escapeHtml(t("status.strict_missing"))
        }</div>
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
           <input id="self-hosted-id" type="text" placeholder="${escapeHtml(t("dashboard.self_hosted.placeholder"))}" value="${escapeHtml(state.selfHostedIdInput)}" style="min-width:260px" />
           <button class="btn btn-primary" data-action="connect-id">${escapeHtml(t("dashboard.self_hosted.connect"))}</button>
         </div>
       </div>`
    : "";

  const rowsHtml =
    peers.length === 0
      ? `<tr><td colspan="8" style="text-align:center;color:var(--text-muted);padding:26px">${escapeHtml(t("dashboard.empty"))}</td></tr>`
      : peers
          .map((p, idx) => {
            const port = state.config.peerPorts[p.hostname] ?? p.effectivePort ?? state.config.defaultPort;
            const statusBadge = p.online
              ? `<span class="badge badge-ok">${escapeHtml(t("status.online"))}</span>`
              : `<span class="badge badge-muted">${escapeHtml(t("status.offline"))}</span>`;
            return `
              <tr data-peer-idx="${idx}">
                <td><strong>${escapeHtml(p.hostname)}</strong></td>
                <td>${escapeHtml(p.os)}</td>
                <td>${statusBadge}</td>
                <td>${renderRouteBadge(p)}</td>
                <td class="mono">${escapeHtml(p.tailscaleIp)}</td>
                <td>
                  <input class="port-input mono" type="number" min="1" max="65535" value="${port}" data-port-host="${escapeHtml(p.hostname)}" />
                </td>
                <td class="mono" style="color:var(--text-muted)">${escapeHtml(p.dnsName)}</td>
                <td>
                  <div class="toolbar" style="gap:6px">
                    <button class="btn btn-primary btn-sm" data-connect-idx="${idx}" ${p.online ? "" : "disabled"}>${escapeHtml(t("dashboard.btn.connect"))}</button>
                    <button class="btn btn-sm" data-ping-idx="${idx}" ${p.online && !state.pingingIps[p.tailscaleIp] ? "" : "disabled"}>${btnContent(!!state.pingingIps[p.tailscaleIp], t("dashboard.btn.ping"))}</button>
                    <button class="btn btn-sm" data-copy-ip="${escapeHtml(p.tailscaleIp)}">${escapeHtml(t("dashboard.btn.copy_ip"))}</button>
                  </div>
                </td>
              </tr>
            `;
          })
          .join("");

  return `
    <div class="page-header">
      <div>
        <h1 class="page-title">${escapeHtml(t("dashboard.title"))}</h1>
        <p class="page-desc">${escapeHtml(t("dashboard.description"))}</p>
      </div>
      <div class="toolbar">
        <button class="btn" data-action="refresh" ${state.busy || state.refreshing ? "disabled" : ""}>${btnContent(state.refreshing, t("dashboard.btn.refresh"))}</button>
        <button class="btn" data-action="restart-rustdesk" ${state.busy ? "disabled" : ""}>${btnContent(state.activeAction === "restart-rustdesk", t("dashboard.btn.restart_service"))}</button>
        <button class="btn btn-primary" data-nav="wizard">${escapeHtml(t("dashboard.btn.wizard"))}</button>
      </div>
    </div>
    ${renderStatusCards(env)}
    ${powerBanner}
    ${selfHostedBar}
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>${escapeHtml(t("dashboard.table.device"))}</th>
            <th>${escapeHtml(t("dashboard.table.os"))}</th>
            <th>${escapeHtml(t("dashboard.table.status"))}</th>
            <th>${escapeHtml(t("dashboard.table.route"))}</th>
            <th>${escapeHtml(t("dashboard.table.ip"))}</th>
            <th>${escapeHtml(t("dashboard.table.port"))}</th>
            <th>${escapeHtml(t("dashboard.table.dns"))}</th>
            <th>${escapeHtml(t("dashboard.table.actions"))}</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>
    <div style="color:var(--text-muted);font-size:12.5px">${escapeHtml(t("dashboard.hint"))}</div>
  `;
}

function renderWizard(env: EnvOverview): string {
  const tsOk = env.tailscale.installed && env.tailscale.loggedIn && env.tailscale.running;
  const rdOk = env.rustdesk.installed && env.rustdesk.serviceRunning;
  const portOk = env.rustdesk.directIpEnabled && env.rustdesk.portListening;
  const fwOk = !env.firewall.supported || env.firewall.strictModeActive;

  const detectedServer =
    env.rustdesk.serverConfig.customRendezvousServer ||
    env.rustdesk.serverConfig.relayServer ||
    env.rustdesk.serverConfig.rendezvousServer;

  const serverInfoText =
    env.rustdesk.serverConfig.hasSelfHosted && detectedServer
      ? t("wizard.step3.self_hosted_detected", { server: detectedServer })
      : t("wizard.step3.self_hosted_none");

  const updateFieldsClass = state.wizardServerMode === "update" ? "form-grid" : "form-grid hidden";

  return `
    <div class="page-header">
      <div>
        <h1 class="page-title">${escapeHtml(t("wizard.title"))}</h1>
        <p class="page-desc">${escapeHtml(t("wizard.description"))}</p>
      </div>
      <button class="btn" data-action="refresh" ${state.busy || state.refreshing ? "disabled" : ""}>${btnContent(state.refreshing, t("wizard.step4.btn_recheck"))}</button>
    </div>

    <div class="wizard-step">
      <div class="wizard-step-head">
        <h2 class="wizard-step-title">${escapeHtml(t("wizard.step1.title"))}</h2>
        ${
          tsOk
            ? `<span class="badge badge-ok">${escapeHtml(t("status.logged_in"))} (${escapeHtml(env.tailscale.localIp ?? "")})</span>`
            : env.tailscale.installed
            ? `<span class="badge badge-warn">${escapeHtml(t("status.needs_login"))}</span>`
            : `<span class="badge badge-err">${escapeHtml(t("status.not_installed"))}</span>`
        }
      </div>
      <div style="color:var(--text-muted);font-size:13px">${escapeHtml(t("wizard.step1.desc"))}</div>
      <div class="guide-box">
        <strong>${escapeHtml(t("wizard.step1.guide_title"))}</strong>
        <p>${escapeHtml(t("wizard.step1.guide_1"))}</p>
        <p>${escapeHtml(t("wizard.step1.guide_2"))}</p>
        <p>${escapeHtml(t("wizard.step1.guide_3"))}</p>
      </div>
      <div class="toolbar">
        <button class="btn ${env.tailscale.installed ? "" : "btn-primary"}" data-action="install-ts" ${state.busy ? "disabled" : ""}>${btnContent(state.activeAction === "install-ts", t("wizard.step1.btn_install"))}</button>
        <button class="btn ${env.tailscale.installed && !env.tailscale.loggedIn ? "btn-primary" : ""}" data-action="login-ts" ${state.busy || !env.tailscale.installed ? "disabled" : ""}>${escapeHtml(t("wizard.step1.btn_login"))}</button>
        <button class="btn" data-action="unattended-ts" ${state.busy || !env.tailscale.installed ? "disabled" : ""}>${btnContent(state.activeAction === "unattended-ts", t("wizard.step1.btn_unattended"))}</button>
        <button class="btn" data-open-url="https://login.tailscale.com/admin/machines">${escapeHtml(t("wizard.step1.btn_admin"))}</button>
        <button class="btn" data-open-url="https://tailscale.com/kb/1017/install">${escapeHtml(t("wizard.step1.btn_signup"))}</button>
      </div>
    </div>

    <div class="wizard-step">
      <div class="wizard-step-head">
        <h2 class="wizard-step-title">${escapeHtml(t("wizard.step2.title"))}</h2>
        ${
          rdOk
            ? `<span class="badge badge-ok">${escapeHtml(t("status.running"))}</span>`
            : env.rustdesk.installed
            ? `<span class="badge badge-warn">${escapeHtml(t("status.stopped"))}</span>`
            : `<span class="badge badge-err">${escapeHtml(t("status.not_installed"))}</span>`
        }
      </div>
      <div style="color:var(--text-muted);font-size:13px">${escapeHtml(t("wizard.step2.desc"))}</div>
      <div class="guide-box">${escapeHtml(t("wizard.step2.mirror_hint", { mirror: mirrorDisplayName(state.config.mirrorPreset) }))}</div>
      <div class="toolbar">
        <button class="btn ${env.rustdesk.installed ? "" : "btn-primary"}" data-action="install-rd" ${state.busy ? "disabled" : ""}>${btnContent(state.activeAction === "install-rd", t("wizard.step2.btn_install"))}</button>
        <button class="btn" data-action="restart-rustdesk" ${state.busy || !env.rustdesk.installed ? "disabled" : ""}>${btnContent(state.activeAction === "restart-rustdesk", t("wizard.step2.btn_restart"))}</button>
        <button class="btn" data-action="open-rd" ${!env.rustdesk.installed ? "disabled" : ""}>${escapeHtml(t("wizard.step2.btn_open_rustdesk"))}</button>
      </div>
    </div>

    <div class="wizard-step">
      <div class="wizard-step-head">
        <h2 class="wizard-step-title">${escapeHtml(t("wizard.step3.title"))}</h2>
        ${
          env.rustdesk.directIpEnabled && fwOk
            ? `<span class="badge badge-ok">${escapeHtml(t("status.strict_active"))}</span>`
            : `<span class="badge badge-warn">${escapeHtml(t("status.strict_missing"))}</span>`
        }
      </div>
      <div style="color:var(--text-muted);font-size:13px">${escapeHtml(t("wizard.step3.desc"))}</div>

      <label class="check-row">
        <input type="checkbox" id="wiz-enable-direct" ${state.wizardEnableDirect ? "checked" : ""} />
        <span>${escapeHtml(t("wizard.step3.enable_direct_ip"))}</span>
      </label>

      <div class="field" style="max-width:240px">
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
      </label>

      <div class="guide-box" style="display:flex;flex-direction:column;gap:10px">
        <div>
          <strong>${escapeHtml(t("wizard.step3.self_hosted_title"))}</strong>
          <div style="margin-top:4px">${escapeHtml(serverInfoText)}</div>
        </div>
        <div class="radio-group">
          <label class="check-row">
            <input type="radio" name="wiz-server-mode" value="preserve" ${state.wizardServerMode === "preserve" ? "checked" : ""} />
            <span>${escapeHtml(t("wizard.step3.mode_preserve"))}</span>
          </label>
          <label class="check-row">
            <input type="radio" name="wiz-server-mode" value="update" ${state.wizardServerMode === "update" ? "checked" : ""} />
            <span>${escapeHtml(t("wizard.step3.mode_update"))}</span>
          </label>
          <label class="check-row">
            <input type="radio" name="wiz-server-mode" value="clear" ${state.wizardServerMode === "clear" ? "checked" : ""} />
            <span>${escapeHtml(t("wizard.step3.mode_clear"))}</span>
          </label>
        </div>
        <div id="wiz-server-fields" class="${updateFieldsClass}">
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
      </div>

      <div class="toolbar">
        <button class="btn btn-primary" data-action="deploy-rd" ${state.busy ? "disabled" : ""}>${btnContent(state.activeAction === "deploy-rd", t("wizard.step3.btn_apply"))}</button>
      </div>
    </div>

    <div class="wizard-step">
      <div class="wizard-step-head">
        <h2 class="wizard-step-title">${escapeHtml(t("wizard.step4.title"))}</h2>
      </div>
      <div style="color:var(--text-muted);font-size:13px">${escapeHtml(t("wizard.step4.desc"))}</div>
      <div class="checklist">
        <div class="check-item">
          <span>${escapeHtml(t("wizard.step4.check_ts"))}</span>
          <span class="badge ${tsOk ? "badge-ok" : "badge-warn"}">${escapeHtml(tsOk ? t("status.ready") : t("status.needs_login"))}</span>
        </div>
        <div class="check-item">
          <span>${escapeHtml(t("wizard.step4.check_rd"))}</span>
          <span class="badge ${rdOk ? "badge-ok" : "badge-warn"}">${escapeHtml(rdOk ? t("status.running") : t("status.stopped"))}</span>
        </div>
        <div class="check-item">
          <span>${escapeHtml(t("wizard.step4.check_port"))}</span>
          <span class="badge ${portOk ? "badge-ok" : "badge-warn"}">${escapeHtml(portOk ? `${t("status.listening")} (${env.rustdesk.directAccessPort ?? ""})` : t("status.not_listening"))}</span>
        </div>
        <div class="check-item">
          <span>${escapeHtml(t("wizard.step4.check_fw"))}</span>
          <span class="badge ${fwOk ? "badge-ok" : "badge-warn"}">${escapeHtml(fwOk ? t("status.strict_active") : t("status.strict_missing"))}</span>
        </div>
        <div class="check-item">
          <span>${escapeHtml(t("wizard.step4.check_power"))}</span>
          <span class="badge ${env.power.warning ? "badge-warn" : "badge-ok"}">${escapeHtml(env.power.warning ?? t("wizard.step4.power_ok"))}</span>
        </div>
      </div>
      <div class="guide-box">${escapeHtml(t("wizard.step4.power_tip"))}</div>
      <div class="toolbar">
        <button class="btn" data-action="open-power">${escapeHtml(t("wizard.step4.btn_power_settings"))}</button>
        <button class="btn btn-primary" data-nav="dashboard">${escapeHtml(t("wizard.step4.btn_finish"))}</button>
      </div>
    </div>
  `;
}

function renderDiagnostics(env: EnvOverview): string {
  const diag = state.diagnostics;
  const proxies = diag?.detectedProxies ?? [];
  const proxyBanner =
    proxies.length > 0
      ? `<div class="banner banner-warn"><span>${escapeHtml(t("diag.proxy_detected", { apps: proxies.join(", ") }))}</span></div>`
      : `<div class="banner banner-info"><span>${escapeHtml(t("diag.proxy_none"))}</span></div>`;

  const onlinePeers = env.tailscale.peers.filter((p) => p.online);
  const peerRows =
    onlinePeers.length === 0
      ? `<div style="color:var(--text-muted);font-size:13px">${escapeHtml(t("dashboard.empty"))}</div>`
      : `<div class="checklist">
          ${onlinePeers
            .map((p) => {
              const idx = env.tailscale.peers.findIndex((x) => x.tailscaleIp === p.tailscaleIp);
              const ping = state.pingMap[p.tailscaleIp];
              const endpoint = ping?.endpoint ?? p.curAddr ?? (p.relay ? `DERP(${p.relay})` : "-");
              return `
                <div class="check-item">
                  <div>
                    <strong>${escapeHtml(p.hostname)}</strong>
                    <span class="mono" style="color:var(--text-muted);margin-left:8px">${escapeHtml(p.tailscaleIp)}</span>
                    <span class="mono" style="color:var(--text-muted);margin-left:8px">${escapeHtml(endpoint)}</span>
                  </div>
                  <div class="toolbar" style="gap:8px">
                    ${renderRouteBadge(p)}
                    <button class="btn btn-sm" data-ping-idx="${idx}" ${state.pingingIps[p.tailscaleIp] ? "disabled" : ""}>${btnContent(!!state.pingingIps[p.tailscaleIp], t("dashboard.btn.ping"))}</button>
                  </div>
                </div>
              `;
            })
            .join("")}
         </div>`;

  const jsCode =
    state.diagJsMode === "merge"
      ? diag?.jsMergeSnippet ?? ""
      : diag?.jsOverrideSnippet ?? "";

  return `
    <div class="page-header">
      <div>
        <h1 class="page-title">${escapeHtml(t("diag.title"))}</h1>
        <p class="page-desc">${escapeHtml(t("diag.description"))}</p>
      </div>
      <button class="btn" data-action="refresh-diag" ${state.refreshing ? "disabled" : ""}>${btnContent(state.refreshing, t("diag.btn_refresh"))}</button>
    </div>

    <div class="wizard-step">
      <h2 class="wizard-step-title">${escapeHtml(t("diag.proxy_title"))}</h2>
      ${proxyBanner}
      <div class="guide-box">${escapeHtml(t("diag.clash_hint"))}</div>
    </div>

    <div class="wizard-step">
      <h2 class="wizard-step-title">${escapeHtml(t("diag.peers_title"))}</h2>
      ${peerRows}
    </div>

    <div class="wizard-step">
      <div class="wizard-step-head">
        <h2 class="wizard-step-title">${escapeHtml(t("diag.clash_js_title"))}</h2>
        <button class="btn btn-sm btn-primary" data-copy-snippet="js">${escapeHtml(t("diag.btn_copy_js"))}</button>
      </div>
      <div class="guide-box">
        <strong>${escapeHtml(t("diag.clash_guide_title"))}</strong>
        <p>${escapeHtml(t("diag.clash_guide_1"))}</p>
        <p>${escapeHtml(t("diag.clash_guide_2"))}</p>
        <p>${escapeHtml(t("diag.clash_guide_3"))}</p>
      </div>
      <div class="toolbar">
        <button class="btn btn-sm ${state.diagJsMode === "new" ? "btn-primary" : ""}" data-js-mode="new">${escapeHtml(t("diag.js_mode_new"))}</button>
        <button class="btn btn-sm ${state.diagJsMode === "merge" ? "btn-primary" : ""}" data-js-mode="merge">${escapeHtml(t("diag.js_mode_merge"))}</button>
      </div>
      <pre class="code-block">${escapeHtml(jsCode)}</pre>
    </div>

    <div class="wizard-step">
      <div class="wizard-step-head">
        <h2 class="wizard-step-title">${escapeHtml(t("diag.clash_yaml_title"))}</h2>
        <button class="btn btn-sm btn-primary" data-copy-snippet="yaml">${escapeHtml(t("diag.btn_copy_yaml"))}</button>
      </div>
      <pre class="code-block">${escapeHtml(diag?.yamlSnippet ?? "")}</pre>
    </div>

    <div class="wizard-step">
      <div class="wizard-step-head">
        <h2 class="wizard-step-title">${escapeHtml(t("diag.v2rayn_title"))}</h2>
        <button class="btn btn-sm btn-primary" data-copy-snippet="v2rayn">${escapeHtml(t("diag.btn_copy_v2rayn"))}</button>
      </div>
      <pre class="code-block">${escapeHtml(diag?.v2raynSnippet ?? "")}</pre>
    </div>

    <div class="wizard-step">
      <div class="wizard-step-head">
        <h2 class="wizard-step-title">${escapeHtml(t("diag.singbox_title"))}</h2>
        <button class="btn btn-sm btn-primary" data-copy-snippet="singbox">${escapeHtml(t("diag.btn_copy_singbox"))}</button>
      </div>
      <pre class="code-block">${escapeHtml(diag?.singboxSnippet ?? "")}</pre>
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
      : `<span class="badge badge-ok">${escapeHtml(t("settings.updates.up_to_date", { version: up.latestVersion }))}</span>`;
    const actionBtn =
      up.assetUrl && up.assetName
        ? `<button class="btn btn-primary" data-action="apply-update" ${state.busy ? "disabled" : ""}>${btnContent(
            state.activeAction === "apply-update",
            up.hasUpdate
              ? t("settings.updates.btn_upgrade", { version: up.latestVersion })
              : t("settings.updates.btn_reinstall", { version: up.latestVersion })
          )}</button>`
        : "";
    updateBox = `
      <div class="guide-box" style="display:flex;flex-direction:column;gap:8px">
        <div class="wizard-step-head">
          ${statusBadge}
          <span class="mono" style="font-size:11.5px">${escapeHtml(t("settings.updates.source", { source: up.source }))}</span>
        </div>
        ${up.releaseNotes ? `<div class="update-notes">${escapeHtml(up.releaseNotes)}</div>` : ""}
        <div class="toolbar">${actionBtn}</div>
      </div>
    `;
  }

  const customClass = state.config.mirrorPreset === "custom" ? "field" : "field hidden";

  return `
    <div class="wizard-step">
      <h2 class="wizard-step-title">${escapeHtml(t("settings.updates.title"))}</h2>
      <div style="color:var(--text-muted);font-size:13px">${escapeHtml(t("settings.updates.desc"))}</div>

      <div class="runtime-pill">
        <div>
          <span style="color:var(--text-muted);font-size:12px">${escapeHtml(t("settings.updates.runtime_mode"))}:</span>
          <span class="mono" style="margin-left:8px">${escapeHtml(rt?.exeDir ?? "")}</span>
        </div>
        ${modePill}
      </div>

      <div class="form-grid">
        <div class="field">
          <label for="set-mirror">${escapeHtml(t("settings.updates.mirror_label"))}</label>
          <select id="set-mirror">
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
        <input type="checkbox" id="set-prerelease" ${state.config.includePrerelease ? "checked" : ""} />
        <span>${escapeHtml(t("settings.updates.prerelease"))}</span>
      </label>

      <div class="toolbar">
        <button class="btn btn-primary" data-action="check-update" ${state.checkingUpdate ? "disabled" : ""}>${btnContent(state.checkingUpdate, t("settings.updates.btn_check"))}</button>
        <button class="btn" data-open-url="https://github.com/yuzhoujun/RustDeskTailscale/releases">${escapeHtml(t("settings.updates.btn_releases"))}</button>
      </div>

      ${updateBox}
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

  return `
    <div class="page-header">
      <div>
        <h1 class="page-title">${escapeHtml(t("settings.title"))}</h1>
        <p class="page-desc">${escapeHtml(t("settings.description"))}</p>
      </div>
    </div>

    <div class="wizard-step">
      <div class="form-grid">
        <div class="field">
          <label for="set-lang">${escapeHtml(t("settings.language"))}</label>
          <select id="set-lang">${localeOptions}</select>
        </div>
        <div class="field">
          <label for="set-theme">${escapeHtml(t("settings.theme"))}</label>
          <select id="set-theme">
            <option value="system" ${state.config.theme === "system" ? "selected" : ""}>${escapeHtml(t("settings.theme.system"))}</option>
            <option value="dark" ${state.config.theme === "dark" ? "selected" : ""}>${escapeHtml(t("settings.theme.dark"))}</option>
            <option value="light" ${state.config.theme === "light" ? "selected" : ""}>${escapeHtml(t("settings.theme.light"))}</option>
          </select>
        </div>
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
        <label for="set-rd-path">${escapeHtml(t("settings.custom_rustdesk_path"))}</label>
        <input id="set-rd-path" type="text" placeholder="${escapeHtml(t("settings.custom_rustdesk_placeholder"))}" value="${escapeHtml(state.config.customRustdeskPath ?? "")}" />
      </div>

      <div class="guide-box">${escapeHtml(t("settings.language_hint"))}</div>
      <div class="toolbar">
        <button class="btn" data-action="open-locales">${escapeHtml(t("settings.btn_open_locales"))}</button>
        <button class="btn" data-action="reload-locales">${escapeHtml(t("settings.btn_reload_locales"))}</button>
      </div>

      <label class="check-row">
        <input type="checkbox" id="set-autostart" ${state.autostart ? "checked" : ""} />
        <span>${escapeHtml(t("settings.autostart"))}</span>
      </label>

      <label class="check-row">
        <input type="checkbox" id="set-close-tray" ${state.config.closeToTray ? "checked" : ""} />
        <span>${escapeHtml(t("settings.close_to_tray"))}</span>
      </label>

      <div class="toolbar">
        <button class="btn btn-primary" data-action="save-settings">${escapeHtml(t("settings.btn_save"))}</button>
      </div>
    </div>

    ${renderUpdatesCard()}

    <div class="wizard-step">
      <h2 class="wizard-step-title">${escapeHtml(t("settings.about.title"))}</h2>
      <div style="color:var(--text-muted);font-size:13px">${escapeHtml(t("settings.about.body"))}</div>
      <div class="mono" style="font-size:12px;color:var(--text-muted)">RustDeskTailscale v${escapeHtml(state.runtime?.version ?? "0.2.0")} • MIT License</div>
    </div>
  `;
}

function render(resetScroll = false) {
  const root = document.getElementById("app");
  if (!root) return;

  const prevMain = root.querySelector<HTMLElement>(".main");
  const savedScroll = resetScroll ? 0 : prevMain ? prevMain.scrollTop : 0;

  const env = state.overview;
  const tsQuick = env
    ? env.tailscale.loggedIn
      ? `<span class="badge badge-ok">${escapeHtml(env.tailscale.localIp ?? "OK")}</span>`
      : `<span class="badge badge-warn">${escapeHtml(t("status.offline"))}</span>`
    : `<span class="badge badge-muted">...</span>`;

  const rdQuick = env
    ? env.rustdesk.serviceRunning
      ? `<span class="badge badge-ok">${escapeHtml(t("status.running"))}</span>`
      : `<span class="badge badge-warn">${escapeHtml(t("status.stopped"))}</span>`
    : `<span class="badge badge-muted">...</span>`;

  let bodyHtml = "";
  if (!env) {
    bodyHtml = `
      <div class="page-header">
        <div>
          <h1 class="page-title">${escapeHtml(t("app.title"))}</h1>
          <p class="page-desc">${escapeHtml(t("app.subtitle"))}</p>
        </div>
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

  const quickLangOpts = state.locales
    .map(
      (l) =>
        `<option value="${escapeHtml(l.code)}" ${getActiveLocaleCode() === l.code ? "selected" : ""}>${escapeHtml(l.nativeName)}</option>`
    )
    .join("");

  root.innerHTML = `
    <div class="layout">
      <aside class="sidebar">
        <div class="brand">
          <div class="brand-mark">RT</div>
          <div>
            <div class="brand-name">${escapeHtml(t("app.title"))}</div>
            <div class="brand-ver">v${escapeHtml(state.runtime?.version ?? "0.2.0")}</div>
          </div>
        </div>
        <nav class="nav">
          <button class="nav-btn ${state.tab === "dashboard" ? "active" : ""}" data-nav="dashboard">${escapeHtml(t("nav.dashboard"))}</button>
          <button class="nav-btn ${state.tab === "wizard" ? "active" : ""}" data-nav="wizard">${escapeHtml(t("nav.wizard"))}</button>
          <button class="nav-btn ${state.tab === "diagnostics" ? "active" : ""}" data-nav="diagnostics">${escapeHtml(t("nav.diagnostics"))}</button>
          <button class="nav-btn ${state.tab === "settings" ? "active" : ""}" data-nav="settings">${escapeHtml(t("nav.settings"))}</button>
        </nav>
        <div class="sidebar-footer">
          <div class="mini-stat"><span>${escapeHtml(t("status.tailscale"))}</span>${tsQuick}</div>
          <div class="mini-stat"><span>${escapeHtml(t("status.rustdesk"))}</span>${rdQuick}</div>
          <select id="quick-lang" aria-label="Language">${quickLangOpts}</select>
        </div>
      </aside>
      <main class="main">${bodyHtml}</main>
    </div>
  `;

  const nextMain = root.querySelector<HTMLElement>(".main");
  if (nextMain) {
    nextMain.scrollTop = savedScroll;
  }

  bindEvents();
}

function bindEvents() {
  document.querySelectorAll<HTMLElement>("[data-nav]").forEach((el) => {
    el.addEventListener("click", async () => {
      const target = el.dataset.nav as TabId;
      if (target) {
        const changed = state.tab !== target;
        state.tab = target;
        if (target === "diagnostics") {
          await refreshDiagnostics();
        }
        render(changed);
      }
    });
  });

  const quickLang = document.getElementById("quick-lang") as HTMLSelectElement | null;
  quickLang?.addEventListener("change", async () => {
    const code = quickLang.value;
    await loadLocale(code);
    await saveConfig({ ...state.config, language: code });
    render();
  });

  document.querySelectorAll<HTMLElement>("[data-open-url]").forEach((el) => {
    el.addEventListener("click", async () => {
      const url = el.dataset.openUrl;
      if (url) await invoke("open_external_url", { url });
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

  document.querySelectorAll<HTMLElement>("[data-ping-idx]").forEach((el) => {
    el.addEventListener("click", async (e) => {
      e.stopPropagation();
      const idx = Number(el.dataset.pingIdx);
      const peer = state.overview?.tailscale.peers[idx];
      if (peer) await runPingPeer(peer);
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
      await saveConfig({ ...state.config, peerPorts: nextPorts });
      showToast(t("msg.saved"));
    });
  });

  const selfIdInput = document.getElementById("self-hosted-id") as HTMLInputElement | null;
  selfIdInput?.addEventListener("input", () => {
    state.selfHostedIdInput = selfIdInput.value;
  });

  const setMirror = document.getElementById("set-mirror") as HTMLSelectElement | null;
  setMirror?.addEventListener("change", async () => {
    const preset = setMirror.value;
    const customWrap = document.getElementById("set-custom-mirror-wrap");
    if (customWrap) customWrap.classList.toggle("hidden", preset !== "custom");
    await saveConfig({ ...state.config, mirrorPreset: preset });
  });

  const setCustomMirror = document.getElementById("set-custom-mirror") as HTMLInputElement | null;
  setCustomMirror?.addEventListener("change", async () => {
    await saveConfig({ ...state.config, customMirrorPrefix: setCustomMirror.value.trim() });
  });

  // Wizard input bindings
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

  document.querySelectorAll<HTMLElement>("[data-action]").forEach((el) => {
    el.addEventListener("click", async () => {
      const action = el.dataset.action;
      if (!action) return;

      if (action === "refresh") {
        await refreshAll(false);
        return;
      }
      if (action === "refresh-diag") {
        await refreshDiagnostics();
        await refreshAll(false);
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
      if (action === "open-locales") {
        await invoke("open_locales_dir");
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
            showToast(res.details ? `${res.message} (${res.details})` : res.message, true);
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
        } finally {
          state.busy = false;
          state.activeAction = null;
          render();
        }
        return;
      }
      if (action === "login-ts") {
        const res = await invoke<ActionResult>("start_tailscale_login");
        await handleActionResult(res, false);
        window.clearInterval(loginPollTimer);
        loginPollTimer = window.setInterval(() => refreshAll(false), 3000);
        return;
      }
      if (action === "unattended-ts") {
        state.busy = true;
        state.activeAction = "unattended-ts";
        render();
        try {
          const res = await invoke<ActionResult>("set_tailscale_unattended", { enabled: true });
          await handleActionResult(res);
        } finally {
          state.busy = false;
          state.activeAction = null;
          render();
        }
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
      if (action === "deploy-rd") {
        const port = Number(state.wizardPort);
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
          showToast(t("msg.error_invalid_port"), true);
          return;
        }
        let serverConfigAction: ServerConfigAction;
        if (state.wizardServerMode === "update") {
          serverConfigAction = {
            type: "update",
            data: {
              customRendezvousServer: state.wizardIdServer,
              relayServer: state.wizardRelayServer,
              apiServer: state.wizardApiServer,
              key: state.wizardKey,
            },
          };
        } else if (state.wizardServerMode === "clear") {
          serverConfigAction = { type: "clearToDefault" };
        } else {
          serverConfigAction = { type: "preserve" };
        }

        const opts: RustDeskDeployOptions = {
          enableDirectIp: state.wizardEnableDirect,
          directPort: port,
          applyTailscaleFirewall: state.wizardStrictFw,
          disableBroadFirewallRules: state.wizardDisableBroadFw,
          serverConfigAction,
        };

        state.busy = true;
        state.activeAction = "deploy-rd";
        render();
        showToast(t("msg.deploy_running"));
        try {
          const res = await invoke<ActionResult>("deploy_rustdesk_config", { opts });
          if (res.success && state.config.defaultPort !== port) {
            await saveConfig({ ...state.config, defaultPort: port });
          }
          await handleActionResult(res);
        } finally {
          state.busy = false;
          state.activeAction = null;
          render();
        }
        return;
      }
      if (action === "save-settings") {
        const lang = (document.getElementById("set-lang") as HTMLSelectElement).value;
        const theme = (document.getElementById("set-theme") as HTMLSelectElement).value;
        const port = Number((document.getElementById("set-port") as HTMLInputElement).value);
        const connMode = (document.getElementById("set-conn-mode") as HTMLSelectElement)
          .value as ConnectionMode;
        const auto = (document.getElementById("set-autostart") as HTMLInputElement).checked;
        const closeToTray = (document.getElementById("set-close-tray") as HTMLInputElement).checked;
        const mirrorPreset = (document.getElementById("set-mirror") as HTMLSelectElement).value;
        const customMirrorPrefix = (
          document.getElementById("set-custom-mirror") as HTMLInputElement
        ).value.trim();
        const autoCheckUpdates = (
          document.getElementById("set-auto-update") as HTMLInputElement
        ).checked;
        const includePrerelease = (
          document.getElementById("set-prerelease") as HTMLInputElement
        ).checked;
        const customRustdeskPath = (
          document.getElementById("set-rd-path") as HTMLInputElement
        ).value.trim();

        if (!Number.isInteger(port) || port < 1 || port > 65535) {
          showToast(t("msg.error_invalid_port"), true);
          return;
        }

        await loadLocale(lang);
        await saveConfig({
          ...state.config,
          language: lang,
          theme,
          defaultPort: port,
          connectionMode: connMode,
          closeToTray,
          mirrorPreset,
          customMirrorPrefix,
          autoCheckUpdates,
          includePrerelease,
          customRustdeskPath,
        });
        await invoke("set_autostart_enabled", { enabled: auto });
        state.autostart = auto;
        showToast(t("msg.saved"));
        await refreshAll(false);
      }
    });
  });
}

async function bootstrap() {
  void listen<DownloadProgressEvent>("download-progress", (event) => {
    renderDownloadProgress(event.payload);
  });

  // Phase 1: Instant local initialization (< 15ms) -> paint themed shell & reveal window with 0 white flash
  const [cfg, locales, runtime] = await Promise.all([
    invoke<AppConfig>("get_app_config"),
    loadLocalesList(),
    invoke<RuntimeInfo>("get_runtime_info"),
  ]);
  state.config = cfg;
  state.locales = locales;
  state.runtime = runtime;
  applyTheme(cfg.theme);
  await loadLocale(cfg.language);
  render(true);
  await invoke("reveal_main_window");

  // Phase 2: Fast parallel fetch (Tailscale peers + RustDesk status)
  try {
    const fast = await invoke<EnvOverview>("get_fast_overview");
    state.overview = fast;
    syncWizardDefaults(fast);
    if (!fast.setupComplete) {
      state.tab = "wizard";
    }
    render();
  } catch (err) {
    showToast(String(err), true);
  }

  // Phase 3: Background health checks (Firewall + Power + Proxy detection)
  try {
    const port = state.overview?.rustdesk.directAccessPort ?? cfg.defaultPort;
    const [health, diag] = await Promise.all([
      invoke<SystemHealthResult>("get_system_health", { port }),
      invoke<ClashBypassSnippets>("get_network_diagnostics"),
    ]);
    state.diagnostics = diag;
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
      }
      render();
    }
  } catch (err) {
    showToast(String(err), true);
  }

  if (cfg.autoCheckUpdates) {
    void runUpdateCheck(true);
  }
}

bootstrap();
