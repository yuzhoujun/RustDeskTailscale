import "@xterm/xterm/css/xterm.css";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { t } from "./i18n";
import type {
  SftpEntry,
  SftpListResult,
  SshClosedEvent,
  SshConfigHint,
  SshConnectRequest,
  SshConnectResponse,
  SshMetricsEvent,
  SshOutputEvent,
} from "./types";

interface WorkbenchCallbacks {
  showToast: (text: string, isError?: boolean) => void;
  onSessionCountChange: (count: number) => void;
  getSavedSshPrefs: (hostname: string) => { user?: string; port?: number };
  saveSshPrefs: (hostname: string, user: string, port: number) => void;
}

interface TermSession {
  id: string;
  label: string;
  hostname: string;
  host: string;
  port: number;
  username: string;
  closed: boolean;
  sftpReady: boolean;
  homeDir: string;
  cwd: string;
  entries: SftpEntry[];
  showHidden: boolean;
  followCwd: boolean;
  metrics: SshMetricsEvent | null;
  term: Terminal;
  fit: FitAddon;
  paneEl: HTMLDivElement;
}

let mountEl: HTMLElement | null = null;
let callbacks: WorkbenchCallbacks | null = null;
let initialized = false;
let sftpVisible = true;
let activeId: string | null = null;
let showConnectModal = false;
let connecting = false;
let connectError = "";
let resizeObserver: ResizeObserver | null = null;
let pendingPrefill: { hostname: string; host: string; port: number; username: string; keyPath: string; detectedKeys: string[] } = {
  hostname: "",
  host: "",
  port: 22,
  username: "",
  keyPath: "",
  detectedKeys: [],
};

const sessions = new Map<string, TermSession>();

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

function parentDir(path: string): string {
  const cleaned = path.replace(/\/+$/, "");
  if (!cleaned || cleaned === "/") return "/";
  const idx = cleaned.lastIndexOf("/");
  if (idx <= 0) return "/";
  return cleaned.slice(0, idx);
}

function extractOsc7Path(text: string): string | null {
  const m = text.match(/\x1b\]7;file:\/\/[^/]*(\/[^\x07\x1b]*)(?:\x07|\x1b\\)/);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return m[1];
  }
}

function notifyCount() {
  let alive = 0;
  sessions.forEach((s) => {
    if (!s.closed) alive++;
  });
  callbacks?.onSessionCountChange(alive);
}

function fitActiveSession() {
  if (!activeId || !mountEl || mountEl.classList.contains("hidden")) return;
  const s = sessions.get(activeId);
  if (!s) return;
  requestAnimationFrame(() => {
    try {
      s.fit.fit();
      if (!s.closed) {
        void invoke("ssh_resize", {
          sessionId: s.id,
          cols: s.term.cols,
          rows: s.term.rows,
        });
      }
    } catch {
      // Ignore layout fit errors while hidden
    }
  });
}

function renderTabs() {
  const tabsEl = mountEl?.querySelector<HTMLElement>("#term-tabs");
  if (!tabsEl) return;
  const items = Array.from(sessions.values())
    .map(
      (s) => `
      <div class="term-tab ${s.id === activeId ? "active" : ""}" data-term-tab="${esc(s.id)}" title="${esc(`${s.username}@${s.host}:${s.port}`)}">
        <span class="term-tab-dot ${s.closed ? "closed" : "open"}"></span>
        <span class="term-tab-label">${esc(s.label)}</span>
        <button class="term-tab-close" data-term-close="${esc(s.id)}" aria-label="Close">×</button>
      </div>`
    )
    .join("");
  tabsEl.innerHTML = items;

  tabsEl.querySelectorAll<HTMLElement>("[data-term-tab]").forEach((el) => {
    el.addEventListener("click", (e) => {
      if ((e.target as HTMLElement).closest("[data-term-close]")) return;
      const id = el.dataset.termTab;
      if (id && sessions.has(id)) {
        switchToSession(id);
      }
    });
  });

  tabsEl.querySelectorAll<HTMLElement>("[data-term-close]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const id = btn.dataset.termClose;
      if (id) void closeSession(id);
    });
  });
}

function renderToolbar() {
  const btnNew = mountEl?.querySelector<HTMLElement>("#term-btn-new");
  const btnSftp = mountEl?.querySelector<HTMLElement>("#term-btn-sftp");
  if (btnNew) btnNew.textContent = t("term.new_session");
  if (btnSftp) {
    btnSftp.textContent = t("term.toggle_sftp");
    btnSftp.classList.toggle("active", sftpVisible);
  }
}

function renderSftp() {
  const sftpWrap = mountEl?.querySelector<HTMLElement>("#term-sftp-pane");
  if (!sftpWrap) return;
  sftpWrap.classList.toggle("hidden", !sftpVisible || !activeId);

  const s = activeId ? sessions.get(activeId) : null;
  if (!s || !sftpVisible) return;

  if (!s.sftpReady) {
    sftpWrap.innerHTML = `<div class="sftp-empty">${esc(t("term.sftp_unavailable"))}</div>`;
    return;
  }

  const visibleEntries = s.showHidden
    ? s.entries
    : s.entries.filter((e) => !e.name.startsWith("."));

  const listHtml =
    visibleEntries.length === 0
      ? `<div class="sftp-empty">${esc(t("term.sftp_empty"))}</div>`
      : visibleEntries
          .map(
            (e, idx) => `
          <div class="sftp-row" data-sftp-idx="${idx}" title="${esc(e.path)}">
            <span class="sftp-icon">${e.isDir ? "📁" : e.isSymlink ? "🔗" : "📄"}</span>
            <span class="sftp-name">${esc(e.name)}</span>
            <span class="sftp-size mono">${e.isDir ? "" : esc(formatSize(e.size))}</span>
            <span class="sftp-row-actions">
              ${e.isDir ? "" : `<button class="sftp-mini-btn" data-sftp-dl="${idx}" title="Download">↓</button>`}
              <button class="sftp-mini-btn danger" data-sftp-del="${idx}" title="Delete">×</button>
            </span>
          </div>`
          )
          .join("");

  sftpWrap.innerHTML = `
    <div class="sftp-toolbar">
      <button class="sftp-tool-btn" id="sftp-up" title="${esc(t("term.sftp_up"))}">↑</button>
      <button class="sftp-tool-btn" id="sftp-home" title="${esc(t("term.sftp_home"))}">~</button>
      <button class="sftp-tool-btn" id="sftp-refresh" title="${esc(t("term.sftp_refresh"))}">⟳</button>
      <button class="sftp-tool-btn" id="sftp-mkdir" title="${esc(t("term.sftp_mkdir"))}">+</button>
      <button class="sftp-tool-btn" id="sftp-upload" title="${esc(t("term.sftp_upload"))}">⇪</button>
      <button class="sftp-tool-btn ${s.showHidden ? "active" : ""}" id="sftp-hidden" title="${esc(t("term.sftp_hidden"))}">.*</button>
      <input type="file" id="sftp-file-input" multiple class="hidden" />
    </div>
    <input class="sftp-path mono" id="sftp-path-input" value="${esc(s.cwd)}" />
    <div class="sftp-list" id="sftp-drop-zone">${listHtml}</div>
    <label class="sftp-follow">
      <input type="checkbox" id="sftp-follow-cwd" ${s.followCwd ? "checked" : ""} />
      <span>${esc(t("term.sftp_follow_cwd"))}</span>
    </label>
  `;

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
    if (ev.key === "Enter") {
      void loadSftpDir(s.id, pathInput.value.trim() || "/");
    }
  });
  sftpWrap.querySelector("#sftp-mkdir")?.addEventListener("click", async () => {
    const name = window.prompt(t("term.sftp_mkdir_prompt"));
    if (!name || !name.trim()) return;
    const base = s.cwd.replace(/\/+$/, "");
    const target = `${base}/${name.trim()}`;
    try {
      await invoke("sftp_mkdir", { sessionId: s.id, path: target });
      await loadSftpDir(s.id, s.cwd);
    } catch (err) {
      callbacks?.showToast(String(err), true);
    }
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
  dropZone?.addEventListener("dragover", (e) => {
    e.preventDefault();
    dropZone.classList.add("drag-over");
  });
  dropZone?.addEventListener("dragleave", () => dropZone.classList.remove("drag-over"));
  dropZone?.addEventListener("drop", async (e) => {
    e.preventDefault();
    dropZone.classList.remove("drag-over");
    const files = e.dataTransfer?.files;
    if (!files) return;
    for (const file of Array.from(files)) {
      await uploadLocalFile(s, file);
    }
  });

  sftpWrap.querySelectorAll<HTMLElement>("[data-sftp-idx]").forEach((row) => {
    row.addEventListener("dblclick", async (e) => {
      if ((e.target as HTMLElement).closest("button")) return;
      const entry = visibleEntries[Number(row.dataset.sftpIdx)];
      if (!entry) return;
      if (entry.isDir) {
        await loadSftpDir(s.id, entry.path);
      } else {
        await downloadRemoteFile(s, entry.path);
      }
    });
  });

  sftpWrap.querySelectorAll<HTMLElement>("[data-sftp-dl]").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const entry = visibleEntries[Number(btn.dataset.sftpDl)];
      if (entry) await downloadRemoteFile(s, entry.path);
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
  const s = activeId ? sessions.get(activeId) : null;
  if (!s) {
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
  if (!empty) return;
  const hasAny = sessions.size > 0;
  empty.classList.toggle("hidden", hasAny);
  if (!hasAny) {
    empty.innerHTML = `
      <div class="term-empty-card">
        <h3>${esc(t("term.empty_title"))}</h3>
        <p>${esc(t("term.empty_desc"))}</p>
        <button class="btn btn-primary" id="term-empty-new">${esc(t("term.new_session"))}</button>
      </div>
    `;
    empty.querySelector("#term-empty-new")?.addEventListener("click", () => {
      void openTerminalConnectModal();
    });
  }
}

function renderConnectModal() {
  const modal = mountEl?.querySelector<HTMLElement>("#term-connect-modal");
  if (!modal) return;
  modal.classList.toggle("hidden", !showConnectModal);
  if (!showConnectModal) {
    modal.innerHTML = "";
    return;
  }

  const keyOptions = pendingPrefill.detectedKeys
    .map((k) => `<option value="${esc(k)}">`)
    .join("");

  modal.innerHTML = `
    <div class="modal-backdrop" id="term-modal-backdrop">
      <div class="modal-dialog" style="width:min(460px,calc(100vw - 32px))">
        <div class="modal-head">
          <div>
            <h3 class="modal-title">${esc(t("term.connect_title"))}</h3>
          </div>
          <button class="icon-btn" id="term-modal-close" aria-label="Close">×</button>
        </div>
        <form class="modal-body" id="term-connect-form">
          <div class="form-grid" style="grid-template-columns:1fr 110px">
            <div class="field">
              <label for="ssh-host">${esc(t("term.host"))}</label>
              <input id="ssh-host" type="text" required value="${esc(pendingPrefill.host)}" placeholder="100.x.x.x" />
            </div>
            <div class="field">
              <label for="ssh-port">${esc(t("term.port"))}</label>
              <input id="ssh-port" type="number" min="1" max="65535" required value="${pendingPrefill.port}" />
            </div>
          </div>
          <div class="form-grid">
            <div class="field">
              <label for="ssh-user">${esc(t("term.username"))}</label>
              <input id="ssh-user" type="text" required value="${esc(pendingPrefill.username)}" placeholder="root" />
            </div>
            <div class="field">
              <label for="ssh-auth">${esc(t("term.auth_mode"))}</label>
              <select id="ssh-auth">
                <option value="auto">${esc(t("term.auth_auto"))}</option>
                <option value="key">${esc(t("term.auth_key"))}</option>
                <option value="password">${esc(t("term.auth_password"))}</option>
              </select>
            </div>
          </div>
          <div class="field" id="ssh-key-wrap">
            <label for="ssh-key-path">${esc(t("term.key_path"))}</label>
            <input id="ssh-key-path" type="text" list="ssh-key-list" value="${esc(pendingPrefill.keyPath)}" placeholder="~/.ssh/id_ed25519" />
            <datalist id="ssh-key-list">${keyOptions}</datalist>
          </div>
          <div class="field" id="ssh-passphrase-wrap">
            <label for="ssh-passphrase">${esc(t("term.passphrase"))}</label>
            <input id="ssh-passphrase" type="password" autocomplete="off" />
          </div>
          <div class="field" id="ssh-password-wrap">
            <label for="ssh-password">${esc(t("term.password"))}</label>
            <input id="ssh-password" type="password" autocomplete="current-password" />
          </div>
          ${connectError ? `<div class="badge badge-err" style="white-space:normal;padding:7px 10px">${esc(connectError)}</div>` : ""}
          <div class="modal-footer" style="padding:10px 0 0;background:transparent;border-top:none">
            <button type="button" class="btn" id="term-modal-cancel">${esc(t("term.btn_cancel"))}</button>
            <button type="submit" class="btn btn-primary" ${connecting ? "disabled" : ""}>${connecting ? esc(t("term.connecting")) : esc(t("term.btn_connect"))}</button>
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
  modal.querySelector("#term-modal-backdrop")?.addEventListener("click", (e) => {
    if ((e.target as HTMLElement).id === "term-modal-backdrop") closeModal();
  });

  const authSel = modal.querySelector<HTMLSelectElement>("#ssh-auth");
  const syncAuthFields = () => {
    const mode = authSel?.value ?? "auto";
    modal.querySelector("#ssh-key-wrap")?.classList.toggle("hidden", mode === "password");
    modal.querySelector("#ssh-passphrase-wrap")?.classList.toggle("hidden", mode === "password");
    modal.querySelector("#ssh-password-wrap")?.classList.toggle("hidden", mode === "key");
  };
  authSel?.addEventListener("change", syncAuthFields);
  syncAuthFields();

  modal.querySelector<HTMLFormElement>("#term-connect-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (connecting) return;
    const host = (modal.querySelector<HTMLInputElement>("#ssh-host")?.value ?? "").trim();
    const port = Number(modal.querySelector<HTMLInputElement>("#ssh-port")?.value ?? "22");
    const username = (modal.querySelector<HTMLInputElement>("#ssh-user")?.value ?? "").trim();
    const authType = (authSel?.value ?? "auto") as "auto" | "key" | "password";
    const keyPath = (modal.querySelector<HTMLInputElement>("#ssh-key-path")?.value ?? "").trim();
    const keyPassphrase = modal.querySelector<HTMLInputElement>("#ssh-passphrase")?.value ?? "";
    const password = modal.querySelector<HTMLInputElement>("#ssh-password")?.value ?? "";

    connecting = true;
    connectError = "";
    renderConnectModal();
    try {
      const req: SshConnectRequest = {
        host,
        port,
        username,
        authType,
        password: password || null,
        keyPath: keyPath || null,
        keyPassphrase: keyPassphrase || null,
        cols: 100,
        rows: 30,
        label: pendingPrefill.hostname || host,
      };
      const res = await invoke<SshConnectResponse>("ssh_connect", { req });
      callbacks?.saveSshPrefs(pendingPrefill.hostname || host, username, port);
      showConnectModal = false;
      connectError = "";
      createSessionPane(res, pendingPrefill.hostname || host);
    } catch (err) {
      connectError = String(err);
    } finally {
      connecting = false;
      renderConnectModal();
    }
  });
}

function createSessionPane(res: SshConnectResponse, hostname: string) {
  const panesEl = mountEl?.querySelector<HTMLElement>("#term-panes");
  if (!panesEl) return;

  const paneEl = document.createElement("div");
  paneEl.className = "term-pane";
  panesEl.appendChild(paneEl);

  const term = new Terminal({
    cursorBlink: true,
    fontSize: 13,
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
    label: `${res.username}@${hostname || res.host}`,
    hostname,
    host: res.host,
    port: res.port,
    username: res.username,
    closed: false,
    sftpReady: res.sftpReady,
    homeDir: res.initialCwd || "/",
    cwd: res.initialCwd || "/",
    entries: [],
    showHidden: false,
    followCwd: true,
    metrics: null,
    term,
    fit,
    paneEl,
  };

  term.onData((data) => {
    if (!session.closed) {
      void invoke("ssh_write", { sessionId: session.id, data });
    }
  });

  sessions.set(session.id, session);
  notifyCount();
  switchToSession(session.id);

  if (session.sftpReady) {
    void loadSftpDir(session.id, session.cwd);
  }
}

function switchToSession(id: string) {
  activeId = id;
  sessions.forEach((s) => {
    s.paneEl.classList.toggle("hidden", s.id !== id);
  });
  renderTabs();
  renderEmptyState();
  renderSftp();
  renderMonitor();
  fitActiveSession();
  sessions.get(id)?.term.focus();
}

async function closeSession(id: string) {
  const s = sessions.get(id);
  if (!s) return;
  sessions.delete(id);
  s.paneEl.remove();
  s.term.dispose();
  if (!s.closed) {
    void invoke("ssh_disconnect", { sessionId: id });
  }
  if (activeId === id) {
    const next = Array.from(sessions.keys()).pop() ?? null;
    activeId = next;
  }
  notifyCount();
  if (activeId) {
    switchToSession(activeId);
  } else {
    renderTabs();
    renderEmptyState();
    renderSftp();
    renderMonitor();
  }
}

async function loadSftpDir(sessionId: string, path: string) {
  const s = sessions.get(sessionId);
  if (!s || !s.sftpReady) return;
  try {
    const res = await invoke<SftpListResult>("sftp_list_dir", { sessionId, path });
    s.cwd = res.cwd;
    s.entries = res.entries;
    if (activeId === sessionId) renderSftp();
  } catch (err) {
    callbacks?.showToast(String(err), true);
  }
}

async function uploadLocalFile(s: TermSession, file: File) {
  try {
    const buf = await file.arrayBuffer();
    const dataB64 = arrayBufferToBase64(buf);
    const saved = await invoke<string>("sftp_upload_file", {
      sessionId: s.id,
      remoteDir: s.cwd,
      filename: file.name,
      dataB64,
    });
    callbacks?.showToast(t("term.sftp_uploaded", { path: saved }));
    await loadSftpDir(s.id, s.cwd);
  } catch (err) {
    callbacks?.showToast(String(err), true);
  }
}

async function downloadRemoteFile(s: TermSession, remotePath: string) {
  try {
    const saved = await invoke<string>("sftp_download_file", {
      sessionId: s.id,
      remotePath,
    });
    callbacks?.showToast(t("term.sftp_downloaded", { path: saved }));
  } catch (err) {
    callbacks?.showToast(String(err), true);
  }
}

export function initTerminalWorkbench(container: HTMLElement, cb: WorkbenchCallbacks) {
  if (initialized) return;
  initialized = true;
  mountEl = container;
  callbacks = cb;

  mountEl.innerHTML = `
    <div class="term-shell">
      <div class="term-topbar">
        <div class="term-tabs" id="term-tabs"></div>
        <div class="term-top-actions">
          <button class="btn btn-sm" id="term-btn-sftp">${esc(t("term.toggle_sftp"))}</button>
          <button class="btn btn-primary btn-sm" id="term-btn-new">${esc(t("term.new_session"))}</button>
        </div>
      </div>
      <div class="term-body">
        <aside class="sftp-pane hidden" id="term-sftp-pane"></aside>
        <div class="term-stage">
          <div class="term-panes" id="term-panes"></div>
          <div class="term-empty" id="term-empty"></div>
        </div>
      </div>
      <footer class="term-monitor hidden" id="term-monitor-bar"></footer>
      <div id="term-connect-modal" class="hidden"></div>
    </div>
  `;

  mountEl.querySelector("#term-btn-new")?.addEventListener("click", () => {
    void openTerminalConnectModal();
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
    if (!s) return;
    const bytes = base64ToBytes(ev.payload.dataB64);
    s.term.write(bytes);
    if (s.followCwd && s.sftpReady) {
      const text = new TextDecoder().decode(bytes);
      const nextCwd = extractOsc7Path(text);
      if (nextCwd && nextCwd !== s.cwd) {
        void loadSftpDir(s.id, nextCwd);
      }
    }
  });

  void listen<SshClosedEvent>("ssh-closed", (ev) => {
    const s = sessions.get(ev.payload.sessionId);
    if (!s) return;
    s.closed = true;
    s.term.writeln(`\r\n\x1b[33m[${ev.payload.reason}]\x1b[0m`);
    notifyCount();
    renderTabs();
    if (activeId === s.id) renderMonitor();
  });

  void listen<SshMetricsEvent>("ssh-metrics", (ev) => {
    const s = sessions.get(ev.payload.sessionId);
    if (!s) return;
    s.metrics = ev.payload;
    if (activeId === s.id) renderMonitor();
  });

  renderToolbar();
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
    fitActiveSession();
    if (activeId) sessions.get(activeId)?.term.focus();
  }
}

export async function openTerminalConnectModal(prefill?: {
  hostname?: string;
  ip?: string;
  port?: number;
}) {
  const host = prefill?.ip ?? "";
  const hostname = prefill?.hostname ?? "";
  const saved = hostname ? callbacks?.getSavedSshPrefs(hostname) : undefined;

  let hint: SshConfigHint = { matchedUser: null, matchedPort: null, identityFiles: [] };
  try {
    hint = await invoke<SshConfigHint>("get_ssh_config_hint", { hostIp: host, hostname });
  } catch {
    // Ignore hint lookup errors
  }

  pendingPrefill = {
    hostname,
    host,
    port: saved?.port ?? hint.matchedPort ?? prefill?.port ?? 22,
    username: saved?.user ?? hint.matchedUser ?? "",
    keyPath: hint.identityFiles[0] ?? "",
    detectedKeys: hint.identityFiles,
  };
  connectError = "";
  showConnectModal = true;
  renderConnectModal();
  setTimeout(() => {
    const target = pendingPrefill.username
      ? mountEl?.querySelector<HTMLInputElement>("#ssh-password")
      : mountEl?.querySelector<HTMLInputElement>("#ssh-user");
    target?.focus();
  }, 30);
}

export function updateTerminalLocale() {
  renderToolbar();
  renderEmptyState();
  renderSftp();
  renderMonitor();
  if (showConnectModal) renderConnectModal();
}

export function disposeTerminalObserver() {
  resizeObserver?.disconnect();
  resizeObserver = null;
}
