export type ConnectionMode = "tailscaleDirect" | "selfHostedPublic";

export interface AppConfig {
  language: string;
  defaultPort: number;
  peerPorts: Record<string, number>;
  connectionMode: ConnectionMode;
  closeToTray: boolean;
  theme: string;
}

export interface PeerInfo {
  hostname: string;
  os: string;
  online: boolean;
  tailscaleIp: string;
  ipv6: string | null;
  dnsName: string;
  effectivePort: number;
}

export interface TailscaleStatus {
  installed: boolean;
  binaryPath: string | null;
  running: boolean;
  loggedIn: boolean;
  backendState: string;
  selfHostname: string | null;
  localIp: string | null;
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
  serviceRunning: boolean;
  directIpEnabled: boolean;
  directAccessPort: number | null;
  portListening: boolean;
  userConfigPath: string | null;
  serviceConfigPath: string | null;
  serverConfig: RustDeskServerConfig;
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
  version: string;
  source: string;
}

export interface LocalePack {
  meta: {
    code: string;
    name: string;
    nativeName: string;
    version: string;
    author: string;
  };
  source: string;
  messages: Record<string, string>;
}
