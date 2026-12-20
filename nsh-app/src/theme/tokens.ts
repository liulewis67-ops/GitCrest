// GitCrest semantic color & surface tokens aligned with `src/styles/tokens.css`.
// Reactive getters read `themeMode()` so dark/light switching updates every bound view instantly.

import { themeMode, type ThemeMode } from "../stores/settingsStore";

export interface ThemePalette {
  mode: ThemeMode;
  canvas: string;
  surface: string;
  surfaceRaised: string;
  surfaceSoft: string;
  border: string;
  borderStrong: string;
  text: string;
  textSecondary: string;
  textMuted: string;
  accentBg: string;
  accentText: string;
  accentSoftBg: string;
  dangerBg: string;
  dangerText: string;
  successText: string;
  warningText: string;
}

const DARK_PALETTE: ThemePalette = {
  mode: "dark",
  canvas: "bg-[#171b21]",
  surface: "bg-[#1d232b]",
  surfaceRaised: "bg-[#232a33]",
  surfaceSoft: "bg-[#20262e]",
  border: "border-[#333b46]",
  borderStrong: "border-[#424c59]",
  text: "text-[#e6eaf0]",
  textSecondary: "text-[#a4afbd]",
  textMuted: "text-[#8693a2]",
  accentBg: "bg-[#6db6d8]",
  accentText: "text-[#6db6d8]",
  accentSoftBg: "bg-[#6db6d8]/15",
  dangerBg: "bg-[#d98787]/15",
  dangerText: "text-[#d98787]",
  successText: "text-[#8fcba0]",
  warningText: "text-[#d4b477]",
};

const LIGHT_PALETTE: ThemePalette = {
  mode: "light",
  canvas: "bg-[#f1f3f5]",
  surface: "bg-[#fafbfc]",
  surfaceRaised: "bg-[#ffffff]",
  surfaceSoft: "bg-[#f4f6f8]",
  border: "border-[#dfe4e9]",
  borderStrong: "border-[#cbd3dc]",
  text: "text-[#1d2732]",
  textSecondary: "text-[#505c6a]",
  textMuted: "text-[#646f7d]",
  accentBg: "bg-[#147ba5]",
  accentText: "text-[#147ba5]",
  accentSoftBg: "bg-[#147ba5]/10",
  dangerBg: "bg-[#ab4d4d]/10",
  dangerText: "text-[#ab4d4d]",
  successText: "text-[#287b46]",
  warningText: "text-[#8a641f]",
};

export function palette(): ThemePalette {
  return themeMode() === "light" ? LIGHT_PALETTE : DARK_PALETTE;
}

export function gitStatusTextColor(code: string): string {
  const light = themeMode() === "light";
  switch (code) {
    case "A":
      return light ? "text-[#287b46]" : "text-[#8fcba0]";
    case "D":
      return light ? "text-[#ab4d4d]" : "text-[#d98787]";
    case "R":
      return light ? "text-[#8a641f]" : "text-[#d4b477]";
    case "U":
      return light ? "text-[#a8561a]" : "text-[#e3a06f]";
    case "?":
      return light ? "text-[#505c6a]" : "text-[#a4afbd]";
    default:
      return light ? "text-[#086d98]" : "text-[#81c8e8]";
  }
}
