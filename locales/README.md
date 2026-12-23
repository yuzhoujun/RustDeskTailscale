# Open Language Packs (`locales/`)

`RustDeskTailscale` ships with built-in `en-US` and `zh-CN` language packs and supports **external JSON language packs** without recompiling the application.

## How External Language Packs Work

At startup (and when clicking **Reload Language Packs** in **Settings**), the backend loads:

1. Built-in embedded packs (`en-US.json`, `zh-CN.json`).
2. External `*.json` files from:
   - `<executable_dir>/locales/`
   - `<user_config_dir>/RustDeskTailscale/locales/` (e.g. `%APPDATA%\RustDeskTailscale\locales\` on Windows, `~/.config/RustDeskTailscale/locales/` on Linux, `~/Library/Application Support/RustDeskTailscale/locales/` on macOS)

External files with the same `_meta.code` override built-in translations. Any missing keys automatically fall back to `en-US`, so partial translations still render safely.

## Contributing a New Language Pack

1. Copy [`en-US.json`](./en-US.json) to `<BCP-47-code>.json` (e.g., `ja-JP.json`, `de-DE.json`, `fr-FR.json`).
2. Update `_meta`:
   ```json
   "_meta": {
     "code": "ja-JP",
     "name": "Japanese",
     "nativeName": "日本語",
     "version": "0.1.0",
     "author": "Your Name"
   }
   ```
3. Translate the key-value entries while keeping placeholder tokens such as `{ip}`, `{target}`, `{device}`, `{server}`, `{details}`, `{count}` intact.
4. Test locally by dropping the file into the external `locales/` folder via **Settings → General → Language (folder icon)**, then submit a Pull Request!
