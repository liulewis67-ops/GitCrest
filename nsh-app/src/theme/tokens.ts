// GitCrest semantic color & surface tokens dynamically derived from the active theme
// (`nsh-app/src/theme/appearanceStore.ts`). Supports all 10 built-in themes + unlimited custom themes.

import { activeTheme, effectiveStyle, effectiveTypography, zoomFactor } from "./appearanceStore";
import { mix } from "./color";
import {
  RADIUS_SCALE,
  type ResolvedThemePalette,
  type ThemeBase,
  type ThemeStyle,
  type Typography,
} from "./themes";

export type ThemeMode = ThemeBase;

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
  themeId: string;
  hex: ThemeHex;
  fullHex: ResolvedThemePalette;
  style: ThemeStyle;
  typography: Typography;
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
  accentBorderSoft: string;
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
  fileRowBg: string;
  captionHover: string;
  mutedChipBg: string;
  radiusSm: string;
  radiusControl: string;
  radiusMd: string;
  radiusDialog: string;
  radiusLg: string;
  shadowOverlay: string;
  scrimBg: string;
  textBody: string;
  textCaption: string;
  rowDensityPy: string;
  inputClass: string;
  bareInputClass: string;
  softInputClass: string;
  resizeHandleClass: string;
  resizeThumbClass: string;
}

let cachedKey = "";
let cachedPalette: ThemePalette | null = null;

function scaledRadius(basePx: number, radius: ThemeStyle["radius"]): number {
  return Math.round(basePx * RADIUS_SCALE[radius]);
}

function buildThemePalette(): ThemePalette {
  const theme = activeTheme();
  const style = effectiveStyle();
  const typography = effectiveTypography();
  const zoom = zoomFactor();
  const p = theme.palette;
  const dark = theme.base === "dark";

  const key = [
    theme.id,
    theme.base,
    p.canvas,
    p.surface,
    p.surfaceRaised,
    p.surfaceSoft,
    p.line,
    p.lineStrong,
    p.text,
    p.textSecondary,
    p.textMuted,
    p.accent,
    p.accentStrong,
    p.onAccent,
    p.green,
    p.amber,
    p.danger,
    p.gitModified,
    p.gitAdded,
    p.gitDeleted,
    p.gitRenamed,
    p.gitUntracked,
    p.gitConflicted,
    style.radius,
    style.density,
    style.shadow,
    style.graphColors,
    typography.uiFontSize,
    typography.codeFontSize,
    zoom,
  ].join("|");

  if (cachedPalette && cachedKey === key) {
    return cachedPalette;
  }

  const rSm = scaledRadius(4, style.radius);
  const rMd = scaledRadius(6, style.radius);
  const rDialog = scaledRadius(8, style.radius);
  const rLg = scaledRadius(10, style.radius);
  const controlRadius = scaledRadius(5, style.radius);
  const uiBodyPx = Math.max(12, Math.min(18, Math.round(typography.uiFontSize * zoom)));
  const uiCaptionPx = Math.max(12, uiBodyPx - 1);
  const shadowOverlay =
    style.shadow === "none"
      ? ""
      : style.shadow === "subtle"
        ? "shadow-md"
        : style.shadow === "strong"
          ? "shadow-2xl"
          : "shadow-xl";
  const scrimBg = dark ? "bg-black/52" : "bg-[#0f172a]/28";
  const rowDensityPy =
    style.density === "compact"
      ? "py-0.5"
      : style.density === "comfortable"
        ? "py-1.5"
        : "py-1";
  const focusBorder = mix(p.accent, p.lineStrong, dark ? 0.25 : 0.2);
  const hoverRowHex = dark ? p.surfaceRaised : mix(p.surfaceSoft, p.accent, 0.06);
  const hoverRaisedHex = dark ? mix(p.surfaceRaised, p.text, 0.07) : mix(p.surfaceRaised, p.canvas, 0.45);
  // Subtle surface-luminance step for file rows vs. recessed directory rows:
  // slightly lighter than panel surface in dark themes, slightly deeper in light themes.
  const fileRowHex = mix(p.surface, p.text, dark ? 0.045 : 0.048);

  const hex: ThemeHex = {
    canvas: p.canvas,
    surface: p.surface,
    surfaceRaised: p.surfaceRaised,
    surfaceSoft: p.surfaceSoft,
    line: p.line,
    lineStrong: p.lineStrong,
    text: p.text,
    textSecondary: p.textSecondary,
    textMuted: p.textMuted,
    accent: p.accent,
    accentStrong: p.accentStrong,
    onAccent: p.onAccent,
    green: p.green,
    amber: p.amber,
    danger: p.danger,
    conflicted: p.gitConflicted,
    gitModified: p.gitModified,
    gitAdded: p.gitAdded,
    gitDeleted: p.gitDeleted,
    gitRenamed: p.gitRenamed,
    gitUntracked: p.gitUntracked,
    gitConflicted: p.gitConflicted,
  };

  const built: ThemePalette = {
    mode: theme.base,
    themeId: theme.id,
    hex,
    fullHex: p,
    style,
    typography,
    canvas: `bg-[${p.canvas}]`,
    surface: `bg-[${p.surface}]`,
    surfaceRaised: `bg-[${p.surfaceRaised}]`,
    surfaceSoft: `bg-[${p.surfaceSoft}]`,
    border: `border-[${p.line}]`,
    borderStrong: `border-[${p.lineStrong}]`,
    text: `text-[${p.text}]`,
    textSecondary: `text-[${p.textSecondary}]`,
    textMuted: `text-[${p.textMuted}]`,
    accentBg: `bg-[${p.accent}]`,
    accentHoverBg: `hover:bg-[${p.accentStrong}]`,
    accentText: `text-[${p.accent}]`,
    accentStrongText: `text-[${p.accentStrong}]`,
    accentSoftBg: dark ? `bg-[${p.accent}]/18` : `bg-[${p.accent}]/12`,
    accentBorder: `border-[${p.accent}]`,
    accentBorderSoft: dark ? `border-[${p.accent}]/45` : `border-[${p.accent}]/35`,
    onAccentText: `text-[${p.onAccent}]`,
    dangerBg: dark ? `bg-[${p.danger}]/15` : `bg-[${p.danger}]/11`,
    dangerText: `text-[${p.danger}]`,
    dangerBorder: dark ? `border-[${p.danger}]/55` : `border-[${p.danger}]/45`,
    successBg: dark ? `bg-[${p.green}]/15` : `bg-[${p.green}]/11`,
    successText: `text-[${p.green}]`,
    successBorder: dark ? `border-[${p.green}]/45` : `border-[${p.green}]/40`,
    warningBg: dark ? `bg-[${p.amber}]/15` : `bg-[${p.amber}]/12`,
    warningText: `text-[${p.amber}]`,
    warningBorder: dark ? `border-[${p.amber}]/45` : `border-[${p.amber}]/40`,
    conflictedBg: dark ? `bg-[${p.gitConflicted}]/16` : `bg-[${p.gitConflicted}]/13`,
    conflictedText: `text-[${p.gitConflicted}]`,
    conflictedBorder: dark ? `border-[${p.gitConflicted}]/45` : `border-[${p.gitConflicted}]/40`,
    hoverSurface: `hover:bg-[${hoverRaisedHex}]`,
    hoverSoft: `hover:bg-[${p.surfaceSoft}]`,
    hoverRow: dark ? `hover:bg-[${hoverRowHex}]/85` : `hover:bg-[${hoverRowHex}]`,
    hoverAccentSoft: dark ? `hover:bg-[${p.accent}]/14` : `hover:bg-[${p.accent}]/11`,
    fileRowBg: `bg-[${fileRowHex}]`,
    captionHover: dark ? "hover:bg-[#ffffff]/10" : "hover:bg-[#000000]/8",
    mutedChipBg: dark ? `bg-[${p.surfaceRaised}]` : `bg-[${p.canvas}]`,
    radiusSm: `rounded-[${rSm}px]`,
    radiusControl: `rounded-[${controlRadius}px]`,
    radiusMd: `rounded-[${rMd}px]`,
    radiusDialog: `rounded-[${rDialog}px]`,
    radiusLg: `rounded-[${rLg}px]`,
    shadowOverlay,
    scrimBg,
    textBody: `text-[${uiBodyPx}px]`,
    textCaption: `text-[${uiCaptionPx}px]`,
    rowDensityPy,
    inputClass: `rounded-[${controlRadius}px] border border-[${p.lineStrong}] bg-[${dark ? p.canvas : p.surfaceRaised}] text-[${uiBodyPx}px] text-[${p.text}] placeholder:text-[${p.textMuted}] focus:border-[${focusBorder}] focus:bg-[${p.surfaceRaised}]`,
    bareInputClass: `bg-transparent border-0 text-[${uiBodyPx}px] text-[${p.text}] placeholder:text-[${p.textMuted}]`,
    softInputClass: `rounded-[${controlRadius}px] border border-transparent bg-[${p.surfaceSoft}] text-[${uiBodyPx}px] text-[${p.text}] placeholder:text-[${p.textMuted}] focus:border-[${focusBorder}] focus:bg-[${p.surfaceRaised}]`,
    resizeHandleClass: `bg-[${p.line}] group-hover:bg-[${p.accent}] group-active:bg-[${p.accentStrong}]`,
    resizeThumbClass: `h-6 w-[3px] rounded-full bg-[${p.accent}] opacity-0 group-hover:opacity-80 group-active:opacity-100`,
  };

  cachedKey = key;
  cachedPalette = built;
  return built;
}

export function palette(): ThemePalette {
  return buildThemePalette();
}

export function gitStatusTextColor(code: string): string {
  const h = palette().hex;
  switch (code) {
    case "A":
      return `text-[${h.gitAdded}]`;
    case "D":
      return `text-[${h.gitDeleted}]`;
    case "R":
    case "C":
      return `text-[${h.gitRenamed}]`;
    case "U":
      return `text-[${h.gitConflicted}]`;
    case "?":
      return `text-[${h.gitUntracked}]`;
    default:
      return `text-[${h.gitModified}]`;
  }
}

/** Soft 18x18 Git status letter chip matching v0.1.13 `.changeTree .statusFileCode`. */
export function gitStatusChipClasses(code: string): string {
  const h = palette().hex;
  switch (code) {
    case "A":
      return `bg-[${h.gitAdded}]/12 text-[${h.gitAdded}]`;
    case "D":
      return `bg-[${h.gitDeleted}]/12 text-[${h.gitDeleted}]`;
    case "R":
    case "C":
      return `bg-[${h.gitRenamed}]/12 text-[${h.gitRenamed}]`;
    case "U":
      return `bg-[${h.gitConflicted}]/15 text-[${h.gitConflicted}]`;
    case "?":
      return `bg-[${h.gitUntracked}]/12 text-[${h.gitUntracked}]`;
    default:
      return `bg-[${h.gitModified}]/12 text-[${h.gitModified}]`;
  }
}
