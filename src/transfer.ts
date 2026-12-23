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
  SavedSession,
  SftpEntry,
  SftpListResult,
  TransferProgressEvent,
} from "./types";

export interface TransferCallbacks {
  showToast: (text: string, isError?: boolean) => void;
  getActiveSshSessions: () => ActiveSshSessionSummary[];
  getPeers: () => PeerInfo[];
  getPeerPorts: (hostname: string) => { rustdesk: number; rdp: number; ssh: number };
  getPeerProbe: (ip: string) => PeerProbeResult | undefined;
  getSavedSessions: () => SavedSession[];
  getHostDisplayName: (key: string, fallback: string) => string;
  openConnectForTransfer: (prefill?: {
    hostname?: string;
    ip?: string;
    port?: number;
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
  trash: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>`,
  pause: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>`,
  play: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="5 3 19 12 5 21 5 3"/></svg>`,
  close: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`,
};

interface DragPayload {
  side: "local" | "remote";
  path: string;
  name: string;
  isDir: boolean;
}

let mountEl: HTMLElement | null = null;
let cbs: TransferCallbacks | null = null;
let initialized = false;
let isVisible = false;

let localRoots: LocalFsRoot[] = [];
let localCwd = "";
let localParent: string | null = null;
let localEntries: LocalFsEntry[] = [];
let localSelected: string | null = null;
let localShowHidden = false;
let localLoading = false;

let activeSessionId: string | null = null;
let remoteHome = "";
let remoteCwd = "";
let remoteEntries: SftpEntry[] = [];
let remoteSelected: string | null = null;
let remoteShowHidden = false;
let remoteLoading = false;

const transfers = new Map<string, TransferProgressEvent>();
let activeDrag: DragPayload | null = null;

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
    if (localSelected && !localEntries.some((e) => e.path === localSelected)) {
      localSelected = null;
    }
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
    if (remoteSelected && !remoteEntries.some((e) => e.path === remoteSelected)) {
      remoteSelected = null;
    }
  } catch (err) {
    if (!silent) cbs?.showToast(String(err), true);
  } finally {
    remoteLoading = false;
    render();
  }
}

async function syncRemoteSessions(preferSessionId?: string) {
  const list = cbs?.getActiveSshSessions() ?? [];
  if (preferSessionId && list.some((s) => s.id === preferSessionId)) {
    const picked = list.find((s) => s.id === preferSessionId)!;
    activeSessionId = picked.id;
    remoteHome = picked.homeDir || picked.cwd || "/";
    await loadRemoteDir(picked.cwd || remoteHome);
    return;
  }
  if (activeSessionId && list.some((s) => s.id === activeSessionId)) {
    render();
    return;
  }
  if (list.length > 0) {
    const first = list[0];
    activeSessionId = first.id;
    remoteHome = first.homeDir || first.cwd || "/";
    await loadRemoteDir(first.cwd || remoteHome);
  } else {
    activeSessionId = null;
    remoteEntries = [];
    remoteCwd = "";
    remoteHome = "";
    remoteSelected = null;
    render();
  }
}

async function startUpload(item: { path: string; name: string; isDir: boolean }) {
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

async function startDownload(item: { path: string; name: string; isDir: boolean }) {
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
  const menu = document.createElement("div");
  menu.id = "ft-ctx-menu";
  menu.className = "sftp-ctx-menu";
  if (side === "local") {
    menu.innerHTML = `
      <button class="sftp-ctx-item" data-act="send">${FT_ICONS.send}<span>${esc(t("ft.ctx_upload"))}</span></button>
      <button class="sftp-ctx-item" data-act="open-dir">${FT_ICONS.folderOpen}<span>${esc(t("ft.ctx_open_dir"))}</span></button>
      <div class="sftp-ctx-sep"></div>
      <button class="sftp-ctx-item" data-act="mkdir">${FT_ICONS.mkdir}<span>${esc(t("ft.prompt_new_folder"))}</span></button>
      <button class="sftp-ctx-item" data-act="rename">${FT_ICONS.rename}<span>${esc(t("term.ctx_rename"))}</span></button>
      <button class="sftp-ctx-item" data-act="delete">${FT_ICONS.trash}<span>${esc(t("term.ctx_delete"))}</span></button>
    `;
  } else {
    menu.innerHTML = `
      <button class="sftp-ctx-item" data-act="recv">${FT_ICONS.recv}<span>${esc(t("ft.ctx_download"))}</span></button>
      <div class="sftp-ctx-sep"></div>
      <button class="sftp-ctx-item" data-act="mkdir">${FT_ICONS.mkdir}<span>${esc(t("ft.prompt_new_folder"))}</span></button>
      <button class="sftp-ctx-item" data-act="rename">${FT_ICONS.rename}<span>${esc(t("term.ctx_rename"))}</span></button>
      <button class="sftp-ctx-item" data-act="delete">${FT_ICONS.trash}<span>${esc(t("term.ctx_delete"))}</span></button>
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
        if (act === "send") await startUpload(entry);
        else if (act === "open-dir") await invoke("local_fs_open_folder", { path: entry.path });
        else if (act === "mkdir") {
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
          if (!window.confirm(t("ft.confirm_delete_local", { name: entry.name }))) return;
          try {
            await invoke("local_fs_delete", { path: entry.path, isDir: entry.isDir });
            await loadLocalDir(localCwd);
          } catch (err) {
            cbs?.showToast(String(err), true);
          }
        }
      } else if (activeSessionId) {
        if (act === "recv") await startDownload(entry);
        else if (act === "mkdir") {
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
          if (!window.confirm(t("term.confirm_delete", { name: entry.name }))) return;
          try {
            await invoke("sftp_delete", {
              sessionId: activeSessionId,
              path: entry.path,
              isDir: entry.isDir,
            });
            await loadRemoteDir(remoteCwd);
          } catch (err) {
            cbs?.showToast(String(err), true);
          }
        }
      }
    });
  });
}

function renderRemoteEmptyHtml(): string {
  const peers = cbs?.getPeers().filter((p) => p.online) ?? [];
  const savedCustomSsh = (cbs?.getSavedSessions() ?? []).filter(
    (s) => s.protocol === "ssh" && s.isCustomHost
  );
  const cards: string[] = [];

  for (const p of peers) {
    const ports = cbs?.getPeerPorts(p.hostname) ?? { rustdesk: 21118, rdp: 3389, ssh: 22 };
    const probe = cbs?.getPeerProbe(p.tailscaleIp);
    const displayName = cbs?.getHostDisplayName(p.hostname, p.hostname) ?? p.hostname;
    const sshOpen = probe?.sshOpen === true;
    const rdOpen = probe ? probe.rustdeskOpen : true;
    if (!sshOpen && !rdOpen) continue;
    cards.push(`
      <div class="ft-empty-row">
        <div>
          <strong>${esc(displayName)}</strong>
          <span class="home-addr-pill mono" style="margin-left:6px">TS ${esc(p.tailscaleIp)}</span>
        </div>
        <div class="toolbar" style="gap:6px">
          ${
            sshOpen
              ? `<button type="button" class="btn btn-sm btn-primary" data-ft-connect-peer="${esc(p.tailscaleIp)}" data-ft-connect-name="${esc(p.hostname)}" data-ft-connect-port="${ports.ssh}">${esc(t("ft.remote_quick_connect"))}</button>`
              : rdOpen
              ? `<button type="button" class="btn btn-sm" data-ft-rd-peer="${esc(p.tailscaleIp)}" data-ft-rd-port="${ports.rustdesk}">${esc(t("ft.remote_rd_fallback"))}</button>`
              : ""
          }
        </div>
      </div>
    `);
  }

  for (const s of savedCustomSsh) {
    cards.push(`
      <div class="ft-empty-row">
        <div>
          <strong>${esc(s.label || s.hostname || s.host)}</strong>
          <span class="home-addr-pill mono" style="margin-left:6px">NET ${esc(s.host)}:${s.port}</span>
        </div>
        <button type="button" class="btn btn-sm btn-primary" data-ft-connect-custom="${esc(s.host)}" data-ft-connect-name="${esc(s.hostname || s.host)}" data-ft-connect-port="${s.port}">${esc(t("ft.remote_quick_connect"))}</button>
      </div>
    `);
  }

  return `
    <div class="ft-empty">
      <div class="ft-empty-title">${esc(t("ft.remote_empty_title"))}</div>
      <div class="muted-note" style="font-size:12.5px;margin-bottom:12px">${esc(t("ft.remote_empty_hint"))}</div>
      <div class="ft-empty-list">${cards.join("")}</div>
      <button type="button" class="btn btn-primary" id="ft-empty-new-conn" style="margin-top:12px">${esc(t("ft.btn_connect_remote"))}</button>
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
                    item.status === "running" || item.status === "paused"
                      ? `<button type="button" class="icon-btn icon-btn-bordered" data-xfer-cancel="${esc(item.id)}" title="${esc(t("ft.btn_cancel"))}">${FT_ICONS.close}</button>`
                      : item.direction === "download" && item.status === "done"
                      ? `<button type="button" class="btn btn-sm" data-xfer-open="${esc(item.localPath)}">${esc(t("ft.btn_open_folder"))}</button>`
                      : ""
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

function render() {
  if (!mountEl || !isVisible) return;

  const sessionsList = cbs?.getActiveSshSessions() ?? [];
  const visibleLocal = localEntries.filter((e) => localShowHidden || !e.name.startsWith("."));
  const visibleRemote = remoteEntries.filter((e) => remoteShowHidden || !e.name.startsWith("."));

  const localRowsHtml = localLoading
    ? `<div class="sftp-empty">...</div>`
    : visibleLocal.length === 0
    ? `<div class="sftp-empty">—</div>`
    : visibleLocal
        .map(
          (e) => `
          <div class="ft-row ${localSelected === e.path ? "selected" : ""}" draggable="true" data-ft-draggable="true" data-ft-side="local" data-ft-path="${esc(e.path)}" data-ft-name="${esc(e.name)}" data-ft-dir="${e.isDir ? "1" : "0"}">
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
          (e) => `
          <div class="ft-row ${remoteSelected === e.path ? "selected" : ""}" draggable="true" data-ft-draggable="true" data-ft-side="remote" data-ft-path="${esc(e.path)}" data-ft-name="${esc(e.name)}" data-ft-dir="${e.isDir ? "1" : "0"}">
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
        <div class="toolbar" style="gap:6px">
          <select id="ft-session-select" style="max-width:260px;padding:4px 8px;font-size:12px">${sessionOpts}</select>
          <button type="button" class="btn btn-sm btn-primary" id="ft-btn-connect-remote">${esc(t("ft.btn_connect_remote"))}</button>
        </div>
      </div>

      <div class="ft-split">
        <div class="ft-pane" id="ft-pane-local" data-drop-target="local">
          <div class="ft-pane-head">
            <strong>${esc(t("ft.local_title"))}</strong>
            <button type="button" class="btn btn-sm btn-primary" id="ft-btn-send" ${!localSelected || !activeSessionId ? "disabled" : ""}>${esc(t("ft.btn_send"))}</button>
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
          <div class="ft-list" id="ft-local-list">
            <div class="ft-drop-banner">${esc(t("ft.drag_download_hint"))}</div>
            ${localRowsHtml}
          </div>
        </div>

        <div class="ft-pane" id="ft-pane-remote" data-drop-target="remote">
          <div class="ft-pane-head">
            <strong>${esc(t("ft.remote_title"))}</strong>
            <button type="button" class="btn btn-sm btn-primary" id="ft-btn-receive" ${!remoteSelected || !activeSessionId ? "disabled" : ""}>${esc(t("ft.btn_receive"))}</button>
          </div>
          <div class="ft-pathbar" ${!activeSessionId ? 'style="opacity:0.55;pointer-events:none"' : ""}>
            <button type="button" class="icon-btn icon-btn-bordered" id="ft-remote-up" title="Up">${FT_ICONS.up}</button>
            <button type="button" class="icon-btn icon-btn-bordered" id="ft-remote-home" title="Home">${FT_ICONS.home}</button>
            <input id="ft-remote-path" class="mono" type="text" value="${esc(formatRemoteDisplayPath(remoteCwd))}" />
            <button type="button" class="icon-btn icon-btn-bordered" id="ft-remote-mkdir" title="${esc(t("ft.prompt_new_folder"))}">${FT_ICONS.mkdir}</button>
            <button type="button" class="icon-btn icon-btn-bordered" id="ft-remote-hidden" title="Hidden">${remoteShowHidden ? FT_ICONS.eye : FT_ICONS.eyeOff}</button>
            <button type="button" class="icon-btn icon-btn-bordered" id="ft-remote-refresh" title="Refresh">${FT_ICONS.refresh}</button>
          </div>
          <div class="ft-list" id="ft-remote-list">
            <div class="ft-drop-banner">${esc(t("ft.drag_upload_hint"))}</div>
            ${remoteBodyHtml}
          </div>
        </div>
      </div>

      ${renderQueueHtml()}
    </div>
  `;

  bindEvents();
}

function bindEvents() {
  if (!mountEl) return;

  mountEl.querySelector<HTMLSelectElement>("#ft-session-select")?.addEventListener("change", (ev) => {
    const sid = (ev.target as HTMLSelectElement).value;
    if (sid) void syncRemoteSessions(sid);
  });
  mountEl.querySelector("#ft-btn-connect-remote")?.addEventListener("click", () => {
    cbs?.openConnectForTransfer();
  });
  mountEl.querySelector("#ft-empty-new-conn")?.addEventListener("click", () => {
    cbs?.openConnectForTransfer();
  });

  mountEl.querySelectorAll<HTMLElement>("[data-ft-connect-peer]").forEach((btn) => {
    btn.addEventListener("click", () => {
      cbs?.openConnectForTransfer({
        ip: btn.dataset.ftConnectPeer,
        hostname: btn.dataset.ftConnectName,
        port: Number(btn.dataset.ftConnectPort || "22"),
        isCustomHost: false,
      });
    });
  });
  mountEl.querySelectorAll<HTMLElement>("[data-ft-connect-custom]").forEach((btn) => {
    btn.addEventListener("click", () => {
      cbs?.openConnectForTransfer({
        ip: btn.dataset.ftConnectCustom,
        hostname: btn.dataset.ftConnectName,
        port: Number(btn.dataset.ftConnectPort || "22"),
        isCustomHost: true,
      });
    });
  });
  mountEl.querySelectorAll<HTMLElement>("[data-ft-rd-peer]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const ip = btn.dataset.ftRdPeer;
      const port = Number(btn.dataset.ftRdPort || "21118");
      if (ip) cbs?.openRustDeskTransfer(ip, port);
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

  // Send / Receive buttons
  mountEl.querySelector("#ft-btn-send")?.addEventListener("click", () => {
    const entry = localEntries.find((e) => e.path === localSelected);
    if (!entry) {
      cbs?.showToast(t("ft.select_item_hint"), true);
      return;
    }
    void startUpload(entry);
  });
  mountEl.querySelector("#ft-btn-receive")?.addEventListener("click", () => {
    const entry = remoteEntries.find((e) => e.path === remoteSelected);
    if (!entry) {
      cbs?.showToast(t("ft.select_item_hint"), true);
      return;
    }
    void startDownload(entry);
  });

  // File rows: click, dblclick, contextmenu, dragstart
  mountEl.querySelectorAll<HTMLElement>(".ft-row").forEach((row) => {
    const side = row.dataset.ftSide as "local" | "remote";
    const path = row.dataset.ftPath ?? "";
    const name = row.dataset.ftName ?? "";
    const isDir = row.dataset.ftDir === "1";

    row.addEventListener("click", () => {
      if (side === "local") localSelected = path;
      else remoteSelected = path;
      mountEl?.querySelectorAll(`.ft-row[data-ft-side="${side}"]`).forEach((r) => {
        r.classList.toggle("selected", (r as HTMLElement).dataset.ftPath === path);
      });
      const sendBtn = mountEl?.querySelector<HTMLButtonElement>("#ft-btn-send");
      const recvBtn = mountEl?.querySelector<HTMLButtonElement>("#ft-btn-receive");
      if (sendBtn) sendBtn.disabled = !localSelected || !activeSessionId;
      if (recvBtn) recvBtn.disabled = !remoteSelected || !activeSessionId;
    });
    row.addEventListener("dblclick", () => {
      if (!isDir) return;
      if (side === "local") void loadLocalDir(path);
      else void loadRemoteDir(path);
    });
    row.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const entry =
        side === "local"
          ? localEntries.find((x) => x.path === path)
          : remoteEntries.find((x) => x.path === path);
      if (entry) openFtContextMenu(e.clientX, e.clientY, side, entry);
    });
    row.addEventListener("dragstart", (e) => {
      const payload: DragPayload = { side, path, name, isDir };
      activeDrag = payload;
      try {
        e.dataTransfer?.setData("text/plain", JSON.stringify(payload));
        if (e.dataTransfer) e.dataTransfer.effectAllowed = "copy";
      } catch {
        // Fallback uses activeDrag
      }
    });
    row.addEventListener("dragend", () => {
      activeDrag = null;
      mountEl?.querySelectorAll(".ft-pane.drag-over").forEach((el) => el.classList.remove("drag-over"));
    });
  });

  // Drop zones between panes
  const bindDropPane = (id: string, targetSide: "local" | "remote") => {
    const pane = mountEl?.querySelector<HTMLElement>(id);
    if (!pane) return;
    pane.addEventListener("dragover", (e) => {
      const src = activeDrag;
      if (!src || src.side === targetSide) return;
      if (targetSide === "remote" && !activeSessionId) return;
      e.preventDefault();
      pane.classList.add("drag-over");
    });
    pane.addEventListener("dragleave", (e) => {
      if (!pane.contains(e.relatedTarget as Node | null)) {
        pane.classList.remove("drag-over");
      }
    });
    pane.addEventListener("drop", (e) => {
      pane.classList.remove("drag-over");
      let payload = activeDrag;
      if (!payload) {
        try {
          const raw = e.dataTransfer?.getData("text/plain");
          if (raw) payload = JSON.parse(raw) as DragPayload;
        } catch {
          payload = null;
        }
      }
      activeDrag = null;
      if (!payload || payload.side === targetSide) return;
      e.preventDefault();
      if (targetSide === "remote" && payload.side === "local") {
        void startUpload(payload);
      } else if (targetSide === "local" && payload.side === "remote") {
        void startDownload(payload);
      }
    });
  };
  bindDropPane("#ft-pane-local", "local");
  bindDropPane("#ft-pane-remote", "remote");

  // Queue controls
  mountEl.querySelector("#ft-clear-queue")?.addEventListener("click", () => {
    for (const [k, v] of Array.from(transfers.entries())) {
      if (v.status === "done" || v.status === "cancelled" || v.status === "error") {
        transfers.delete(k);
      }
    }
    render();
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

export function openFileTransferForSession(sessionId: string) {
  void syncRemoteSessions(sessionId);
}

export function updateFileTransferLocale() {
  if (isVisible) render();
}

export { isWindowsPath };
