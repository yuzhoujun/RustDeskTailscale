import { invoke } from "@tauri-apps/api/core";
import type { LocalePack, LocaleSummary } from "./types";

let currentMessages: Record<string, string> = {};
let currentCode = "en-US";

export async function loadLocalesList(): Promise<LocaleSummary[]> {
  return invoke<LocaleSummary[]>("list_locales");
}

export async function loadLocale(code: string): Promise<LocalePack> {
  const pack = await invoke<LocalePack>("get_locale_pack", {
    code,
    hint: navigator.language || null,
  });
  currentMessages = pack.messages;
  currentCode = pack.meta.code;
  return pack;
}

export function getActiveLocaleCode(): string {
  return currentCode;
}

export function t(key: string, vars?: Record<string, string | number>): string {
  let text = currentMessages[key] ?? key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      text = text.replace(new RegExp(`\\{${k}\\}`, "g"), String(v));
    }
  }
  return text;
}
