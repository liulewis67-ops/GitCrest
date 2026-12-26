// Authored 16px SVG icon set faithfully ported from v0.1.13 (`src/shared/ui/Icon.tsx`,
// `AppTitlebar.tsx`, `WorkspacePage.tsx`, `CommitPanel.tsx`, `BranchesSidebar.tsx`, `SettingsMenu.tsx`).
// Rendered as crisp HiDPI rasterized SVG via NSH `<Image>` with reactive `tintColor`.

import { Image } from "nsh";
import { palette } from "../theme/tokens";

const ICON_PATHS = {
  search: `<circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/>`,
  external: `<path d="M9 2.5h4.5V7M13.5 2.5 7 9M6 3H3a.5.5 0 0 0-.5.5v9a.5.5 0 0 0 .5.5h9a.5.5 0 0 0 .5-.5V10"/>`,
  download: `<path d="M8 2v9m-3-3 3 3 3-3M3 12v2h10v-2"/>`,
  plus: `<path d="M8 3v10M3 8h10"/>`,
  arrowRight: `<path d="M2.5 8h11M9 3.5 13.5 8 9 12.5"/>`,
  arrowUp: `<path d="M8 13.5v-11M3.5 7 8 2.5 12.5 7"/>`,
  arrowDown: `<path d="M8 2.5v11M3.5 9 8 13.5 12.5 9"/>`,
  more: `<circle cx="3" cy="8" r=".9" fill="#ffffff" stroke="none"/><circle cx="8" cy="8" r=".9" fill="#ffffff" stroke="none"/><circle cx="13" cy="8" r=".9" fill="#ffffff" stroke="none"/>`,
  chevronDown: `<path d="m4 6 4 4 4-4"/>`,
  chevronRight: `<path d="m6 4 4 4-4 4"/>`,
  chevronLeft: `<path d="m10 4-4 4 4 4"/>`,
  close: `<path d="m4.5 4.5 7 7M11.5 4.5l-7 7"/>`,
  branch: `<circle cx="4" cy="3" r="1.5"/><circle cx="4" cy="13" r="1.5"/><circle cx="12" cy="3" r="1.5"/><path d="M4 4.5v7M12 4.5v1A3.5 3.5 0 0 1 8.5 9H4"/>`,
  cloud: `<path d="M4.5 12.5h7a3 3 0 0 0 .4-5.97A4 4 0 0 0 4.2 7.6 2.5 2.5 0 0 0 4.5 12.5Z"/>`,
  lock: `<rect x="3" y="7" width="10" height="7" rx="1"/><path d="M5 7V5a3 3 0 0 1 6 0v2M8 10v1"/>`,
  star: `<path d="m8 1.8 1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.6l-3.8 2 .7-4.3-3.1-3 4.3-.6Z"/>`,
  starFilled: `<path fill="#ffffff" d="m8 1.8 1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.6l-3.8 2 .7-4.3-3.1-3 4.3-.6Z"/>`,
  copy: `<rect x="5.5" y="5.5" width="8" height="8" rx="1"/><path d="M10.5 5.5v-3h-8v8h3"/>`,
  edit: `<path d="M11.3 2.5a1.5 1.5 0 0 1 2.12 2.12L6 12.04l-3.2.76.76-3.2Z"/><path d="M9.8 4 12 6.2"/>`,
  trash: `<path d="M3 4.5h10M6 4.5V3a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.5M4.5 4.5l.6 8.1a1 1 0 0 0 1 .9h3.8a1 1 0 0 0 1-.9l.6-8.1M6.75 7.25v3.5M9.25 7.25v3.5"/>`,
  check: `<path d="m3 8 3 3 7-7"/>`,
  circleCheck: `<circle cx="8" cy="8" r="5.5"/><path d="m5.5 8 1.5 1.5L10.5 6"/>`,
  undo: `<path d="M5 3 2 6l3 3M2 6h7a4 4 0 0 1 0 8"/>`,
  refresh: `<path d="M13.5 6A5.5 5.5 0 1 0 13 11M13.5 2.5V6H10"/>`,
  commit: `<circle cx="8" cy="8" r="2.5"/><path d="M1.5 8h4M10.5 8h4"/>`,
  circle: `<circle cx="8" cy="8" r="3.5" fill="#ffffff" stroke="none"/>`,
  minus: `<path d="M4 8h8"/>`,
  error: `<circle cx="8" cy="8" r="5.5"/><path d="m6 6 4 4M10 6l-4 4"/>`,
  warning: `<path d="M7.13 2.5a1 1 0 0 1 1.74 0l5.5 9.5a1 1 0 0 1-.87 1.5H2.5a1 1 0 0 1-.87-1.5Z"/><path d="M8 6.5v2.5M8 11.2v.05"/>`,
  folderPlus: `<path d="M2 4.5a1 1 0 0 1 1-1h3.5l1.5 1.5H13a1 1 0 0 1 1 1v5.5a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1Z"/><path d="M8 7v3.5M6.25 8.75h3.5"/>`,
  folder: `<path d="M2 4.5a1 1 0 0 1 1-1h3.5l1.5 1.5H13a1 1 0 0 1 1 1v5.5a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1Z"/>`,
  cornerDownRight: `<path d="M3.5 4v3.5a2 2 0 0 0 2 2h7M9.5 6.5 12.5 9.5 9.5 12.5"/>`,
  merge: `<circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="6" r="1.5"/><path d="M4.5 5v6M11.5 7.5A3.5 3.5 0 0 1 8 11H4.5"/>`,
  maximize: `<path d="M9.5 2.5h4v4M13.5 2.5 9 7M6.5 13.5h-4v-4M2.5 13.5 7 9"/>`,
  minimize: `<path d="M13.5 6.5h-4v-4M9.5 6.5 14 2M2.5 9.5h4v4M6.5 9.5 2 14"/>`,
  repo: `<path d="M12.5 11V3.25a.75.75 0 0 0-.75-.75H5a1.5 1.5 0 0 0-1.5 1.5v8"/><path d="M3.5 12a1.5 1.5 0 0 1 1.5-1.5h7.5V13.5H5A1.5 1.5 0 0 1 3.5 12Z"/>`,
  tasks: `<path d="M3 4.5h10M3 8h10M3 11.5h6"/>`,
  settings: `<path d="M6.86 1.75h2.28l.33 1.62c.4.15.77.36 1.1.62l1.57-.53 1.14 1.98-1.24 1.1a4.4 4.4 0 0 1 0 1.27l1.24 1.1-1.14 1.98-1.57-.53c-.33.26-.7.47-1.1.62l-.33 1.62H6.86l-.33-1.62a4.3 4.3 0 0 1-1.1-.62l-1.57.53-1.14-1.98 1.24-1.1a4.4 4.4 0 0 1 0-1.27l-1.24-1.1 1.14-1.98 1.57.53c.33-.26.7-.47 1.1-.62Z"/><circle cx="8" cy="8" r="1.9"/>`,
  changes: `<path d="M9.5 2.5H4.75a1.25 1.25 0 0 0-1.25 1.25v8.5a1.25 1.25 0 0 0 1.25 1.25h6.5a1.25 1.25 0 0 0 1.25-1.25V5.5Z"/><path d="M9.5 2.5v3h3"/><path d="M8 7.25v3.5M6.25 9h3.5"/>`,
  history: `<circle cx="8" cy="8" r="5.5"/><path d="M8 5v3.25l2.25 1.25"/>`,
  sidebar: `<rect x="1.5" y="2.5" width="13" height="11" rx="2"/><path d="M5.75 2.5v11"/>`,
  sidebarActive: `<rect x="1.5" y="2.5" width="13" height="11" rx="2"/><path d="M5.75 2.5v11"/><rect x="2" y="3" width="3.75" height="10" rx="1.2" fill="#ffffff" fill-opacity="0.28" stroke="none"/>`,
  inspector: `<rect x="1.5" y="2.5" width="13" height="11" rx="2"/><path d="M10.25 2.5v11"/>`,
  inspectorActive: `<rect x="1.5" y="2.5" width="13" height="11" rx="2"/><path d="M10.25 2.5v11"/><rect x="10.25" y="3" width="3.75" height="10" rx="1.2" fill="#ffffff" fill-opacity="0.28" stroke="none"/>`,
  shelve: `<path d="M2.5 9.5v3h11v-3"/><path d="M8 2.5v7"/><path d="m5 6.5 3 3 3-3"/>`,
  expand: `<path d="m5 6 3-3 3 3"/><path d="m5 10 3 3 3-3"/>`,
  collapse: `<path d="m5 3 3 3 3-3"/><path d="m5 13 3-3 3 3"/>`,
  sun: `<circle cx="8" cy="8" r="2.75"/><path d="M8 1.75v1.5M8 12.75v1.5M14.25 8h-1.5M3.25 8h-1.5M12.42 3.58l-1.06 1.06M4.64 11.36l-1.06 1.06M12.42 12.42l-1.06-1.06M4.64 4.64 3.58 3.58"/>`,
  moon: `<path d="M13.25 9.6A5.5 5.5 0 1 1 6.4 2.75a4.5 4.5 0 0 0 6.85 6.85Z"/>`,
  sliders: `<path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11"/><circle cx="5.5" cy="4.5" r="1.4" fill="#ffffff"/><circle cx="10.5" cy="8" r="1.4" fill="#ffffff"/><circle cx="6.5" cy="11.5" r="1.4" fill="#ffffff"/>`,
  sparkles: `<path d="M8 2.2 9.2 6.2 13.2 7.4 9.2 8.6 8 12.6 6.8 8.6 2.8 7.4 6.8 6.2Z"/><path d="M12.5 2.5v2M11.5 3.5h2"/>`,
  tag: `<path d="M8.6 2.5H3.5a1 1 0 0 0-1 1v5.1a1 1 0 0 0 .3.7l5.3 5.3a1 1 0 0 0 1.4 0l4.1-4.1a1 1 0 0 0 0-1.4L9.3 2.8a1 1 0 0 0-.7-.3Z"/><circle cx="5.5" cy="5.5" r="1" fill="#ffffff" stroke="none"/>`,
  help: `<circle cx="8" cy="8" r="5.5"/><path d="M6.4 6.3a1.7 1.7 0 1 1 2.4 1.55c-.55.28-.8.65-.8 1.25M8 11.4v.05"/>`,
  info: `<circle cx="8" cy="8" r="5.5"/><path d="M8 7.2v3.6M8 5.2v.05"/>`,
  upload: `<path d="M8 11V2m-3 3 3-3 3 3M3 12v2h10v-2"/>`,
  terminal: `<rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="m4.75 6.5 2 1.75-2 1.75M8.5 10h2.75"/>`,
  winMin: `<path d="M3 8.5h10" stroke-width="1.35"/>`,
  winMax: `<rect x="3.5" y="3.5" width="9" height="9" rx="0.5" stroke-width="1.35"/>`,
  winClose: `<path d="M3.5 3.5l9 9M12.5 3.5l-9 9" stroke-width="1.35"/>`,
} as const;

export type IconName = keyof typeof ICON_PATHS;

const SVG_URI_CACHE = new Map<IconName, string>();

function getIconDataUri(name: IconName): string {
  const hit = SVG_URI_CACHE.get(name);
  if (hit) return hit;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" ` +
    `fill="none" stroke="#ffffff" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round">` +
    `${ICON_PATHS[name]}</svg>`;
  const uri = `data:image/svg+xml,${encodeURIComponent(svg)}`;
  SVG_URI_CACHE.set(name, uri);
  return uri;
}

export type IconTone =
  | "text"
  | "secondary"
  | "muted"
  | "accent"
  | "accentStrong"
  | "onAccent"
  | "success"
  | "warning"
  | "danger"
  | "conflicted";

export interface IconProps {
  name: IconName | (() => IconName);
  size?: number;
  tone?: IconTone | (() => IconTone);
  color?: string | (() => string);
}

function resolveToneHex(tone: IconTone): string {
  const h = palette().hex;
  switch (tone) {
    case "text":
      return h.text;
    case "secondary":
      return h.textSecondary;
    case "muted":
      return h.textMuted;
    case "accent":
      return h.accent;
    case "accentStrong":
      return h.accentStrong;
    case "onAccent":
      return h.onAccent;
    case "success":
      return h.green;
    case "warning":
      return h.amber;
    case "danger":
      return h.danger;
    case "conflicted":
      return h.conflicted;
  }
}

export function Icon(props: IconProps) {
  const sz = props.size ?? 15;
  const readName = () => (typeof props.name === "function" ? props.name() : props.name);
  const readColor = () => {
    if (props.color) {
      return typeof props.color === "function" ? props.color() : props.color;
    }
    const t = typeof props.tone === "function" ? props.tone() : (props.tone ?? "secondary");
    return resolveToneHex(t);
  };

  return (
    <Image
      src={getIconDataUri(readName())}
      resizeMode="contain"
      style={{
        width: sz,
        height: sz,
        tintColor: readColor(),
      }}
    />
  );
}
