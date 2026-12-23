# Third-Party Notices & Trademark Compliance

`RustDeskTailscale` is an independent open-source orchestrator and launcher. **Versions 0.5.5 and earlier are under the MIT License; version 0.6.0 and later versions are under the AGPL-3.0 License.** It is **not** affiliated with, endorsed by, or sponsored by Tailscale Inc. or RustDesk.

## No Bundling / Original Signatures Preserved

This repository contains **zero** binaries, installers, or trademarked icons from RustDesk or Tailscale:

- **Tailscale** (<https://tailscale.com/>)
  - Open-source client components are licensed under the **BSD-3-Clause** license; official Windows/macOS GUI clients and the Tailscale coordination service remain subject to Tailscale's official terms and certificates.
  - When triggered by the Setup Wizard, `RustDeskTailscale` invokes official system package channels (`winget install Tailscale.Tailscale`) or directs the user to official Tailscale download pages so the original vendor signature and certificate are preserved.

- **RustDesk** (<https://rustdesk.com/>)
  - Licensed under **AGPL-3.0**.
  - When triggered by the Setup Wizard, `RustDeskTailscale` invokes official package channels (`winget install RustDesk.RustDesk`) or directs the user to official RustDesk GitHub Releases so the original vendor signature, license, and binary remain unmodified.

## Rust & Frontend Dependencies

Open-source crates and npm packages used to build `RustDeskTailscale` (such as Tauri v2, `serde`, `toml_edit`, `dirs`, `chrono`, and Vite) remain governed by their respective MIT / Apache-2.0 licenses.
