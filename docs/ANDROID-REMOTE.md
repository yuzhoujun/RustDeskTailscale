# Android / 老人手机远控调研

目标：从 Windows 电脑远控家中老人的 Android 手机，尽量减少老人操作。

## 结论

| 方案 | 老人操作 | 无人值守 | 安全/可审计 | 评价 |
| --- | --- | --- | --- | --- |
| 手机厂商「远程协助/屏幕共享/家庭空间」 | 最少（接码/点一次允许） | 取决于厂商 | 厂商签名，最稳 | **首选** |
| scrcpy over Tailscale + ADB | 首次开 USB 调试，之后基本无操作 | ADB 保持开启时可 | 开源可审计，但 ADB 是 shell 级权限 | **次选** |
| RustDesk Android 作为被控端 | 每次开 App、点共享屏幕、开无障碍/输入 | 基本不行 | 官方开源，但系统限制多 | 临时帮忙 |
| XControl / 被控服务（B 站包） | 首次需 USB + `adb tcpip 5555` | 依赖 ADB 常驻 | 闭源 debug + 第三方 ADB 隧道 | **不建议** |

## 厂商远程协助

- OPPO / OnePlus / Realme 的屏幕共享属于同一生态；
- vivo、小米、华为各有自己的「远程协助/亲情守护/家庭空间」；
- 跨厂商没有统一方案；优先用手机自带、同品牌或同生态的协助功能。
- 老人端通常只需接码/点一次允许，不需要 Tailscale、RustDesk 或 ADB。

## scrcpy over Tailscale

一次性设置：

```text
手机：开发者选项 -> USB 调试
电脑：USB 连接手机
adb tcpip 5555
adb connect <手机 Tailscale IP>:5555
scrcpy
```

之后只要 ADB TCP 还开启、开发者选项未被系统关闭，就可以直接连接，无需老人操作。

限制：

- 重启、切换网络、部分 ROM 会自动关闭开发者选项/无线调试，需要重新 USB 设置；
- ADB over TCP 是 shell 级权限，不要暴露到公网；建议只走 Tailscale，并用 ACL 限制；
- 部分手机 7 天不用会自动关开发者选项，无法做到真正“设一次永久可用”。

## RustDesk Android

- 手机控电脑：体验可以，Tailscale 在线即可；
- 电脑控手机：每次需要打开 RustDesk、授予屏幕捕获、开启输入控制/无障碍；非 root 很难无人值守；
- Android 的 Direct IP 监听支持有限，电脑不一定能像连 Windows 一样直接连 `100.x:21118`；
- 适合有人在场时临时协助。

## 关于 B 站 XControl / 被控服务包

静态审计（未运行样本）发现：

- 控制器 `com.xlfd.xcontrol` 是 **debug 构建**，内置 `scrcpy-server-v5.0`、`libadbpairing.so`；
- 被控端 `com.xlfd.gongwangtong` 申请 `WRITE_SECURE_SETTINGS`、`DUMP`、`RECEIVE_BOOT_COMPLETED`，包含 `AdbKeepAliveService`、`ShellService`、`AutoStartBroadReceiver`；
- 原生库 `libnpc.so`（约 24 MB，隧道类）和 `libspake2.so`；
- DEX 中存在 `https://lsftp.site/api/adbtunnel/`、`adb connect`、`adb pairing_auth` 等字符串；
- 压缩包内附带 `adb.exe`、`fastboot.exe` 和 `adb tcpip 5555` 脚本。

结论：它本质上是 **scrcpy + ADB 配对 + 第三方 ADB 隧道** 的闭源套装，不是普通远程桌面 App。它可能不是传统木马，但会把手机 ADB shell 通过第三方服务隧道暴露，风险高且不可审计。**不要安装到老人手机。**

参考哈希（仅记录，不包含样本）：

```text
xcontrol-1.0.61-universal-debug.apk
dcb388a6ad5af4d1e5614084bff46ebb13368468245f5f445ea2d440e76e8f6d

被控服务-1.3.77-universal.apk
ba6593921abde3816f7fbbd29b0f6b03f633eeeff1b57243e2880cfc73d6e23c
```

## 手机端 Tailscale

- 如果使用 scrcpy/RustDesk：建议 Android **Always-on VPN** + 电池不限制，保持 100.x 可达；
- 如果使用厂商远程协助：不需要 Tailscale。

## 后续可做的功能

- GUI 中识别 Android 设备，自动走 scrcpy 而不是 RustDesk Direct IP；
- 一键执行 `adb connect` + 启动 scrcpy；
- 检测开发者选项/ADB 状态，失败时提示重新 USB 设置；
- 不做 ADB 隧道、不内置 ADB 私钥、不暴露 5555 到公网。
