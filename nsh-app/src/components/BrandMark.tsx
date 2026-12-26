// GitCrest geometric BrandMark faithfully ported from v0.1.13 (`src/shared/ui/BrandMark.tsx`).
// Follows active theme tokens (accent, green, text) with crisp HiDPI SVG rasterization.

import { Image } from "nsh";
import { mix, type Hex } from "../theme/color";
import { palette } from "../theme/tokens";

function buildBrandSvg(accent: Hex, green: Hex, text: Hex): string {
  const mid = mix(accent, green, 0.5);
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="6 6 52 52">` +
    `<defs>` +
    `<clipPath id="gc-cut"><circle cx="32" cy="32" r="26"/></clipPath>` +
    `<linearGradient id="gc-arm-125" x1="7" y1="0" x2="26" y2="0" gradientUnits="userSpaceOnUse">` +
    `<stop offset="0" stop-color="${mid}"/><stop offset="1" stop-color="${accent}"/>` +
    `</linearGradient>` +
    `<linearGradient id="gc-arm-38" x1="7" y1="0" x2="26" y2="0" gradientUnits="userSpaceOnUse">` +
    `<stop offset="0" stop-color="${mid}"/><stop offset="1" stop-color="${green}"/>` +
    `</linearGradient>` +
    `</defs>` +
    `<g clip-path="url(#gc-cut)">` +
    `<g transform="translate(32 32) rotate(125)" fill="url(#gc-arm-125)">` +
    `<rect x="8.5" y="-3.2" width="11.27" height="6.4" rx="1.9"/>` +
    `<rect x="21.97" y="-3.2" width="8.03" height="6.4" rx="1.9"/>` +
    `</g>` +
    `<g transform="translate(32 32) rotate(38)" fill="url(#gc-arm-38)">` +
    `<rect x="8.5" y="-3.2" width="4.37" height="6.4" rx="1.9"/>` +
    `<rect x="15.07" y="-3.2" width="14.93" height="6.4" rx="1.9"/>` +
    `</g>` +
    `<path d="M32 24.8V13" stroke="${text}" stroke-width="4.2" stroke-linecap="round"/>` +
    `</g>` +
    `<circle cx="32" cy="32" r="5.2" fill="none" stroke="${text}" stroke-width="4"/>` +
    `</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

const BRAND_CACHE: Record<string, string> = {};

function getBrandUri(mode: string, accent: Hex, green: Hex, text: Hex): string {
  const key = `${mode}:${accent}:${green}:${text}`;
  if (!BRAND_CACHE[key]) {
    BRAND_CACHE[key] = buildBrandSvg(accent, green, text);
  }
  return BRAND_CACHE[key];
}

function currentBrandUri(): string {
  const p = palette();
  return getBrandUri(p.mode, p.fullHex.accent, p.fullHex.green, p.fullHex.text);
}

export function BrandMark(props: { size?: number }) {
  const sz = props.size ?? 20;
  return (
    <Image
      src={currentBrandUri()}
      resizeMode="contain"
      style={{ width: sz, height: sz }}
    />
  );
}
