import { navigateMenu } from "../hooks/use-menu-placement";
import { Icon } from "./Icon";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

export type ContextMenuItem = {
  id: string;
  label: string;
  onSelect: () => void;
  disabled?: boolean;
  /** Why the item is disabled, or what it will do. */
  title?: string;
  danger?: boolean;
  icon?: ReactNode;
  /** Draws a divider above the item to separate groups of actions. */
  separatorBefore?: boolean;
  /** Optional muted heading rendered above a group of related actions. */
  groupLabel?: string;
  /** Consecutive items sharing a collapsibleGroup fold under one toggle row by default. */
  collapsibleGroup?: { id: string; label: string };
};

export type MenuRenderEntry<T extends Pick<ContextMenuItem, "id" | "danger" | "separatorBefore" | "collapsibleGroup">> =
  | { kind: "item"; item: T; index: number; separated: boolean }
  | { kind: "group"; id: string; label: string; items: Array<{ item: T; index: number }>; separated: boolean };

export function groupMenuItems<T extends Pick<ContextMenuItem, "id" | "danger" | "separatorBefore" | "collapsibleGroup">>(
  items: T[],
): MenuRenderEntry<T>[] {
  const entries: MenuRenderEntry<T>[] = [];
  let i = 0;
  while (i < items.length) {
    const current = items[i];
    if (current.collapsibleGroup) {
      const { id, label } = current.collapsibleGroup;
      const run: Array<{ item: T; index: number }> = [];
      let j = i;
      while (j < items.length && items[j].collapsibleGroup?.id === id) {
        run.push({ item: items[j], index: j });
        j += 1;
      }
      if (run.length >= 2) {
        entries.push({
          kind: "group",
          id,
          label,
          items: run,
          separated: Boolean(current.separatorBefore),
        });
        i = j;
        continue;
      }
    }
    const prev = i > 0 ? items[i - 1] : undefined;
    entries.push({
      kind: "item",
      item: current,
      index: i,
      separated: Boolean(current.separatorBefore) || (Boolean(prev) && Boolean(current.danger) !== Boolean(prev?.danger)),
    });
    i += 1;
  }
  return entries;
}

const VIEWPORT_MARGIN = 6;

/**
 * A right-click menu opened at a point, such as the pointer. It stays inside the window, takes keyboard focus, and
 * closes on a choice, Escape, a click elsewhere, scrolling or resizing; focus then returns to `returnFocusTo`.
 */
export function ContextMenu({ x, y, label, items, returnFocusTo, onRestoreFocus, explainUnavailable = false, onClose }: {
  x: number;
  y: number;
  label: string;
  items: ContextMenuItem[];
  returnFocusTo?: HTMLElement | null;
  /** Custom focus restoration for virtualized lists where trigger nodes may be recycled. */
  onRestoreFocus?: () => void;
  /** Keep unavailable actions focusable so keyboard and assistive-tech users can inspect their reason. */
  explainUnavailable?: boolean;
  onClose: () => void;
}) {
  const reasonId = useId();
  const menuRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [position, setPosition] = useState({ left: x, top: y, ready: false });
  const [expandedGroups, setExpandedGroups] = useState<ReadonlySet<string>>(() => new Set());
  const entries = useMemo(() => groupMenuItems(items), [items]);

  function toggleGroup(groupId: string) {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });
  }

  // Measure once rendered and whenever a collapsible group opens/closes so the menu stays in the window.
  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const { width, height } = menu.getBoundingClientRect();
    const maxLeft = window.innerWidth - width - VIEWPORT_MARGIN;
    const maxTop = window.innerHeight - height - VIEWPORT_MARGIN;
    const left = x > maxLeft ? Math.max(VIEWPORT_MARGIN, x - width) : x;
    const top = y > maxTop ? Math.max(VIEWPORT_MARGIN, Math.min(y - height, maxTop)) : y;
    setPosition({ left, top, ready: true });
  }, [x, y, expandedGroups]);

  // A right-click elsewhere closes this menu on mousedown, before its contextmenu event can open the next one.
  useEffect(() => {
    // Focusing or revealing the trigger can queue a scroll event before this menu mounts.
    // Only a new scroll should dismiss it; the queued event may arrive after its first item takes focus.
    const scrollPositions = new Map<HTMLElement, { top: number; left: number }>();
    for (let node = returnFocusTo?.parentElement; node; node = node.parentElement) {
      scrollPositions.set(node, { top: node.scrollTop, left: node.scrollLeft });
    }
    const dismiss = () => onCloseRef.current();
    const onPointerDown = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) dismiss();
    };
    document.addEventListener("mousedown", onPointerDown);
    window.addEventListener("resize", dismiss);
    window.addEventListener("blur", dismiss);
    const onScroll = (event: Event) => {
      if (menuRef.current?.contains(event.target as Node)) return;
      const target = event.target;
      const previous = target instanceof HTMLElement ? scrollPositions.get(target) : undefined;
      if (previous && target instanceof HTMLElement && previous.top === target.scrollTop && previous.left === target.scrollLeft) return;
      dismiss();
    };
    document.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("blur", dismiss);
      document.removeEventListener("scroll", onScroll, true);
    };
  }, []);

  // The menu is hidden until placed, and a hidden button cannot take focus.
  useEffect(() => {
    if (!position.ready) return;
    const firstEnabled = menuRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled):not([aria-disabled='true'])");
    const firstFocusable = firstEnabled ?? menuRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)");
    firstFocusable?.focus({ preventScroll: true });
  }, [position.ready]);

  function closeAndRestoreFocus() {
    onClose();
    if (onRestoreFocus) {
      onRestoreFocus();
    } else if (returnFocusTo?.isConnected) {
      returnFocusTo.focus();
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement | null;
    if (event.key === "ArrowRight") {
      const toggle = target?.closest<HTMLButtonElement>("button.actionMenuGroupToggle");
      const groupId = toggle?.dataset.groupId;
      if (toggle && groupId && !expandedGroups.has(groupId)) {
        event.preventDefault();
        toggleGroup(groupId);
        requestAnimationFrame(() => {
          menuRef.current?.querySelector<HTMLButtonElement>(`.actionMenuSubgroup[data-group-id="${groupId}"] button:not(:disabled)`)?.focus();
        });
        return;
      }
    }
    if (event.key === "ArrowLeft") {
      const toggle = target?.closest<HTMLButtonElement>("button.actionMenuGroupToggle");
      const subgroup = target?.closest<HTMLElement>(".actionMenuSubgroup");
      const groupId = toggle?.dataset.groupId ?? subgroup?.dataset.groupId;
      if (groupId && expandedGroups.has(groupId)) {
        event.preventDefault();
        toggleGroup(groupId);
        menuRef.current?.querySelector<HTMLButtonElement>(`button.actionMenuGroupToggle[data-group-id="${groupId}"]`)?.focus();
        return;
      }
    }
    navigateMenu(event, closeAndRestoreFocus);
  }

  function renderItemButton(item: ContextMenuItem, index: number) {
    return (
      <button
        type="button"
        role="menuitem"
        className={item.danger ? "danger" : undefined}
        disabled={item.disabled && !explainUnavailable}
        aria-disabled={item.disabled && explainUnavailable || undefined}
        aria-describedby={item.disabled && explainUnavailable && item.title ? `${reasonId}-${index}` : undefined}
        title={item.title}
        onClick={() => { if (item.disabled) return; closeAndRestoreFocus(); item.onSelect(); }}
      >
        <span className="contextMenuIcon" aria-hidden="true">{item.icon}</span>
        <span>
          {item.label}
          {item.disabled && explainUnavailable && item.title && <small className="actionMenuUnavailableReason" id={`${reasonId}-${index}`}>{item.title}</small>}
        </span>
      </button>
    );
  }

  return createPortal(
    <div
      ref={menuRef}
      className="actionMenu contextMenu"
      role="menu"
      aria-label={label}
      style={{ left: position.left, top: position.top, visibility: position.ready ? "visible" : "hidden" }}
      onKeyDown={onKeyDown}
      onContextMenu={(event) => event.preventDefault()}
    >
      {entries.map((entry) => {
        if (entry.kind === "item") {
          return (
            <div className={entry.separated ? "actionMenuGroup separated" : "actionMenuGroup"} key={entry.item.id} role="none">
              {entry.item.groupLabel && <div className="actionMenuSectionLabel" role="presentation">{entry.item.groupLabel}</div>}
              {renderItemButton(entry.item, entry.index)}
            </div>
          );
        }
        const expanded = expandedGroups.has(entry.id);
        return (
          <div className={entry.separated ? "actionMenuGroup separated" : "actionMenuGroup"} key={`group-${entry.id}`} role="none">
            <button
              type="button"
              role="menuitem"
              className={`actionMenuGroupToggle${expanded ? " expanded" : ""}`}
              data-group-id={entry.id}
              aria-expanded={expanded}
              onClick={() => toggleGroup(entry.id)}
            >
              <span className="contextMenuIcon" aria-hidden="true" />
              <span className="actionMenuGroupToggleLabel">{entry.label}</span>
              <span className="actionMenuGroupChevron" aria-hidden="true"><Icon name="chevronRight" /></span>
            </button>
            {expanded && (
              <div className="actionMenuSubgroup" data-group-id={entry.id} role="group" aria-label={entry.label}>
                {entry.items.map(({ item, index }, subIndex) => (
                  <div
                    className={subIndex > 0 && Boolean(item.danger) !== Boolean(entry.items[subIndex - 1].item.danger) ? "actionMenuGroup separated" : "actionMenuGroup"}
                    key={item.id}
                    role="none"
                  >
                    {renderItemButton(item, index)}
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>,
    document.body,
  );
}
