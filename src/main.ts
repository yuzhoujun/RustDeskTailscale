import "./styles.css";
import { invoke } from "@tauri-apps/api/core";
import { getActiveLocaleCode, loadLocale, loadLocalesList, t } from "./i18n";
import type {
  ActionResult,
  AppConfig,
  ConnectionMode,
  EnvOverview,
  LocaleSummary,
  PeerInfo,
  RustDeskDeployOptions,
  ServerConfigAction,
} from "./types";

type TabId = "dashboard" | "wizard" | "settings";

interface UiState {
  tab: TabId;
  overview: EnvOverview | null;
  config: AppConfig;
  locales: LocaleSummary[];
  autostart: boolean;
  busy: boolean;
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
  toast: { text: string; isError: boolean } | null;
}

const state: UiState = {
  tab: "dashboard",
  overview: null,
  config: {
    language: "auto",
    defaultPort: 21118,
    peerPorts: {},
    connectionMode: "tailscaleDirect",
    closeToTray: true,
    theme: "system",
  },
  locales: [],
  autostart: false,
  busy: false,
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
  toast: null,
};

let toastTimer: number | undefined;
let loginPollTimer: number | undefined;

function showToast(text: string, isError = false) {
  state.toast = { text, isError };
  render();
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    state.toast = null;
    render();
  }, 4500);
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

async function refreshAll(showWizardIfIncomplete = false) {
  try {
    const [overview, cfg, autostart] = await Promise.all([
      invoke<EnvOverview>("get_env_overview"),
      invoke<AppConfig>("get_app_config"),
      invoke<boolean>("get_autostart_enabled"),
    ]);
    state.overview = overview;
    state.config = cfg;
    state.autostart = autostart;
    applyTheme(cfg.theme);
    syncWizardDefaults(overview);
    if (showWizardIfIncomplete && !overview.setupComplete) {
      state.tab = "wizard";
    }
    if (overview.tailscale.loggedIn && loginPollTimer) {
      window.clearInterval(loginPollTimer);
      loginPollTimer = undefined;
    }
  } catch (err) {
    showToast(String(err), true);
  }
  render();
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

async function handleActionResult(res: ActionResult, refreshAfter = true) {
  const text = res.details ? `${res.message} (${res.details})` : res.message;
  showToast(text, !res.success);
  if (refreshAfter) {
    await refreshAll(false);
  }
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
      ? `<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:26px">${escapeHtml(t("dashboard.empty"))}</td></tr>`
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
                <td class="mono">${escapeHtml(p.tailscaleIp)}</td>
                <td>
                  <input class="port-input mono" type="number" min="1" max="65535" value="${port}" data-port-host="${escapeHtml(p.hostname)}" />
                </td>
                <td class="mono" style="color:var(--text-muted)">${escapeHtml(p.dnsName)}</td>
                <td>
                  <div class="toolbar" style="gap:6px">
                    <button class="btn btn-primary btn-sm" data-connect-idx="${idx}" ${p.online ? "" : "disabled"}>${escapeHtml(t("dashboard.btn.connect"))}</button>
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
        <button class="btn" data-action="refresh" ${state.busy ? "disabled" : ""}>${escapeHtml(t("dashboard.btn.refresh"))}</button>
        <button class="btn" data-action="restart-rustdesk" ${state.busy ? "disabled" : ""}>${escapeHtml(t("dashboard.btn.restart_service"))}</button>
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

  const serverInfoText = env.rustdesk.serverConfig.hasSelfHosted && detectedServer
    ? t("wizard.step3.self_hosted_detected", { server: detectedServer })
    : t("wizard.step3.self_hosted_none");

  const updateFieldsClass = state.wizardServerMode === "update" ? "form-grid" : "form-grid hidden";

  return `
    <div class="page-header">
      <div>
        <h1 class="page-title">${escapeHtml(t("wizard.title"))}</h1>
        <p class="page-desc">${escapeHtml(t("wizard.description"))}</p>
      </div>
      <button class="btn" data-action="refresh" ${state.busy ? "disabled" : ""}>${escapeHtml(t("wizard.step4.btn_recheck"))}</button>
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
        <button class="btn ${env.tailscale.installed ? "" : "btn-primary"}" data-action="install-ts" ${state.busy ? "disabled" : ""}>${escapeHtml(t("wizard.step1.btn_install"))}</button>
        <button class="btn ${env.tailscale.installed && !env.tailscale.loggedIn ? "btn-primary" : ""}" data-action="login-ts" ${state.busy || !env.tailscale.installed ? "disabled" : ""}>${escapeHtml(t("wizard.step1.btn_login"))}</button>
        <button class="btn" data-action="unattended-ts" ${state.busy || !env.tailscale.installed ? "disabled" : ""}>${escapeHtml(t("wizard.step1.btn_unattended"))}</button>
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
      <div class="toolbar">
        <button class="btn ${env.rustdesk.installed ? "" : "btn-primary"}" data-action="install-rd" ${state.busy ? "disabled" : ""}>${escapeHtml(t("wizard.step2.btn_install"))}</button>
        <button class="btn" data-action="restart-rustdesk" ${state.busy || !env.rustdesk.installed ? "disabled" : ""}>${escapeHtml(t("wizard.step2.btn_restart"))}</button>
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
        <button class="btn btn-primary" data-action="deploy-rd" ${state.busy ? "disabled" : ""}>${escapeHtml(t("wizard.step3.btn_apply"))}</button>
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

    <div class="wizard-step">
      <h2 class="wizard-step-title">${escapeHtml(t("settings.about.title"))}</h2>
      <div style="color:var(--text-muted);font-size:13px">${escapeHtml(t("settings.about.body"))}</div>
      <div class="mono" style="font-size:12px;color:var(--text-muted)">RustDeskTailscale v0.1.0 • MIT License</div>
    </div>
  `;
}

function render() {
  const root = document.getElementById("app");
  if (!root) return;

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
    bodyHtml = `<div class="card">Loading environment...</div>`;
  } else if (state.tab === "dashboard") {
    bodyHtml = renderDashboard(env);
  } else if (state.tab === "wizard") {
    bodyHtml = renderWizard(env);
  } else {
    bodyHtml = renderSettings();
  }

  const toastHtml = state.toast
    ? `<div class="toast ${state.toast.isError ? "err" : ""}">${escapeHtml(state.toast.text)}</div>`
    : "";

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
            <div class="brand-ver">v0.1.0</div>
          </div>
        </div>
        <nav class="nav">
          <button class="nav-btn ${state.tab === "dashboard" ? "active" : ""}" data-nav="dashboard">${escapeHtml(t("nav.dashboard"))}</button>
          <button class="nav-btn ${state.tab === "wizard" ? "active" : ""}" data-nav="wizard">${escapeHtml(t("nav.wizard"))}</button>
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
    ${toastHtml}
  `;

  bindEvents();
}

function bindEvents() {
  document.querySelectorAll<HTMLElement>("[data-nav]").forEach((el) => {
    el.addEventListener("click", () => {
      const target = el.dataset.nav as TabId;
      if (target) {
        state.tab = target;
        render();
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

  document.querySelectorAll<HTMLElement>("[data-connect-idx]").forEach((el) => {
    el.addEventListener("click", async (e) => {
      e.stopPropagation();
      const idx = Number(el.dataset.connectIdx);
      const peer = state.overview?.tailscale.peers[idx];
      if (peer) await connectPeer(peer);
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
        showToast(t("msg.install_running"));
        try {
          const res = await invoke<ActionResult>("install_tailscale");
          await handleActionResult(res);
        } finally {
          state.busy = false;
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
        render();
        try {
          const res = await invoke<ActionResult>("set_tailscale_unattended", { enabled: true });
          await handleActionResult(res);
        } finally {
          state.busy = false;
          render();
        }
        return;
      }
      if (action === "install-rd") {
        state.busy = true;
        showToast(t("msg.install_running"));
        try {
          const res = await invoke<ActionResult>("install_rustdesk");
          await handleActionResult(res);
        } finally {
          state.busy = false;
          render();
        }
        return;
      }
      if (action === "restart-rustdesk") {
        state.busy = true;
        render();
        try {
          const res = await invoke<ActionResult>("restart_rustdesk_service");
          await handleActionResult(res);
        } finally {
          state.busy = false;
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
        showToast(t("msg.deploy_running"));
        try {
          const res = await invoke<ActionResult>("deploy_rustdesk_config", { opts });
          if (res.success && state.config.defaultPort !== port) {
            await saveConfig({ ...state.config, defaultPort: port });
          }
          await handleActionResult(res);
        } finally {
          state.busy = false;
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
        });
        await invoke("set_autostart_enabled", { enabled: auto });
        state.autostart = auto;
        showToast(t("msg.saved"));
        render();
      }
    });
  });
}

async function bootstrap() {
  const [cfg, locales] = await Promise.all([
    invoke<AppConfig>("get_app_config"),
    loadLocalesList(),
  ]);
  state.config = cfg;
  state.locales = locales;
  applyTheme(cfg.theme);
  await loadLocale(cfg.language);
  await refreshAll(true);
}

bootstrap();
