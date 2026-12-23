// GitCrest semantic color & surface tokens aligned 1:1 with v0.1.13 `src/styles/tokens.css` & `DESIGN.md`.
// Reactive getters read `themeMode()` so dark/light switching updates every bound view instantly.

import { themeMode, type ThemeMode } from "../stores/settingsStore";

export interface ThemeHex {
  canvas: string;
  surface: string;
  surfaceRaised: string;
  surfaceSoft: string;
  line: string;
  lineStrong: string;
  text: string;
  textSecondary: string;
  textMuted: string;
  accent: string;
  accentStrong: string;
  onAccent: string;
  green: string;
  amber: string;
  danger: string;
  conflicted: string;
  gitModified: string;
  gitAdded: string;
  gitDeleted: string;
  gitRenamed: string;
  gitUntracked: string;
  gitConflicted: string;
}

export interface ThemePalette {
  mode: ThemeMode;
  hex: ThemeHex;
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
  accentHoverBg: string;
  accentText: string;
  accentStrongText: string;
  accentSoftBg: string;
  accentBorder: string;
  onAccentText: string;
  dangerBg: string;
  dangerText: string;
  dangerBorder: string;
  successBg: string;
  successText: string;
  successBorder: string;
  warningBg: string;
  warningText: string;
  warningBorder: string;
  conflictedBg: string;
  conflictedText: string;
  conflictedBorder: string;
  hoverSurface: string;
  hoverSoft: string;
  hoverRow: string;
  hoverAccentSoft: string;
  captionHover: string;
  mutedChipBg: string;
  inputClass: string;
}

const DARK_HEX: ThemeHex = {
  canvas: "#171b21",
  surface: "#1d232b",
  surfaceRaised: "#232a33",
  surfaceSoft: "#20262e",
  line: "#333b46",
  lineStrong: "#424c59",
  text: "#e6eaf0",
  textSecondary: "#a4afbd",
  textMuted: "#8693a2",
  accent: "#6db6d8",
  accentStrong: "#81c8e8",
  onAccent: "#10232c",
  green: "#8fcba0",
  amber: "#d4b477",
  danger: "#d98787",
  conflicted: "#e3a06f",
  gitModified: "#81c8e8",
  gitAdded: "#8fcba0",
  gitDeleted: "#d98787",
  gitRenamed: "#d4b477",
  gitUntracked: "#a4afbd",
  gitConflicted: "#e3a06f",
};

const LIGHT_HEX: ThemeHex = {
  canvas: "#f1f3f5",
  surface: "#fafbfc",
  surfaceRaised: "#ffffff",
  surfaceSoft: "#f4f6f8",
  line: "#dfe4e9",
  lineStrong: "#cbd3dc",
  text: "#1d2732",
  textSecondary: "#505c6a",
  textMuted: "#646f7d",
  accent: "#147ba5",
  accentStrong: "#086d98",
  onAccent: "#ffffff",
  green: "#287b46",
  amber: "#8a641f",
  danger: "#ab4d4d",
  conflicted: "#a8561a",
  gitModified: "#086d98",
  gitAdded: "#287b46",
  gitDeleted: "#ab4d4d",
  gitRenamed: "#8a641f",
  gitUntracked: "#505c6a",
  gitConflicted: "#a8561a",
};

const DARK_PALETTE: ThemePalette = {
  mode: "dark",
  hex: DARK_HEX,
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
  accentHoverBg: "hover:bg-[#81c8e8]",
  accentText: "text-[#6db6d8]",
  accentStrongText: "text-[#81c8e8]",
  accentSoftBg: "bg-[#6db6d8]/13",
  accentBorder: "border-[#6db6d8]",
  onAccentText: "text-[#10232c]",
  dangerBg: "bg-[#d98787]/12",
  dangerText: "text-[#d98787]",
  dangerBorder: "border-[#d98787]/55",
  successBg: "bg-[#5fac75]/12",
  successText: "text-[#8fcba0]",
  successBorder: "border-[#8fcba0]/45",
  warningBg: "bg-[#d4b477]/12",
  warningText: "text-[#d4b477]",
  warningBorder: "border-[#d4b477]/45",
  conflictedBg: "bg-[#e3a06f]/14",
  conflictedText: "text-[#e3a06f]",
  conflictedBorder: "border-[#e3a06f]/45",
  hoverSurface: "hover:bg-[#232a33]",
  hoverSoft: "hover:bg-[#20262e]",
  hoverRow: "hover:bg-[#232a33]/75",
  hoverAccentSoft: "hover:bg-[#6db6d8]/10",
  captionHover: "hover:bg-[#ffffff]/10",
  mutedChipBg: "bg-[#8693a2]/14",
  inputClass:
    "rounded-[5px] border border-[#424c59] bg-[#171b21] text-[13px] text-[#e6eaf0] placeholder:text-[#8693a2] focus:border-[#687485] focus:bg-[#232a33]",
};

const LIGHT_PALETTE: ThemePalette = {
  mode: "light",
  hex: LIGHT_HEX,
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
  accentHoverBg: "hover:bg-[#086d98]",
  accentText: "text-[#147ba5]",
  accentStrongText: "text-[#086d98]",
  accentSoftBg: "bg-[#147ba5]/10",
  accentBorder: "border-[#147ba5]",
  onAccentText: "text-[#ffffff]",
  dangerBg: "bg-[#ab4d4d]/10",
  dangerText: "text-[#ab4d4d]",
  dangerBorder: "border-[#ab4d4d]/50",
  successBg: "bg-[#399452]/10",
  successText: "text-[#287b46]",
  successBorder: "border-[#287b46]/40",
  warningBg: "bg-[#8a641f]/10",
  warningText: "text-[#8a641f]",
  warningBorder: "border-[#8a641f]/40",
  conflictedBg: "bg-[#a8561a]/12",
  conflictedText: "text-[#a8561a]",
  conflictedBorder: "border-[#a8561a]/40",
  hoverSurface: "hover:bg-[#ffffff]",
  hoverSoft: "hover:bg-[#f4f6f8]",
  hoverRow: "hover:bg-[#eef2f6]",
  hoverAccentSoft: "hover:bg-[#147ba5]/8",
  captionHover: "hover:bg-[#000000]/8",
  mutedChipBg: "bg-[#646f7d]/12",
  inputClass:
    "rounded-[5px] border border-[#cbd3dc] bg-[#ffffff] text-[13px] text-[#1d2732] placeholder:text-[#646f7d] focus:border-[#8c9baa] focus:bg-[#ffffff]",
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
    case "C":
      return light ? "text-[#8a641f]" : "text-[#d4b477]";
    case "U":
      return light ? "text-[#a8561a]" : "text-[#e3a06f]";
    case "?":
      return light ? "text-[#505c6a]" : "text-[#a4afbd]";
    default:
      return light ? "text-[#086d98]" : "text-[#81c8e8]";
  }
}

/** Soft 18x18 Git status letter chip matching v0.1.13 `.changeTree .statusFileCode`. */
export function gitStatusChipClasses(code: string): string {
  const light = themeMode() === "light";
  switch (code) {
    case "A":
      return light ? "bg-[#287b46]/14 text-[#287b46]" : "bg-[#8fcba0]/14 text-[#8fcba0]";
    case "D":
      return light ? "bg-[#ab4d4d]/14 text-[#ab4d4d]" : "bg-[#d98787]/14 text-[#d98787]";
    case "R":
    case "C":
      return light ? "bg-[#8a641f]/14 text-[#8a641f]" : "bg-[#d4b477]/14 text-[#d4b477]";
    case "U":
      return light ? "bg-[#a8561a]/16 text-[#a8561a]" : "bg-[#e3a06f]/16 text-[#e3a06f]";
    case "?":
      return light ? "bg-[#505c6a]/14 text-[#505c6a]" : "bg-[#a4afbd]/14 text-[#a4afbd]";
    default:
      return light ? "bg-[#086d98]/14 text-[#086d98]" : "bg-[#81c8e8]/14 text-[#81c8e8]";
  }
}
