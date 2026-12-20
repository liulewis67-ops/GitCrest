// Overlay & picker primitives: Popover, ContextMenu, MenuButton, and SearchableSelect.

import { Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { t } from "../domain/i18n";
import { palette } from "../theme/tokens";
import { Button, type ButtonVariant } from "./Button";

export interface MenuActionItem {
  id: string;
  label: string;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  separatorBefore?: boolean;
  onSelect: () => void;
}

export interface PopoverProps {
  open: () => boolean;
  onClose: () => void;
  widthClass?: string;
  children?: unknown;
}

export function Popover(props: PopoverProps) {
  return (
    <>
      {() =>
        props.open() ? (
          <View
            class={() => {
              const p = palette();
              return `absolute top-full right-0 mt-1 z-40 ${props.widthClass ?? "w-64"} rounded-md border ${p.borderStrong} ${p.surfaceRaised} p-2 flex-col gap-1`;
            }}
          >
            {props.children}
          </View>
        ) : null
      }
    </>
  );
}

export interface ContextMenuProps {
  open: () => boolean;
  items: () => readonly MenuActionItem[];
  onClose: () => void;
}

export function ContextMenu(props: ContextMenuProps) {
  return (
    <Popover open={props.open} onClose={props.onClose} widthClass="w-56">
      <View class="flex-col gap-0.5">
        {() =>
          props.items().map((item) => (
            <View key={item.id} class="flex-col">
              {item.separatorBefore ? (
                <View class={() => `my-1 border-b ${palette().border}`} />
              ) : null}
              <View
                onPress={() => {
                  if (item.disabled) return;
                  props.onClose();
                  item.onSelect();
                }}
                class={() =>
                  `flex-row items-center justify-between px-2.5 py-1.5 rounded ${
                    item.disabled ? "opacity-40" : ""
                  }`
                }
              >
                <Text
                  class={() =>
                    `text-xs ${item.danger ? palette().dangerText : palette().text}`
                  }
                >
                  {item.label}
                </Text>
                {item.shortcut ? (
                  <Text class={() => `text-[11px] ${palette().textMuted}`}>{item.shortcut}</Text>
                ) : null}
              </View>
            </View>
          ))
        }
      </View>
    </Popover>
  );
}

export interface MenuButtonProps {
  label: string | (() => string);
  variant?: ButtonVariant;
  items: () => readonly MenuActionItem[];
}

export function MenuButton(props: MenuButtonProps) {
  const open = signal(false);
  return (
    <View class="relative">
      <Button
        label={() => `${typeof props.label === "function" ? props.label() : props.label} ▾`}
        variant={props.variant ?? "secondary"}
        onPress={() => open.set(!open())}
      />
      <ContextMenu open={() => open()} items={props.items} onClose={() => open.set(false)} />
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
  value: () => string;
  placeholder?: string;
  onChange: (value: string) => void;
}

export function SearchableSelect(props: SearchableSelectProps) {
  const open = signal(false);
  const query = signal("");

  const currentLabel = () => {
    const val = props.value();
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
        label={() => `${currentLabel()} ▾`}
        variant="secondary"
        size="sm"
        onPress={() => open.set(!open())}
      />
      <Popover open={() => open()} onClose={() => open.set(false)} widthClass="w-72">
        <Input
          class={() =>
            `w-full px-2 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`
          }
          placeholder={t("select.search")}
          value={() => query()}
          onChange={({ value }: { value: string }) => query.set(value)}
        />
        <Scroll class="max-h-56 mt-1">
          {() => {
            const list = filtered();
            if (list.length === 0) {
              return (
                <View class="px-2 py-3 items-center">
                  <Text class={() => `text-xs ${palette().textMuted}`}>
                    {() => t("select.noResults")}
                  </Text>
                </View>
              );
            }
            return list.map((item) => (
              <View
                key={item.value}
                onPress={() => {
                  props.onChange(item.value);
                  open.set(false);
                  query.set("");
                }}
                class={() => {
                  const active = item.value === props.value();
                  return `flex-row items-center justify-between px-2 py-1.5 rounded ${
                    active ? palette().accentSoftBg : ""
                  }`;
                }}
              >
                <Text
                  class={() =>
                    `text-xs ${
                      item.value === props.value() ? palette().accentText : palette().text
                    }`
                  }
                >
                  {item.label}
                </Text>
                {item.meta ? (
                  <Text class={() => `text-[11px] ${palette().textMuted}`}>{item.meta}</Text>
                ) : null}
              </View>
            ));
          }}
        </Scroll>
      </Popover>
    </View>
  );
}
