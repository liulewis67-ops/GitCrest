// Reactive NSH Signal i18n directly reusing GitCrest's canonical bilingual dictionaries
// from `src/shared/i18n/{en,zh}.ts` (single source of truth, zero React dependency).

import { signal } from "nsh";
import { GitCrest } from "../../api/native";
import { en, type MessageKey } from "../../../../src/shared/i18n/en";
import { zh } from "../../../../src/shared/i18n/zh";

export type { MessageKey };
export type Locale = "en" | "zh";
export type TranslateParams = Record<string, string | number | null | undefined>;

export const LOCALES: readonly Locale[] = ["en", "zh"];

const catalogs: Record<Locale, Record<MessageKey, string>> = { en, zh };

export const localeSignal = signal<Locale>("zh");

export function getLocale(): Locale {
  return localeSignal();
}

export function setLocale(next: Locale) {
  if (next === localeSignal()) return;
  localeSignal.set(next);
  try {
    GitCrest.syncLocale(next);
  } catch {
    // Ignore before desktop host command channel is initialized
  }
}

export function toggleLocale() {
  setLocale(localeSignal() === "zh" ? "en" : "zh");
}

export function translate(locale: Locale, key: MessageKey, params?: TranslateParams): string {
  const template = catalogs[locale][key] ?? en[key];
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in params ? String(params[name] ?? "") : match,
  );
}

/** Reactive translation helper: calling `t(...)` inside an NSH computed/JSX closure tracks `localeSignal`. */
export function t(key: MessageKey, params?: TranslateParams): string {
  return translate(localeSignal(), key, params);
}

/** Bilingual fallback helper for concise labels not present in core catalog. */
export function uiText(zhText: string, enText: string): string {
  return localeSignal() === "zh" ? zhText : enText;
}

/** Normalize Rust / native bridge errors into user-readable text. */
export function formatCoreError(error: unknown): string {
  const raw =
    typeof error === "string"
      ? error
      : error && typeof error === "object" && "message" in error
        ? String((error as { message: unknown }).message)
        : String(error ?? uiText("发生未知错误", "An unexpected error occurred."));
  return raw.replace(/^Core error \(\d+\):\s*/i, "").trim();
}
