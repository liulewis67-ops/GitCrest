import { useMenuPlacement, navigateMenu } from "../hooks/use-menu-placement";
import { groupMenuItems } from "./ContextMenu";
import { Icon } from "./Icon";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

export type MenuButtonItem = {
  id: string;
  label: string;
  onSelect: () => void;
  disabled?: boolean;
  /** Why the item is disabled, or what it will do. */
  title?: string;
  danger?: boolean;
  /** Draws a divider above the item to separate groups of actions. */
  separatorBefore?: boolean;
  /** Consecutive items sharing a collapsibleGroup fold under one toggle row by default. */
  collapsibleGroup?: { id: string; label: string };
};

/** A compact button that opens a keyboard-navigable action menu below it. */
export function MenuButton({ label, title, menuLabel, className, children, disabled, items, explainUnavailable = false }: {
  label: string;
  title?: string;
  menuLabel: string;
  className?: string;
  children: ReactNode;
  disabled?: boolean;
  items: MenuButtonItem[];
  /** Keep unavailable actions focusable so keyboard users can inspect their reason. */
  explainUnavailable?: boolean;
}) {
  const reasonId = useId();
  const [position, setPosition] = useState<{ top: number; right: number }>();
  const [expandedGroups, setExpandedGroups] = useState<ReadonlySet<string>>(() => new Set());
  const entries = useMemo(() => groupMenuItems(items), [items]);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const open = Boolean(position);
  useMenuPlacement(menuRef, buttonRef, open, "end");

  function toggleGroup(groupId: string) {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });
  }

  useEffect(() => {
    if (!open) setExpandedGroups(new Set());
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const close = () => setPosition(undefined);
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!menuRef.current?.contains(target) && !buttonRef.current?.contains(target)) close();
    };
    document.addEventListener("mousedown", onPointerDown);
    window.addEventListener("resize", close);
    const onScroll = (event: Event) => { if (!menuRef.current?.contains(event.target as Node)) close(); };
    document.addEventListener("scroll", onScroll, true);
    menuRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("resize", close);
      document.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);

  function toggle() {
    if (open) {
      setPosition(undefined);
      return;
    }
    const rect = buttonRef.current?.getBoundingClientRect();
    if (rect) setPosition({ top: rect.bottom + 4, right: Math.max(4, window.innerWidth - rect.right) });
  }

  function closeAndRestoreFocus() {
    setPosition(undefined);
    buttonRef.current?.focus();
  }

  function onMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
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
    navigateMenu(event, () => { setPosition(undefined); buttonRef.current?.focus(); });
  }

  function renderItemButton(item: MenuButtonItem, index: number) {
    return (
      <button type="button" role="menuitem" className={item.danger ? "danger" : undefined} disabled={item.disabled && !explainUnavailable} aria-disabled={item.disabled && explainUnavailable || undefined} aria-describedby={item.disabled && explainUnavailable && item.title ? `${reasonId}-${index}` : undefined} title={item.title} onClick={() => { if (item.disabled) return; closeAndRestoreFocus(); item.onSelect(); }}>{item.label}
        {item.disabled && explainUnavailable && item.title && <small className="actionMenuUnavailableReason" id={`${reasonId}-${index}`}>{item.title}</small>}
      </button>
    );
  }

  return <>
    <button ref={buttonRef} className={className} type="button" aria-haspopup="menu" aria-expanded={open} aria-label={label} title={title ?? label} disabled={disabled} onClick={toggle}>{children}</button>
    {position && <div ref={menuRef} className="actionMenu" role="menu" aria-label={menuLabel} style={{ top: position.top, right: position.right }} onKeyDown={onMenuKeyDown}>
      {entries.map((entry) => {
        if (entry.kind === "item") {
          return (
            <div className={entry.separated ? "actionMenuGroup separated" : "actionMenuGroup"} key={entry.item.id} role="none">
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
    </div>}
  </>;
}
