import type { SVGProps } from "react";
const paths = {
  search: <><circle cx="7" cy="7" r="4.5" /><path d="m10.5 10.5 3 3" /></>,
  external: <><path d="M9 2.5h4.5V7M13.5 2.5 7 9M6 3H3a.5.5 0 0 0-.5.5v9a.5.5 0 0 0 .5.5h9a.5.5 0 0 0 .5-.5V10" /></>,
  download: <path d="M8 2v9m-3-3 3 3 3-3M3 12v2h10v-2" />,
  plus: <path d="M8 3v10M3 8h10" />,
  arrowRight: <path d="M2.5 8h11M9 3.5 13.5 8 9 12.5" />,
  arrowUp: <path d="M8 13.5v-11M3.5 7 8 2.5 12.5 7" />,
  arrowDown: <path d="M8 2.5v11M3.5 9 8 13.5 12.5 9" />,
  more: <><circle cx="3" cy="8" r=".8" /><circle cx="8" cy="8" r=".8" /><circle cx="13" cy="8" r=".8" /></>,
  chevronDown: <path d="m4 6 4 4 4-4" />,
  chevronRight: <path d="m6 4 4 4-4 4" />,
  chevronLeft: <path d="m10 4-4 4 4 4" />,
  close: <path d="m4 4 8 8M12 4l-8 8" />,
  branch: <><circle cx="4" cy="3" r="1.5" /><circle cx="4" cy="13" r="1.5" /><circle cx="12" cy="3" r="1.5" /><path d="M4 4.5v7M12 4.5v1A3.5 3.5 0 0 1 8.5 9H4" /></>,
  lock: <><rect x="3" y="7" width="10" height="7" rx="1" /><path d="M5 7V5a3 3 0 0 1 6 0v2M8 10v1" /></>,
  star: <path d="m8 1.8 1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.6l-3.8 2 .7-4.3-3.1-3 4.3-.6Z" />,
  copy: <><rect x="5.5" y="5.5" width="8" height="8" rx="1" /><path d="M10.5 5.5v-3h-8v8h3" /></>,
  check: <path d="m3 8 3 3 7-7" />,
  circleCheck: <><circle cx="8" cy="8" r="5.5" /><path d="m5.5 8 1.5 1.5L10.5 6" /></>,
  undo: <path d="M5 3 2 6l3 3M2 6h7a4 4 0 0 1 0 8" />,
  refresh: <path d="M13.5 6A5.5 5.5 0 1 0 13 11M13.5 2.5V6H10" />,
  commit: <><circle cx="8" cy="8" r="2.5" /><path d="M1.5 8h4M10.5 8h4" /></>,
  circle: <circle cx="8" cy="8" r="3.5" />,
  minus: <path d="M4 8h8" />,
  error: <><circle cx="8" cy="8" r="5.5" /><path d="m6 6 4 4M10 6l-4 4" /></>,
  warning: <><path d="M7.13 2.5a1 1 0 0 1 1.74 0l5.5 9.5a1 1 0 0 1-.87 1.5H2.5a1 1 0 0 1-.87-1.5Z" /><path d="M8 6.5v2.5M8 11.2v.05" /></>,
  folderPlus: <><path d="M2 4.5a1 1 0 0 1 1-1h3.5l1.5 1.5H13a1 1 0 0 1 1 1v5.5a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1Z" /><path d="M8 7v3.5M6.25 8.75h3.5" /></>,
  cornerDownRight: <path d="M3.5 4v3.5a2 2 0 0 0 2 2h7M9.5 6.5 12.5 9.5 9.5 12.5" />,
  merge: <><circle cx="4.5" cy="3.5" r="1.5" /><circle cx="4.5" cy="12.5" r="1.5" /><circle cx="11.5" cy="6" r="1.5" /><path d="M4.5 5v6M11.5 7.5A3.5 3.5 0 0 1 8 11H4.5" /></>,
  maximize: <path d="M9.5 2.5h4v4M13.5 2.5 9 7M6.5 13.5h-4v-4M2.5 13.5 7 9" />,
  minimize: <path d="M13.5 6.5h-4v-4M9.5 6.5 14 2M2.5 9.5h4v4M6.5 9.5 2 14" />,
} as const;
export type IconName = keyof typeof paths;
/** Authored 16px icons share one stroke weight and inherit semantic foreground color. */
export function Icon({ name, className = "", ...props }: SVGProps<SVGSVGElement> & { name: IconName }) {
  return <svg {...props} className={`gcIcon ${className}`.trim()} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{paths[name]}</svg>;
}
