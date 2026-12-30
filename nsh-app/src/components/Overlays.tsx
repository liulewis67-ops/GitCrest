// Overlay & picker primitives: Popover, ContextMenu, MenuButton, and SearchableSelect
// styled to match v0.1.13 `.actionMenu`, `.contextMenu`, `.searchableSelectPopup`.

import { effect, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { t } from "../domain/i18n";
import { popoverCloseTick, registerOpenPopover, unregisterOpenPopover } from "../stores";
import { palette } from "../theme/tokens";
import { Button, Kbd, type ButtonSize, type ButtonVariant } from "./Button";
import { Icon, type IconName } from "./Icon";

export interface MenuActionItem {
  id: string;
  label: string;
  hint?: string;
  icon?: IconName;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  separatorBefore?: boolean;
  collapsibleGroup?: { id: string; label: string };
  onSelect: () => void;
}

export type MenuRenderEntry<
  T extends Pick<MenuActionItem, "id" | "danger" | "separatorBefore" | "collapsibleGroup">,
> =
  | { kind: "item"; item: T; index: number; separated: boolean }
  | {
      kind: "group";
      id: string;
      label: string;
      items: Array<{ item: T; index: number }>;
      separated: boolean;
    };

/** Ported from v0.1.13 `src/shared/ui/ContextMenu.tsx`: consecutive items sharing a
 *  `collapsibleGroup.id` fold under one toggle row by default when >= 2 items are present.
 */
export function groupMenuItems<
  T extends Pick<MenuActionItem, "id" | "danger" | "separatorBefore" | "collapsibleGroup">,
>(items: readonly T[]): MenuRenderEntry<T>[] {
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
      separated:
        Boolean(current.separatorBefore) ||
        (Boolean(prev) && Boolean(current.danger) !== Boolean(prev?.danger)),
    });
    i += 1;
  }
  return entries;
}

export interface PopoverProps {
  open: () => boolean;
  onClose: () => void;
  widthClass?: string;
  align?: "left" | "right";
  children?: unknown;
}

export function Popover(props: PopoverProps) {
  const alignClass = props.align === "left" ? "left-0" : "right-0";
  let lastTick = popoverCloseTick();
  effect(() => {
    const tick = popoverCloseTick();
    if (tick !== lastTick) {
      lastTick = tick;
      if (props.open()) {
        props.onClose();
      }
    }
  });
  let registered = false;
  effect(() => {
    if (!props.open()) {
      if (registered) {
        registered = false;
        unregisterOpenPopover();
      }
      return;
    }
    if (!registered) {
      registered = true;
      registerOpenPopover();
    }
    return () => {
      if (registered) {
        registered = false;
        unregisterOpenPopover();
      }
    };
  });
  return (
    <>
      {() =>
        props.open() ? (
          <>
            <View
              onPress={props.onClose}
              onContextMenu={props.onClose}
              class="fixed inset-0 z-40"
            />
            <View
              class={(() => {
                const p = palette();
                return `absolute top-full ${alignClass} mt-1.5 z-50 ${props.widthClass ?? "w-64"} ${p.radiusDialog} border ${p.border} ${p.surfaceRaised} ${p.shadowOverlay} p-1 flex-col gap-0.5`;
              })()}
            >
              {props.children}
            </View>
          </>
        ) : null
      }
    </>
  );
}

export interface ContextMenuProps {
  open: () => boolean;
  items: () => readonly MenuActionItem[];
  widthClass?: string;
  align?: "left" | "right";
  onClose: () => void;
}

export function ContextMenu(props: ContextMenuProps) {
  const expandedGroups = signal<Record<string, boolean>>({});
  effect(() => {
    if (!props.open()) {
      expandedGroups.set({});
    }
  });

  function toggleGroup(id: string) {
    const cur = expandedGroups();
    expandedGroups.set({ ...cur, [id]: !cur[id] });
  }

  function renderItemRow(item: MenuActionItem, indented = false) {
    const p = palette();
    return (
      <View
        onPress={() => {
          if (item.disabled) return;
          props.onClose();
          item.onSelect();
        }}
        class={`flex-row items-center justify-between gap-2.5 ${
          indented ? "pl-5 pr-2.5" : "px-2.5"
        } py-1.5 rounded-[4px] ${
          item.disabled ? "opacity-45" : `cursor-pointer ${p.hoverAccentSoft}`
        }`}
      >
        <View class="flex-row items-center gap-2 flex-1 min-w-0">
          {item.icon ? (
            <Icon name={item.icon} size={14} tone={item.danger ? "danger" : "muted"} />
          ) : (
            <View class="w-[14px]" />
          )}
          <View class="flex-col gap-0.5 flex-1 min-w-0">
            <Text class={`text-[13px] truncate ${item.danger ? p.dangerText : p.text}`}>
              {item.label}
            </Text>
            {item.disabled && item.hint ? (
              <Text class={`text-[12px] ${p.textMuted}`}>{item.hint}</Text>
            ) : null}
          </View>
        </View>
        {item.shortcut ? <Kbd label={item.shortcut} /> : null}
      </View>
    );
  }

  return (
    <Popover
      open={props.open}
      onClose={props.onClose}
      widthClass={props.widthClass ?? "w-60"}
      align={props.align ?? "right"}
    >
      <Scroll smoothWheel class="max-h-[420px]">
        <View class="flex-col gap-0.5">
          {() => {
            const p = palette();
            const entries = groupMenuItems(props.items());
            const expandedMap = expandedGroups();
            return entries.map((entry) => {
              if (entry.kind === "item") {
                return (
                  <View class="flex-col">
                    {entry.separated ? <View class={`my-1 border-b ${p.border}`} /> : null}
                    {renderItemRow(entry.item)}
                  </View>
                );
              }
              const isExpanded = Boolean(expandedMap[entry.id]);
              return (
                <View class="flex-col">
                  {entry.separated ? <View class={`my-1 border-b ${p.border}`} /> : null}
                  <View
                    onPress={() => toggleGroup(entry.id)}
                    class={`flex-row items-center justify-between gap-2 px-2.5 py-1.5 rounded-[4px] cursor-pointer ${p.hoverAccentSoft}`}
                  >
                    <View class="flex-row items-center gap-2 flex-1 min-w-0">
                      <View class="w-[14px]" />
                      <Text class={`text-[13px] font-medium truncate ${p.textSecondary}`}>
                        {entry.label}
                      </Text>
                    </View>
                    <Icon name={isExpanded ? "chevronDown" : "chevronRight"} size={12} tone="muted" />
                  </View>
                  {isExpanded ? (
                    <View class="flex-col gap-0.5">
                      {entry.items.map(({ item }, subIndex) => {
                        const subSeparated =
                          subIndex > 0 &&
                          Boolean(item.danger) !== Boolean(entry.items[subIndex - 1].item.danger);
                        return (
                          <View class="flex-col">
                            {subSeparated ? <View class={`my-1 border-b ${p.border}`} /> : null}
                            {renderItemRow(item, true)}
                          </View>
                        );
                      })}
                    </View>
                  ) : null}
                </View>
              );
            });
          }}
        </View>
      </Scroll>
    </Popover>
  );
}

export interface MenuButtonProps {
  label: string | (() => string);
  icon?: IconName;
  variant?: ButtonVariant;
  size?: ButtonSize;
  align?: "left" | "right";
  widthClass?: string;
  items: () => readonly MenuActionItem[];
}

export function MenuButton(props: MenuButtonProps) {
  const open = signal(false);
  return (
    <View class="relative">
      <Button
        label={props.label}
        icon={props.icon}
        rightIcon="chevronDown"
        variant={props.variant ?? "secondary"}
        size={props.size ?? "sm"}
        active={() => open()}
        onPress={() => open.set(!open())}
      />
      <ContextMenu
        open={() => open()}
        items={props.items}
        align={props.align ?? "right"}
        widthClass={props.widthClass}
        onClose={() => open.set(false)}
      />
    </View>
  );
}

export interface SelectOption {
  value: string;
  label: string;
  meta?: string;
}

export interface SearchableSelectProps {
  options: () => readonly SelectOption[];
  value: string | (() => string);
  placeholder?: string;
  onChange: (value: string) => void;
}

export function SearchableSelect(props: SearchableSelectProps) {
  const open = signal(false);
  const query = signal("");

  const readValue = () => (typeof props.value === "function" ? props.value() : props.value);

  const currentLabel = () => {
    const val = readValue();
    const hit = props.options().find((o) => o.value === val);
    return hit ? hit.label : (props.placeholder ?? t("select.options"));
  };

  const filtered = () => {
    const q = query().trim().toLowerCase();
    const list = props.options();
    if (!q) return list;
    return list.filter(
      (item) =>
        item.label.toLowerCase().includes(q) || (item.meta ?? "").toLowerCase().includes(q),
    );
  };

  return (
    <View class="relative">
      <Button
        label={currentLabel}
        rightIcon="chevronDown"
        variant="secondary"
        size="sm"
        active={() => open()}
        onPress={() => open.set(!open())}
      />
      <Popover open={() => open()} onClose={() => open.set(false)} widthClass="w-72">
        <View class={`flex-row items-center gap-2 px-2 py-1.5 border-b ${palette().border}`}>
          <Icon name="search" size={14} tone="muted" />
          <Input
            class={`flex-1 h-[28px] px-2 ${palette().inputClass}`}
            placeholder={t("select.search")}
            value={query()}
            onChange={({ value }: { value: string }) => query.set(value)}
          />
        </View>
        <Scroll smoothWheel class="max-h-60 mt-1">
          {() => {
            const list = filtered();
            if (list.length === 0) {
              return (
                <View class="px-2 py-4 items-center">
                  <Text class={`text-[12px] ${palette().textMuted}`}>
                    {() => t("select.noResults")}
                  </Text>
                </View>
              );
            }
            return list.map((item) => {
              const active = item.value === readValue();
              return (
                <View
                  onPress={() => {
                    props.onChange(item.value);
                    open.set(false);
                    query.set("");
                  }}
                  class={`flex-row items-center justify-between gap-2 px-2.5 py-1.5 rounded-[4px] cursor-pointer ${
                    active ? palette().accentSoftBg : palette().hoverAccentSoft
                  }`}
                >
                  <Text
                    class={`text-[13px] flex-1 min-w-0 truncate ${
                      active ? `font-semibold ${palette().accentStrongText}` : palette().text
                    }`}
                  >
                    {item.label}
                  </Text>
                  <View class="flex-row items-center gap-1.5 shrink-0">
                    {item.meta ? (
                      <Text class={`text-[12px] ${palette().textMuted}`}>{item.meta}</Text>
                    ) : null}
                    {active ? <Icon name="check" size={13} tone="accentStrong" /> : null}
                  </View>
                </View>
              );
            });
          }}
        </Scroll>
      </Popover>
    </View>
  );
}
