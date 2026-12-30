(function () {
  const REPO = "yuzhoujun/RustDeskTailscale";
  const GITCODE_REPO = "yuzhoujun111/RustDeskTailscale";
  let currentVersion = "0.6.5";

  const I18N = {
    zh: {
      "nav.preview": "预览",
      "nav.downloads": "下载",
      "nav.features": "特性",
      "nav.guide": "使用教程",
      "hero.title": "免公网中继 · 私有加密 P2P 直连远控",
      "hero.desc":
        "一键打通 Tailscale WireGuard 私有内网与 RustDesk IP 直连（100.x.y.z:21118）：无需租用 VPS 自建中继、零公网端口暴露，即可获得低延迟点对点远程桌面体验；同时内置终端、SFTP、虚拟屏与双栏文件传输。",
      "hero.cta_dl": "立即下载",
      "hero.cta_dl_win": "下载 Windows 安装版",
      "hero.cta_dl_linux": "下载 Linux (.deb)",
      "hero.cta_dl_mac": "下载 macOS (.dmg)",
      "hero.cta_all": "全部平台",
      "hero.cta_guide": "快速入门教程",
      "trust.p2p": "免中继 P2P 直连",
      "trust.stack": "Tauri v2 + Rust",
      "trust.clean": "零捆绑第三方二进制",
      "trust.vault": "Argon2id + AES-256-GCM",
      "trust.os": "Win · Linux · macOS",
      "scene.dashboard.tab": "设备面板",
      "scene.dashboard.title": "RustDeskTailscale — 设备面板",
      "scene.dashboard.cap": "沙箱示例数据 · 一键发起 Tailscale 加密 P2P 远程直连，并实时探测直连 / 虚拟屏 / 终端 / 传输四通道状态。",
      "scene.terminal.tab": "多窗口终端 & SFTP",
      "scene.terminal.title": "RustDeskTailscale — 终端工作台",
      "scene.terminal.cap": "沙箱示例数据 · 真实 xterm.js 终端、SFTP 侧栏、实时主机监控与 Edge 式多窗口拖拉合并。",
      "scene.transfer.tab": "双栏文件传输",
      "scene.transfer.title": "RustDeskTailscale — 文件传输",
      "scene.transfer.cap": "沙箱示例数据 · 本地与远程 SFTP 双栏传输，SSH 侧栏操作实时同步至底部传输队列。",
      "scene.diagnostics.tab": "网络优化",
      "scene.diagnostics.title": "RustDeskTailscale — 网络优化",
      "scene.diagnostics.cap": "沙箱示例数据 · 实时链路延迟、netcheck NAT 类型诊断及虚拟网卡（TUN）直连分流配置一键复制。",
      "scene.settings.tab": "隐私屏与环境",
      "scene.settings.title": "RustDeskTailscale — 系统设置",
      "scene.settings.cap": "沙箱示例数据 · 隐私屏模式 1/2 并列状态气泡、主控端自动请求偏好与 SSH 自动保活。",
      "dl.title": "下载与版本",
      "dl.sub": "支持安装版与免安装便携版，自动校验 SHA256SUMS.txt。",
      "dl.mirror": "下载源",
      "dl.mirror_direct": "GitHub 官方直连",
      "dl.mirror_gitcode": "AtomGit / GitCode 国内镜像",
      "dl.mirror_community": "社区加速镜像",
      "dl.recommended": "当前系统",
      "dl.win_setup": "安装版（NSIS）",
      "dl.win_setup_desc": "支持原地更新；卸载时可选移除关联软件（默认保留）。",
      "dl.win_portable": "便携版（ZIP）",
      "dl.win_portable_desc": "解压即用，配置随目录保存，支持内置自替换更新。",
      "dl.linux_deb": "系统安装包（DEB）",
      "dl.linux_deb_desc": "需 sudo/pkexec，适合个人桌面与开机即连服务器。",
      "dl.linux_appimage": "免安装便携（AppImage）",
      "dl.linux_appimage_desc": "Linux 专用单文件包，无需 root 即可作为主控端运行。",
      "dl.mac_dmg": "磁盘镜像（DMG）",
      "dl.mac_dmg_desc": "拖入 Applications 即可使用。",
      "feat.title": "核心特性",
      "feat.sub": "专注个人多端私有直连体验，零冗余配置。",
      "feat.fw_t": "核心：免中继加密 P2P 直连远控",
      "feat.fw_d": "通过 Tailscale WireGuard 建立点对点私有隧道直连 RustDesk（默认 21118），免 VPS 免公共中继；防火墙严格仅放行 100.64.0.0/10 与 fd7a:115c:a1e0::/48，并兼容自建 hbbs/hbbr。",
      "feat.term_t": "多窗口终端、SFTP 与虚拟屏（RDP）",
      "feat.term_d": "支持 Edge 式多独立窗口跨窗拖拉合并、SSH 自动保活与一键重连、完整 htop/tmux/vim 键鼠交互、UTF-16 预览/编辑及实时主机状态监控。",
      "feat.ft_t": "双栏文件传输工作台",
      "feat.ft_d": "本地与远程 SFTP / RustDesk 一体化传输，支持复选框与 Ctrl/Shift 多选、SSH 侧栏队列同步与自定义下载目录。",
      "feat.vault_t": "加密凭证库与白名单",
      "feat.vault_d": "Argon2id + AES-256-GCM 加密存储（支持软锁定与 .rtvault 加密备份导出/导入），并提供系统级多用户访问白名单。",
      "feat.net_t": "TSMP 唤醒与虚拟网卡（TUN）检测",
      "feat.net_d": "TSMP 轻量唤醒解决冷启动 DERP 中继，自动检测常见本地虚拟网卡（TUN）路由冲突并输出直连分流配置指引。",
      "feat.privacy_t": "隐私屏 1/2 与镜像更新",
      "feat.privacy_d": "Mode 1/2 并列状态气泡、主控端自动请求偏好与一键解除卡死遮罩；Windows 优先官方 MSI 签名校验升级。",
      "guide.title": "新手快速入门教程",
      "guide.sub": "5 分钟完成 Tailscale 注册与 RustDesk 加密直连。",
      "g1.t": "注册免费 Tailscale 个人账号",
      "g1.p": "在向导点击「安装 Tailscale」后点击「登录账号」，浏览器会自动打开授权页：",
      "g1.l1": "直接使用 GitHub、Google、Microsoft 或 Apple 账号登录（Sign in / Sign up），个人套餐永久免费（支持多达 100 台设备）。",
      "g1.l2": "点击授权（Connect）绑定当前设备；完成后在控制台（Machines）看到状态为 Connected 即表示成功，也可点右上角 Add device 添加设备。",
      "g1.l3": "在你的其他电脑、服务器或手机上安装 Tailscale，登录同一个账号即可自动互通（Ubuntu/Linux 为后台服务，无桌面图标属正常）。",
      "g1.ref1": "Tailscale 官方 Quickstart",
      "g1.ref2": "Tailscale 官方 RustDesk 指南",
      "g2.t": "Windows 一键部署直连与防火墙",
      "g2.l1": "打开「部署向导」安装 RustDesk，确保后台服务处于「运行中」。",
      "g2.l2": "勾选「开启 IP 直接访问」与「仅放行 Tailscale 网段（100.64.0.0/10）」，默认端口 21118。",
      "g2.l3": "点击「应用配置」通过 UAC 授权，工具会自动备份并更新 RustDesk2.toml 与 Defender 防火墙。",
      "g2.l4": "建议在向导「安全与访问密码」中设置固定密码（否则重启/锁屏后无法无人值守直连），并按需勾选「允许远程修改 RustDesk 配置」。",
      "g3.t": "Ubuntu / Linux：系统级安装 vs AppImage",
      "g3.l1": "个人桌面 / 有 sudo 权限的服务器：推荐安装 .deb 包，并在向导中通过 pkexec/sudo 安装 Tailscale 与 RustDesk 系统服务，以支持开机即连、真实 tailscale0 网卡与 ufw 防火墙。",
      "g3.l2": "仅作主控端 / 无 root 权限：下载 Linux 专用单文件 .AppImage，执行 chmod +x RustDeskTailscale-*.AppImage 后直接运行，无需解压 dpkg -x 或修改 .bashrc。",
      "g3.note": "提示：AppImage 是 Linux 通用的免安装单文件格式（并非 macOS/iOS；macOS 使用的是 .dmg）。多人共享的 Ubuntu 服务器若需开机未登录即可远控，建议由管理员统一部署系统级服务。",
      "g4.t": "Android / iOS 手机端配合方式",
      "g4.l1": "在手机安装官方 Tailscale App 并登录同一账号，开启 VPN 开关。",
      "g4.l2": "打开官方 RustDesk App，直接输入目标电脑的 Tailscale IP 与端口（例如 100.x.x.x:21118）即可直连。",
      "g5.t": "开启本地虚拟网卡（TUN）后无法 P2P 直连怎么办？",
      "g5.p": "打开软件内的「网络优化」页，点击检测到的本地网络分流客户端气泡，复制 Tailscale 网段直连分流配置并重启一次虚拟网卡，确保 tailscaled.exe 与 100.64.0.0/10 流量直连不发生路由冲突。",
      "footer.notice": "Tailscale 与 RustDesk 均为其各自所有者的商标与独立项目，本工具仅做本地编排与引导。",
    },
    en: {
      "nav.preview": "Preview",
      "nav.downloads": "Downloads",
      "nav.features": "Features",
      "nav.guide": "Guide",
      "hero.title": "Relay-Free Private P2P Remote Desktop",
      "hero.desc":
        "One-click Tailscale WireGuard mesh + RustDesk Direct IP (100.x.y.z:21118): no rented VPS relay and zero public port exposure for low-latency encrypted P2P remote control, bundled with SSH/SFTP, Virtual Screen (RDP), and dual-pane file transfer.",
      "hero.cta_dl": "Download Now",
      "hero.cta_dl_win": "Download for Windows",
      "hero.cta_dl_linux": "Download for Linux (.deb)",
      "hero.cta_dl_mac": "Download for macOS (.dmg)",
      "hero.cta_all": "All Platforms",
      "hero.cta_guide": "Quickstart Guide",
      "trust.p2p": "Relay-Free P2P Direct",
      "trust.stack": "Tauri v2 + Rust",
      "trust.clean": "Zero Bundled Binaries",
      "trust.vault": "Argon2id + AES-256-GCM",
      "trust.os": "Win · Linux · macOS",
      "scene.dashboard.tab": "Dashboard",
      "scene.dashboard.title": "RustDeskTailscale — Dashboard",
      "scene.dashboard.cap": "Sandbox demo data · One-click Tailscale encrypted P2P Direct Remote Desktop with live Direct, RDP, SSH, and Transfer probing.",
      "scene.terminal.tab": "Terminal & SFTP",
      "scene.terminal.title": "RustDeskTailscale — Terminal Workbench",
      "scene.terminal.cap": "Sandbox demo data · Real xterm.js shell, SFTP side pane, live metrics bar, and Edge-style detachable windows.",
      "scene.transfer.tab": "File Transfer",
      "scene.transfer.title": "RustDeskTailscale — Dual-Pane Transfer",
      "scene.transfer.cap": "Sandbox demo data · Dual-pane local + SFTP transfers with live queue sync from terminal side panes.",
      "scene.diagnostics.tab": "Network",
      "scene.diagnostics.title": "RustDeskTailscale — Network Optimization",
      "scene.diagnostics.cap": "Sandbox demo data · Real-time link probes, netcheck NAT diagnostics, and one-click virtual TUN direct-routing snippets.",
      "scene.settings.tab": "Privacy & Env",
      "scene.settings.title": "RustDeskTailscale — Settings",
      "scene.settings.cap": "Sandbox demo data · Parallel Privacy Mode 1/2 badges, controller auto-request preference, and SSH keepalive.",
      "dl.title": "Downloads",
      "dl.sub": "Installer and portable builds with SHA256SUMS.txt verification.",
      "dl.mirror": "Mirror",
      "dl.mirror_direct": "GitHub Direct",
      "dl.mirror_gitcode": "AtomGit / GitCode Mirror",
      "dl.mirror_community": "Community Mirror",
      "dl.recommended": "Your OS",
      "dl.win_setup": "Installer (NSIS)",
      "dl.win_setup_desc": "In-place updates; optional companion removal on uninstall (kept by default).",
      "dl.win_portable": "Portable (ZIP)",
      "dl.win_portable_desc": "Self-contained directory with built-in zip self-update.",
      "dl.linux_deb": "Debian Package (.deb)",
      "dl.linux_deb_desc": "Uses sudo/pkexec for boot-time remote access and kernel TUN.",
      "dl.linux_appimage": "Portable AppImage",
      "dl.linux_appimage_desc": "Single-file Linux binary; run as a client with zero root required.",
      "dl.mac_dmg": "macOS Disk Image (.dmg)",
      "dl.mac_dmg_desc": "Drag into Applications to launch.",
      "feat.title": "Core Features",
      "feat.sub": "Focused on private multi-device direct connections without clutter.",
      "feat.fw_t": "Core: Relay-Free P2P Direct Remote Desktop",
      "feat.fw_d": "Connects RustDesk directly over Tailscale WireGuard P2P tunnels (default port 21118) with zero VPS or public relays. Firewall restricts inbound access strictly to 100.64.0.0/10 and fd7a:115c:a1e0::/48, while staying compatible with self-hosted hbbs/hbbr.",
      "feat.term_t": "Multi-Window Terminal, SFTP & RDP",
      "feat.term_d": "Edge-style cross-window drag merging, SSH keepalive & quick reconnect, full htop/tmux/vim interaction, UTF-16 preview/edit, and live host metrics.",
      "feat.ft_t": "Dual-Pane File Transfer",
      "feat.ft_d": "Integrated local + SFTP and RustDesk transfer with checkbox & Ctrl/Shift multi-select, queue sync, and custom download folders.",
      "feat.vault_t": "Encrypted Vault & Whitelist",
      "feat.vault_d": "Argon2id + AES-256-GCM storage with soft lock and encrypted .rtvault backup export/import, plus OS-level user whitelist.",
      "feat.net_t": "TSMP Warmup & Virtual TUN Check",
      "feat.net_d": "Lightweight TSMP probing wakes cold tunnels; detects common local virtual TUN routing conflicts with one-click direct-routing guides.",
      "feat.privacy_t": "Privacy Mode 1/2 & Mirrors",
      "feat.privacy_d": "Parallel Mode 1/2 badges, controller auto-request toggle, stuck-overlay reset, and MSI-first signed Windows companion updates.",
      "guide.title": "Quickstart Guide",
      "guide.sub": "Set up Tailscale and encrypted RustDesk direct access in under 5 minutes.",
      "g1.t": "Create a Free Personal Tailscale Account",
      "g1.p": "Click Install Tailscale in the Setup Wizard, then click Sign In to open your browser:",
      "g1.l1": "Sign in with GitHub, Google, Microsoft, or Apple. The personal plan is free for up to 100 devices.",
      "g1.l2": "Click Connect / Authorize in the browser tab. RustDeskTailscale detects your new 100.x.x.x IP automatically.",
      "g1.l3": "Install Tailscale on your other PCs, Linux hosts, or phones and sign in with the exact same account.",
      "g1.ref1": "Tailscale Official Quickstart",
      "g1.ref2": "Tailscale + RustDesk Docs",
      "g2.t": "Windows One-Click Direct IP & Firewall",
      "g2.l1": "Install RustDesk via the Setup Wizard and confirm its background service is Running.",
      "g2.l2": "Enable Direct IP Access and Tailscale-only Firewall (100.64.0.0/10) on port 21118.",
      "g2.l3": "Click Apply Configuration (UAC prompt) to back up and update RustDesk2.toml and Windows Defender Firewall.",
      "g2.l4": "Set a permanent password in Security & Access Password for unattended access, and toggle Allow remote configuration modification as needed.",
      "g3.t": "Ubuntu / Linux: System Install vs AppImage",
      "g3.l1": "Personal desktop / sudo server: install the .deb package and use pkexec/sudo in the wizard for boot-time access, tailscale0, and ufw rules.",
      "g3.l2": "Unprivileged client only: download the Linux .AppImage, run chmod +x RustDeskTailscale-*.AppImage, and launch directly—no dpkg -x or .bashrc edits needed.",
      "g3.note": "Note: AppImage is a portable single-file format for Linux (not macOS/iOS; macOS uses .dmg). For shared Ubuntu servers needing boot-time unattended access, have an admin install the system services once.",
      "g4.t": "Android / iOS Companion Usage",
      "g4.l1": "Install the official Tailscale app, sign in with the same account, and turn the VPN toggle on.",
      "g4.l2": "Open the official RustDesk app and connect directly to <tailscale-ip>:21118.",
      "g5.t": "Stuck on DERP Relay With a Local Virtual TUN Active?",
      "g5.p": "Open Network Optimization in the app, select your detected local routing-client bubble, copy the Tailscale direct-routing configuration, and restart the virtual TUN adapter so tailscaled.exe and 100.64.0.0/10 traffic stay direct.",
      "footer.notice": "Tailscale and RustDesk are trademarks of their respective owners. This project is an independent local orchestrator.",
    },
  };

  function detectInitialLang() {
    const params = new URLSearchParams(window.location.search);
    const q = (params.get("lang") || "").toLowerCase();
    if (q.startsWith("zh")) return "zh";
    if (q.startsWith("en")) return "en";
    const saved = localStorage.getItem("rdts_docs_lang");
    if (saved === "zh" || saved === "en") return saved;
    return (navigator.language || "en").toLowerCase().startsWith("zh") ? "zh" : "en";
  }

  function detectInitialTheme() {
    const saved = localStorage.getItem("rdts_docs_theme");
    if (saved === "dark" || saved === "light") return saved;
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches
      ? "light"
      : "dark";
  }

  function detectVisitorOs() {
    const ua = (navigator.userAgent || "").toLowerCase();
    if (ua.includes("win")) return "windows";
    if (ua.includes("mac os") || ua.includes("macintosh")) return "macos";
    if (ua.includes("linux") && !ua.includes("android")) return "linux";
    return null;
  }

  let lang = detectInitialLang();
  let theme = detectInitialTheme();
  let activeScene = "dashboard";
  let communityMirrors = [];
  const visitorOs = detectVisitorOs();

  function updateShowcase() {
    const dict = I18N[lang];
    const img = document.getElementById("showcase-img");
    const titleEl = document.getElementById("showcase-title");
    const capEl = document.getElementById("showcase-caption");
    const targetSrc = `./assets/screenshots/${activeScene}-${lang}-${theme}.webp`;
    if (img && img.getAttribute("src") !== targetSrc) {
      img.classList.add("fading");
      img.onload = () => img.classList.remove("fading");
      img.onerror = () => img.classList.remove("fading");
      img.setAttribute("src", targetSrc);
    }
    if (titleEl) titleEl.textContent = dict[`scene.${activeScene}.title`] || "RustDeskTailscale";
    if (capEl) capEl.textContent = dict[`scene.${activeScene}.cap`] || "";
    document.querySelectorAll(".scene-tab").forEach((btn) => {
      const isActive = btn.getAttribute("data-scene") === activeScene;
      btn.classList.toggle("active", isActive);
      btn.setAttribute("aria-selected", String(isActive));
    });
    const lbImg = document.getElementById("lightbox-img");
    if (lbImg && !document.getElementById("lightbox")?.classList.contains("hidden")) {
      lbImg.setAttribute("src", targetSrc);
    }
  }

  function applyTheme(next) {
    theme = next;
    localStorage.setItem("rdts_docs_theme", theme);
    document.documentElement.setAttribute("data-theme", theme);
    updateShowcase();
  }

  function applyLang(next) {
    lang = next;
    localStorage.setItem("rdts_docs_lang", lang);
    document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
    const dict = I18N[lang];
    document.querySelectorAll("[data-i18n]").forEach((el) => {
      const key = el.getAttribute("data-i18n");
      if (key && dict[key]) el.textContent = dict[key];
    });
    const toggle = document.getElementById("lang-toggle");
    if (toggle) toggle.textContent = lang === "zh" ? "EN" : "中文";
    renderCommunityMirrorLabels();
    updateHeroOsCta();
    updateShowcase();
  }

  function renderCommunityMirrorLabels() {
    const select = document.getElementById("mirror-select");
    if (!select) return;
    const prefixLabel = I18N[lang]["dl.mirror_community"] || "Community Mirror";
    select.querySelectorAll("option[data-community-idx]").forEach((opt) => {
      const idx = Number(opt.getAttribute("data-community-idx"));
      const entry = communityMirrors[idx];
      if (!entry) return;
      const lat = typeof entry.latencyMs === "number" ? ` (${entry.latencyMs}ms)` : "";
      opt.textContent = `${prefixLabel} ${idx + 1}${lat}`;
    });
  }

  async function loadCommunityMirrors() {
    const select = document.getElementById("mirror-select");
    if (!select) return;
    try {
      const resp = await fetch("./mirrors.json", { cache: "no-store" });
      if (!resp.ok) return;
      const data = await resp.json();
      if (!data || !Array.isArray(data.mirrors)) return;
      communityMirrors = data.mirrors.filter(
        (m) => m && typeof m.prefix === "string" && /^https:\/\//.test(m.prefix)
      );
      select.querySelectorAll("option[data-community-idx]").forEach((opt) => opt.remove());
      communityMirrors.forEach((m, idx) => {
        const prefix = m.prefix.endsWith("/") ? m.prefix : `${m.prefix}/`;
        const opt = document.createElement("option");
        opt.value = `prefix:${prefix}`;
        opt.setAttribute("data-community-idx", String(idx));
        select.appendChild(opt);
      });
      renderCommunityMirrorLabels();
    } catch {
      // Keep static download sources when mirrors.json is unavailable
    }
  }

  function applyMirror(url, filename, mode) {
    if (mode === "gitcode") {
      return `https://gitcode.com/${GITCODE_REPO}/releases/download/v${currentVersion}/${filename}`;
    }
    if (typeof mode === "string" && mode.startsWith("prefix:")) {
      const prefix = mode.slice("prefix:".length);
      return `${prefix.endsWith("/") ? prefix : `${prefix}/`}${url}`;
    }
    return url;
  }

  function getAssetMap() {
    return {
      "win-setup": `RustDeskTailscale-${currentVersion}-win-x64-setup.exe`,
      "win-zip": `RustDeskTailscale-${currentVersion}-win-x64-portable.zip`,
      "linux-deb": `RustDeskTailscale-${currentVersion}-linux-amd64.deb`,
      "linux-appimage": `RustDeskTailscale-${currentVersion}-linux-x86_64.AppImage`,
      "mac-dmg": `RustDeskTailscale-${currentVersion}-macos-arm64.dmg`,
      sha256: "SHA256SUMS.txt",
    };
  }

  function updateHeroOsCta() {
    const dict = I18N[lang];
    const labelEl = document.getElementById("hero-os-dl-label");
    const linkEl = document.getElementById("hero-os-dl");
    const select = document.getElementById("mirror-select");
    const mode = select ? select.value : "direct";
    const base = `https://github.com/${REPO}/releases/download/v${currentVersion}`;
    const map = getAssetMap();

    let assetKey = null;
    let labelKey = "hero.cta_dl";
    if (visitorOs === "windows") {
      assetKey = "win-setup";
      labelKey = "hero.cta_dl_win";
    } else if (visitorOs === "linux") {
      assetKey = "linux-deb";
      labelKey = "hero.cta_dl_linux";
    } else if (visitorOs === "macos") {
      assetKey = "mac-dmg";
      labelKey = "hero.cta_dl_mac";
    }
    if (labelEl) labelEl.textContent = dict[labelKey] || dict["hero.cta_dl"];
    if (linkEl && assetKey) {
      const filename = map[assetKey];
      linkEl.setAttribute("href", applyMirror(`${base}/${filename}`, filename, mode));
    }

    document.querySelectorAll(".dl-card").forEach((card) => {
      const cardOs = card.getAttribute("data-os");
      const isRec = Boolean(visitorOs && cardOs === visitorOs);
      card.classList.toggle("recommended", isRec);
      const btn = card.querySelector("a.btn");
      if (btn && visitorOs) {
        btn.classList.toggle("btn-primary", isRec);
      }
    });
  }

  function updateDownloadLinks() {
    const select = document.getElementById("mirror-select");
    const mode = select ? select.value : "direct";
    const base = `https://github.com/${REPO}/releases/download/v${currentVersion}`;
    const map = getAssetMap();
    document.querySelectorAll("[data-asset]").forEach((a) => {
      const key = a.getAttribute("data-asset");
      if (key && map[key]) {
        const filename = map[key];
        a.setAttribute("href", applyMirror(`${base}/${filename}`, filename, mode));
      }
    });
    const pill = document.getElementById("version-pill");
    if (pill) pill.textContent = `v${currentVersion} · AGPL-3.0`;
    updateHeroOsCta();
  }

  function openLightbox() {
    const lb = document.getElementById("lightbox");
    const lbImg = document.getElementById("lightbox-img");
    if (!lb || !lbImg) return;
    lbImg.setAttribute("src", `./assets/screenshots/${activeScene}-${lang}-${theme}.webp`);
    lb.classList.remove("hidden");
  }

  function closeLightbox() {
    document.getElementById("lightbox")?.classList.add("hidden");
  }

  async function fetchLatestVersion() {
    try {
      const resp = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`);
      if (!resp.ok) return;
      const data = await resp.json();
      if (data && typeof data.tag_name === "string" && data.tag_name.length > 0) {
        currentVersion = data.tag_name.replace(/^v/, "");
        updateDownloadLinks();
      }
    } catch {
      // Keep fallback version
    }
  }

  document.getElementById("lang-toggle")?.addEventListener("click", () => {
    applyLang(lang === "zh" ? "en" : "zh");
  });
  document.getElementById("theme-toggle")?.addEventListener("click", () => {
    applyTheme(theme === "dark" ? "light" : "dark");
  });
  document.getElementById("mirror-select")?.addEventListener("change", updateDownloadLinks);

  document.querySelectorAll(".scene-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.getAttribute("data-scene");
      if (next) {
        activeScene = next;
        updateShowcase();
      }
    });
  });

  document.querySelector(".window-viewport")?.addEventListener("click", openLightbox);
  document.getElementById("showcase-zoom")?.addEventListener("click", openLightbox);
  document.getElementById("lightbox-close")?.addEventListener("click", closeLightbox);
  document.getElementById("lightbox")?.addEventListener("click", (e) => {
    if (e.target === e.currentTarget) closeLightbox();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeLightbox();
  });

  document.documentElement.setAttribute("data-theme", theme);
  applyLang(lang);
  updateDownloadLinks();
  loadCommunityMirrors();
  fetchLatestVersion();
})();
