export type ConnectionMode = "tailscaleDirect" | "selfHostedPublic";
export type RuntimeMode = "portable" | "installed";

export interface RuntimeInfo {
  mode: RuntimeMode;
  exeDir: string;
  configDir: string;
  localesDir: string;
  version: string;
  os: string;
  arch: string;
  traySupported: boolean;
}

export interface AppConfig {
  language: string;
  defaultPort: number;
  peerPorts: Record<string, number>;
  peerRdpPorts: Record<string, number>;
  peerSshPorts: Record<string, number>;
  peerSshUsers: Record<string, string>;
  peerAliases?: Record<string, string>;
  peerTransferDefaults?: Record<string, TransferDefaultPref>;
  sftpDownloadDir?: string;
  sftpDownloadNoPrompt?: boolean;
  sftpSessionDownloadPrefs?: Record<string, SftpSessionDownloadPref>;
  connectionMode: ConnectionMode;
  closeToTray: boolean;
  theme: string;
  mirrorPreset: string;
  customMirrorPrefix: string;
  autoCheckUpdates: boolean;
  autoUpdateScheduleEnabled?: boolean;
  autoUpdateIntervalHours?: number;
  includePrerelease: boolean;
  customRustdeskPath: string;
  autoPingOnOpen: boolean;
  showStartupTips: boolean;
  sidebarCollapsed: boolean;
  headlessPeers: Record<string, boolean>;
  terminalFontSize: number;
  autoSshDisplayProbe: boolean;
  sshKeepaliveEnabled?: boolean;
  sshKeepaliveIntervalSec?: number;
  sshAutoReconnect?: boolean;
  vaultLockPolicy?: VaultLockPolicy;
  externalEditorPreset?: string;
  externalEditorPath?: string;
  rdpQuality?: "smooth" | "low_bw" | "quality" | string;
  autoRequestPrivacyOnConnect?: boolean;
}

export interface PeerInfo {
  hostname: string;
  os: string;
  online: boolean;
  tailscaleIp: string;
  ipv6: string | null;
  dnsName: string;
  effectivePort: number;
  connectionType: string;
  curAddr: string | null;
  relay: string | null;
}

export interface PingResult {
  ip: string;
  reachable: boolean;
  mode: string;
  endpoint: string | null;
  latencyMs: number | null;
  rawOutput: string;
}

export interface DetectedProxyClient {
  id: string;
  label: string;
  matchedNames: string[];
  status: "running" | "installed";
}

export interface ClashBypassSnippets {
  detectedProxies: string[];
  detectedClients: DetectedProxyClient[];
  yamlSnippet: string;
  jsOverrideSnippet: string;
  jsMergeSnippet: string;
  v2raynSnippet: string;
  singboxSnippet: string;
}

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  isPrerelease: boolean;
  source: string;
  assetName: string | null;
  assetUrl: string | null;
  sha256sumsUrl: string | null;
  releaseNotes: string;
  releasePageUrl: string;
  error: string | null;
}

export interface DownloadProgressEvent {
  taskId: string;
  filename: string;
  downloadedBytes: number;
  totalBytes: number | null;
  percent: number | null;
  speedBps: number;
  stage: string;
  message: string | null;
}

export interface CompanionComponentUpdate {
  name: string;
  installed: boolean;
  currentVersion: string | null;
  latestVersion: string | null;
  hasUpdate: boolean;
  releasePageUrl: string;
  error: string | null;
}

export interface CompanionUpdateCheckResult {
  tailscale: CompanionComponentUpdate;
  rustdesk: CompanionComponentUpdate;
}

export interface TailscaleStatus {
  installed: boolean;
  binaryPath: string | null;
  version: string | null;
  running: boolean;
  loggedIn: boolean;
  backendState: string;
  selfHostname: string | null;
  localIp: string | null;
  selfIpv6?: string | null;
  authUrl: string | null;
  health?: string[];
  exitNodeActive?: boolean;
  unattended?: boolean | null;
  serviceStartMode?: string | null;
  bootWatchdogInstalled?: boolean | null;
  selfKeyExpiry?: string | null;
  peers: PeerInfo[];
  error: string | null;
}

export interface RustDeskServerConfig {
  rendezvousServer: string | null;
  customRendezvousServer: string | null;
  relayServer: string | null;
  apiServer: string | null;
  key: string | null;
  hasSelfHosted: boolean;
}

export interface RustDeskStatus {
  installed: boolean;
  binaryPath: string | null;
  version: string | null;
  serviceRunning: boolean;
  directIpEnabled: boolean;
  directAccessPort: number | null;
  portListening: boolean;
  userConfigPath: string | null;
  serviceConfigPath: string | null;
  serverConfig: RustDeskServerConfig;
  allowRemoteConfigModification: boolean;
  verificationMethod: string | null;
  hasPermanentPassword: boolean;
  enablePrivacyMode: boolean;
  privacyModeImpl: string | null;
  privacyModeConfigured: boolean;
  virtualDisplayDriverInstalled: boolean;
  virtualDisplayInfAvailable: boolean;
}

export interface FirewallStatus {
  supported: boolean;
  tailscaleRulePresent: boolean;
  tailscaleRulePort: number | null;
  strictModeActive: boolean;
  broadRustdeskRulesCount: number;
  details: string;
}

export interface PowerHealthStatus {
  checked: boolean;
  acSleepMinutes: number | null;
  acHibernateMinutes: number | null;
  warning: string | null;
}

export interface EnvOverview {
  os: string;
  isAdmin: boolean;
  tailscale: TailscaleStatus;
  rustdesk: RustDeskStatus;
  firewall: FirewallStatus;
  power: PowerHealthStatus;
  setupComplete: boolean;
}

export interface SystemHealthResult {
  firewall: FirewallStatus;
  power: PowerHealthStatus;
}

export interface SelfHostedServerInput {
  customRendezvousServer: string;
  relayServer: string;
  apiServer: string;
  key: string;
}

export type ServerConfigAction =
  | { type: "preserve" }
  | { type: "update"; data: SelfHostedServerInput }
  | { type: "clearToDefault" };

export interface RustDeskDeployOptions {
  enableDirectIp: boolean;
  directPort: number;
  applyTailscaleFirewall: boolean;
  disableBroadFirewallRules: boolean;
  serverConfigAction: ServerConfigAction;
  allowRemoteConfigModification?: boolean | null;
  verificationMethod?: string | null;
  permanentPassword?: string | null;
  enablePrivacyMode?: boolean | null;
  privacyModeImpl?: string | null;
}

export interface ActionResult {
  success: boolean;
  message: string;
  details: string | null;
  needsElevationCancelled: boolean;
}

export interface LocaleSummary {
  code: string;
  name: string;
  nativeName: string;
  shortCode: string;
  version: string;
  source: string;
}

export interface LocalePack {
  meta: {
    code: string;
    name: string;
    nativeName: string;
    shortCode: string;
    version: string;
    author: string;
  };
  source: string;
  messages: Record<string, string>;
}

export interface PeerProbeResult {
  ip: string;
  rustdeskOpen: boolean;
  rdpOpen: boolean;
  sshOpen: boolean;
}

export interface SshJumpHop {
  host: string;
  port: number;
  username?: string;
  authType?: string;
  password?: string | null;
  keyPath?: string | null;
  keyPassphrase?: string | null;
  credentialId?: string | null;
  deviceKeyId?: string | null;
  identitiesOnly?: boolean;
  sourceHint?: string | null;
}

export interface TunnelTemplate {
  id: string;
  localPort: number;
  remoteHost: string;
  remotePort: number;
  label: string;
  autoStart: boolean;
}

export interface SshConfigCandidate {
  alias: string;
  hostName: string | null;
  user: string | null;
  port: number | null;
  identityFile: string | null;
  proxyJump?: string | null;
  identitiesOnly?: boolean;
}

export interface SshConfigHint {
  matchedUser: string | null;
  matchedPort: number | null;
  matchedKey: string | null;
  matchedProxyJump?: string | null;
  matchedIdentitiesOnly?: boolean;
  identityFiles: string[];
  candidates?: SshConfigCandidate[];
  knownUsers?: string[];
}

export interface SshConnectRequest {
  host: string;
  port: number;
  username: string;
  authType: "auto" | "key" | "password";
  password?: string | null;
  keyPath?: string | null;
  keyPassphrase?: string | null;
  credentialId?: string | null;
  deviceKeyId?: string | null;
  identitiesOnly?: boolean;
  proxyJump?: string | null;
  jumpHops?: SshJumpHop[];
  savedSessionId?: string | null;
  cols: number;
  rows: number;
  label?: string | null;
  startupShell?: string | null;
}

export interface SshConnectResponse {
  sessionId: string;
  host: string;
  port: number;
  username: string;
  sftpReady: boolean;
  initialCwd: string;
}

export interface SshOutputEvent {
  sessionId: string;
  dataB64: string;
}

export interface SshClosedEvent {
  sessionId: string;
  reason: string;
}

export interface SftpEntry {
  name: string;
  path: string;
  isDir: boolean;
  isSymlink: boolean;
  size: number;
  mtime: number | null;
  permissions: number | null;
}

export interface SftpListResult {
  cwd: string;
  entries: SftpEntry[];
}

export interface SftpEntryDetails {
  name: string;
  path: string;
  isDir: boolean;
  isSymlink: boolean;
  size: number;
  uid: number | null;
  gid: number | null;
  mtime: number | null;
  permissions: number | null;
  linkTarget: string | null;
}

export interface SshDiskMetric {
  mount: string;
  usedPct: number;
}

export interface SshMetricsEvent {
  sessionId: string;
  hostname: string;
  cpuPct: number | null;
  memUsedGb: number | null;
  memTotalGb: number | null;
  netRxMbps: number | null;
  netTxMbps: number | null;
  uptime: string;
  users: string;
  disks: SshDiskMetric[];
}

export interface OpenSshStatus {
  supported: boolean;
  installed: boolean;
  running: boolean;
  port: number;
  details: string;
}

export interface RdpServerStatus {
  supported: boolean;
  installed: boolean;
  running: boolean;
  port: number;
  details: string;
}

export interface VaultLockPolicy {
  mode: "timeout" | "trigger" | string;
  timeoutMinutes: number;
  lockOnHide: boolean;
  lockOnBlur: boolean;
  lockOnClose: boolean;
  allowLaunchWhileLocked: boolean;
}

export interface SshDisplayStateEvent {
  sessionId: string;
  host: string;
  label: string | null;
  headless: boolean;
  detail?: string | null;
}

export interface SshTunnelInfo {
  tunnelId: string;
  sessionId: string;
  localPort: number;
  remoteHost: string;
  remotePort: number;
  label: string;
}

export interface VaultStatus {
  masterProtected: boolean;
  unlocked: boolean;
  lockState: "unlocked" | "softLocked" | "hardLocked" | string;
  canLaunchSaved: boolean;
  hasCredentials: boolean;
  credentialCount: number;
  deviceKeyCount: number;
  sessionCount: number;
  lockPolicy: VaultLockPolicy;
}

export interface SshDisplayProbeResult {
  state: "connected" | "headless" | "unknown" | string;
  detail?: string | null;
}

export interface VaultCredentialSummary {
  id: string;
  nickname: string;
  username: string;
  hasPassword: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface VaultDeviceKeySummary {
  id: string;
  nickname: string;
  host: string;
  username: string;
  keyPath: string;
  hasPassphrase: boolean;
  updatedAt: number;
}

export interface SavedSession {
  id: string;
  host: string;
  hostname: string;
  protocol: "ssh" | "rdp" | string;
  port: number;
  username: string;
  label: string;
  authType: string;
  credentialId?: string | null;
  deviceKeyId?: string | null;
  isCustomHost: boolean;
  linkedHost?: string | null;
  startupShell?: string | null;
  osHint?: string | null;
  proxyJump?: string | null;
  identitiesOnly?: boolean;
  tunnelTemplates?: TunnelTemplate[];
  fallbackSessionId?: string | null;
  updatedAt: number;
}

export interface VaultSnapshot {
  status: VaultStatus;
  credentials: VaultCredentialSummary[];
  deviceKeys: VaultDeviceKeySummary[];
  sessions: SavedSession[];
}

export interface VaultImportResult {
  snapshot: VaultSnapshot;
  addedCredentials: number;
  addedDeviceKeys: number;
  addedSessions: number;
}

export interface SaveCredentialInput {
  id?: string | null;
  nickname: string;
  username: string;
  password?: string | null;
}

export interface SaveDeviceKeyInput {
  id?: string | null;
  nickname: string;
  host: string;
  username: string;
  keyPath: string;
  passphrase?: string | null;
}

export interface SftpExternalWatchInfo {
  watchId: string;
  sessionId: string;
  remotePath: string;
  tempPath: string;
  filename: string;
}

export interface SftpExternalModifiedEvent {
  watchId: string;
  sessionId: string;
  host: string;
  remotePath: string;
  tempPath: string;
  filename: string;
}

export interface DetectedEditor {
  id: string;
  label: string;
  path: string;
}

export interface DerpLatencyEntry {
  id: number;
  code: string;
  latencyMs: number;
}

export interface NetcheckReport {
  available: boolean;
  udp: boolean;
  ipv4: boolean;
  ipv6: boolean;
  mappingVariesByDestIp: boolean | null;
  upnp: boolean;
  pmp: boolean;
  pcp: boolean;
  preferredDerpId: number | null;
  preferredDerpCode: string | null;
  preferredDerpMs: number | null;
  globalV4?: string | null;
  globalV6?: string | null;
  hairPinning?: boolean | null;
  topDerpLatencies?: DerpLatencyEntry[];
  captivePortal: boolean;
  tipCodes: string[];
  error: string | null;
}

export interface DiagPeerLinkInput {
  hostname: string;
  tailscaleIp: string;
  pingMode?: string | null;
  pingEndpoint?: string | null;
  pingLatencyMs?: number | null;
  rustdeskOpen?: boolean | null;
  rdpOpen?: boolean | null;
  sshOpen?: boolean | null;
}

export interface DiagnosticReportResult {
  markdown: string;
  sanitized: boolean;
  logCount: number;
  generatedAt: string;
}

export interface LocalShellProfile {
  id: string;
  label: string;
  program: string;
  args: string[];
  kind: string;
}

export interface LocalShellStartRequest {
  profileId?: string | null;
  program?: string | null;
  args?: string[] | null;
  cwd?: string | null;
  tabLabel?: string | null;
  cols: number;
  rows: number;
}

export interface LocalShellStartResponse {
  sessionId: string;
  label: string;
}

export interface LocalShellOutputEvent {
  sessionId: string;
  dataB64: string;
}

export interface LocalShellClosedEvent {
  sessionId: string;
  reason: string;
}

export interface LocalFsRoot {
  label: string;
  path: string;
}

export interface LocalFsEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  mtime: number | null;
}

export interface LocalFsListResult {
  cwd: string;
  parent: string | null;
  entries: LocalFsEntry[];
}

export interface TransferRequest {
  sessionId: string;
  direction: "upload" | "download";
  localPath: string;
  remotePath: string;
  isDir: boolean;
}

export interface TransferProgressEvent {
  id: string;
  sessionId: string;
  direction: "upload" | "download";
  filename: string;
  localPath: string;
  remotePath: string;
  isDir: boolean;
  transferredBytes: number;
  totalBytes: number;
  speedBps: number;
  status: "running" | "paused" | "done" | "cancelled" | "error";
  error: string | null;
}

export interface SftpSessionDownloadPref {
  downloadDir: string;
  noPrompt: boolean;
}

export interface TransferDefaultPref {
  protocol: "sftp" | "rustdesk" | string;
  host: string;
  port: number;
  savedSessionId?: string | null;
  username?: string | null;
}

export interface DetachedTermHandoff {
  sessionId: string;
  kind: "ssh" | "local";
  label: string;
  hostname: string;
  host: string;
  port: number;
  username: string;
  closed: boolean;
  sftpReady: boolean;
  homeDir: string;
  cwd: string;
  showHidden: boolean;
  followCwd: boolean;
  serializedBufferB64: string;
  reconnectReq?: SshConnectRequest | null;
  theme?: string | null;
  language?: string | null;
  terminalFontSize?: number | null;
  defaultDownloadDir?: string | null;
  sftpDownloadDir?: string | null;
  sftpDownloadNoPrompt?: boolean | null;
}

export interface DetachedWindowInfo {
  label: string;
  title: string;
  sessionCount: number;
}

export interface TcpEndpointProbeResult {
  open: boolean;
  latencyMs: number | null;
  osHint?: string | null;
}

export interface UserAccessPolicy {
  enabled: boolean;
  allowedUsers: string[];
  restrictShortcuts: boolean;
}

export interface UserAccessStatus {
  supported: boolean;
  currentUser: string;
  systemUsers: string[];
  policy: UserAccessPolicy;
  policyPath: string;
}

export interface ActiveSshSessionSummary {
  id: string;
  label: string;
  hostname: string;
  host: string;
  port: number;
  username: string;
  homeDir: string;
  cwd: string;
}
