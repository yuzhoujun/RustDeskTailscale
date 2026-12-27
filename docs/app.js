(function () {
  const REPO = "yuzhoujun/RustDeskTailscale";
  const GITCODE_REPO = "yuzhoujun111/RustDeskTailscale";
  let currentVersion = "0.6.3";

  const I18N = {
    zh: {
      "nav.downloads": "下载",
      "nav.features": "特性",
      "nav.guide": "使用教程",
      "hero.title": "用 Tailscale 私有内网直连你的 RustDesk 设备",
      "hero.desc":
        "跨平台轻量化 GUI 工作台：集成直连端口与专属防火墙、内置 SSH / 本机终端与 SFTP 工作台、虚拟屏（RDP）、双栏文件传输、加密凭证库、多用户白名单以及 Tailscale / RustDesk 镜像加速更新。",
      "hero.cta_dl": "立即下载",
      "hero.cta_guide": "快速入门教程",
      "dl.title": "下载与版本",
      "dl.sub": "支持安装版与免安装便携版，自动校验 SHA256SUMS.txt。",
      "dl.mirror": "下载源",
      "dl.mirror_direct": "GitHub 官方直连",
      "dl.mirror_gitcode": "AtomGit / GitCode 国内镜像",
      "dl.mirror_ghfast": "ghfast.top 镜像",
      "dl.mirror_ghproxy": "gh-proxy.org 镜像",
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
      "feat.fw_t": "仅限 Tailscale 的专属防火墙",
      "feat.fw_d": "仅放行 100.64.0.0/10 与 fd7a:115c:a1e0::/48 访问直连端口，并可一键禁用过宽的 Any 入站规则。",
      "feat.term_t": "内置终端、虚拟屏与 SFTP",
      "feat.term_d": "集成多标签/多独立窗口 SSH 与本机 Shell（支持 Edge 式跨窗拖拉合并、保活与一键重连、完整 TUI 键鼠交互）、虚拟屏（RDP）、SFTP 侧栏（同步传输队列与 UTF-16 预览）及在线文本编辑。",
      "feat.ft_t": "双栏文件传输工作台",
      "feat.ft_d": "本地与远程 SFTP / RustDesk 传输一体化，支持复选框与 Ctrl/Shift 多选、主机合并与自定义默认下载目录。",
      "feat.vault_t": "加密凭证库与多用户白名单",
      "feat.vault_d": "Argon2id + AES-256-GCM 本地加密凭证库（支持总密码、软锁定与 .rtvault 加密备份导出/导入），并提供系统级多用户访问白名单与隐私屏 Mode 1/2 状态管理。",
      "feat.proxy_t": "TSMP 唤醒与智能代理绕过",
      "feat.proxy_d": "TSMP 轻量唤醒解决冷启动 DERP 中继，自动识别 Clash Verge、Mihomo、sing-box、v2rayN 并输出绕过规则。",
      "feat.mirror_t": "组件更新链条与镜像加速",
      "feat.mirror_d": "自动检测本软件与 Tailscale / RustDesk 新版本（Windows 优先官方 MSI 与签名校验），多镜像竞速回退与统一通知栈。",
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
      "g5.t": "开启代理 / TUN 后无法 P2P 直连怎么办？",
      "g5.p": "打开软件内的「网络优化」页，点击检测到的代理气泡（如 Clash Verge / Mihomo、v2rayN、sing-box），复制对应绕过规则并重启一次 TUN，确保 tailscaled.exe UDP 打洞与 100.64.0.0/10 直连不走代理。",
      "footer.notice": "Tailscale 与 RustDesk 均为其各自所有者的商标与独立项目，本工具仅做本地编排与引导。",
    },
    en: {
      "nav.downloads": "Downloads",
      "nav.features": "Features",
      "nav.guide": "Guide",
      "hero.title": "Direct P2P RustDesk Over Your Private Tailscale Mesh",
      "hero.desc":
        "A lightweight cross-platform desktop workbench for Tailscale + RustDesk: strict Tailscale-only firewall, built-in SSH / local shell / SFTP, Virtual Screen (RDP), dual-pane file transfer, encrypted vault, multi-user whitelist, and companion updates.",
      "hero.cta_dl": "Download Now",
      "hero.cta_guide": "Quickstart Guide",
      "dl.title": "Downloads",
      "dl.sub": "Installer and portable builds with SHA256SUMS.txt verification.",
      "dl.mirror": "Mirror",
      "dl.mirror_direct": "GitHub Direct",
      "dl.mirror_gitcode": "AtomGit / GitCode Mirror",
      "dl.mirror_ghfast": "ghfast.top Mirror",
      "dl.mirror_ghproxy": "gh-proxy.org Mirror",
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
      "feat.fw_t": "Tailscale-Only Firewall",
      "feat.fw_d": "Allows inbound Direct IP only from 100.64.0.0/10 and fd7a:115c:a1e0::/48, with one-click cleanup for broad Any-IP rules.",
      "feat.term_t": "Built-in Terminal, RDP & SFTP",
      "feat.term_d": "Multi-tab & detachable multi-window SSH / local shells (Edge-style drag merging, keepalive & quick reconnect, full TUI mouse/key support), Virtual Screen (RDP), SFTP side pane (queue sync & UTF-16 preview), and remote editor.",
      "feat.ft_t": "Dual-Pane File Transfer",
      "feat.ft_d": "Integrated local + remote SFTP and RustDesk transfer with checkbox & Ctrl/Shift multi-select, host merging, and default download folders.",
      "feat.vault_t": "Encrypted Vault & Multi-User Whitelist",
      "feat.vault_d": "Argon2id + AES-256-GCM vault with optional master password, soft lock, and .rtvault encrypted backup export/import, plus OS-level user whitelist and Privacy Mode 1/2 controls.",
      "feat.proxy_t": "TSMP Warmup & Proxy Bypass",
      "feat.proxy_d": "Lightweight TSMP probing wakes cold tunnels; detects Clash Verge, Mihomo, sing-box, and v2rayN and generates bypass rules.",
      "feat.mirror_t": "Companion Updates & Mirrors",
      "feat.mirror_d": "Tracks updates for the app, Tailscale, and RustDesk (Windows MSI-first with signature checks), mirror fallback, and unified notifications.",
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
      "g5.t": "Stuck on DERP Relay With a Proxy / TUN Active?",
      "g5.p": "Open Network Optimization in the app, select your detected proxy bubble (Clash Verge / Mihomo, v2rayN, or sing-box), copy the bypass rules, and toggle TUN off/on so tailscaled.exe UDP hole-punching bypasses the proxy.",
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

  let lang = detectInitialLang();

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
  }

  function applyMirror(url, filename, mode) {
    if (mode === "gitcode") {
      return `https://gitcode.com/${GITCODE_REPO}/releases/download/v${currentVersion}/${filename}`;
    }
    if (mode === "ghfast") return `https://ghfast.top/${url}`;
    if (mode === "ghproxy") return `https://gh-proxy.org/${url}`;
    return url;
  }

  function updateDownloadLinks() {
    const select = document.getElementById("mirror-select");
    const mode = select ? select.value : "direct";
    const base = `https://github.com/${REPO}/releases/download/v${currentVersion}`;
    const map = {
      "win-setup": `RustDeskTailscale-${currentVersion}-win-x64-setup.exe`,
      "win-zip": `RustDeskTailscale-${currentVersion}-win-x64-portable.zip`,
      "linux-deb": `RustDeskTailscale-${currentVersion}-linux-amd64.deb`,
      "linux-appimage": `RustDeskTailscale-${currentVersion}-linux-x86_64.AppImage`,
      "mac-dmg": `RustDeskTailscale-${currentVersion}-macos-arm64.dmg`,
    };
    document.querySelectorAll("[data-asset]").forEach((a) => {
      const key = a.getAttribute("data-asset");
      if (key && map[key]) {
        const filename = map[key];
        a.setAttribute("href", applyMirror(`${base}/${filename}`, filename, mode));
      }
    });
    const pill = document.getElementById("version-pill");
    if (pill) pill.textContent = `v${currentVersion} · AGPL-3.0`;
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
  document.getElementById("mirror-select")?.addEventListener("change", updateDownloadLinks);

  applyLang(lang);
  updateDownloadLinks();
  fetchLatestVersion();
})();
