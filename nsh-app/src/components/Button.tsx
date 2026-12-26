// Atomic Button, IconButton, Badge, and Kbd primitives matching v0.1.13 `.gcButton` & `DESIGN.md`.

import { Text, View } from "nsh";
import { Input, Tooltip } from "nsh/base";
import { palette } from "../theme/tokens";
import { Icon, type IconName, type IconTone } from "./Icon";

export function makeTooltip(
  label?: string | (() => string),
  placement: "top" | "bottom" | "left" | "right" = "bottom",
) {
  if (!label) return undefined;
  return (
    <Tooltip
      placement={placement}
      delay={420}
      class={`px-2 py-1 ${palette().radiusControl} border ${palette().borderStrong} ${palette().surfaceRaised} ${palette().shadowOverlay}`}
    >
      <Text class={`text-[12px] ${palette().text}`}>
        {() => (typeof label === "function" ? label() : label)}
      </Text>
    </Tooltip>
  );
}

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "xs" | "sm" | "md";

export interface ButtonProps {
  label: string | (() => string);
  icon?: IconName | (() => IconName);
  rightIcon?: IconName | (() => IconName);
  variant?: ButtonVariant;
  size?: ButtonSize;
  disabled?: boolean | (() => boolean);
  active?: boolean | (() => boolean);
  shortcut?: string;
  tooltip?: string | (() => string);
  class?: string;
  onPress: () => void;
}

function readBool(value?: boolean | (() => boolean)): boolean {
  return typeof value === "function" ? value() : Boolean(value);
}

function readString(value: string | (() => string)): string {
  return typeof value === "function" ? value() : value;
}

export function Kbd(props: { label: string | (() => string) }) {
  return (
    <View
      class={`shrink-0 px-1.5 py-[2px] ${palette().radiusSm} border ${palette().borderStrong} ${palette().canvas}`}
    >
      <Text class={`text-[12px] leading-tight font-mono ${palette().textMuted}`}>
        {() => readString(props.label)}
      </Text>
    </View>
  );
}

export function Button(props: ButtonProps) {
  const variant = props.variant ?? "secondary";
  const size = props.size ?? "sm";

  const iconSize = size === "xs" ? 13 : 15;

  const iconTone = (): IconTone => {
    if (variant === "primary") return "onAccent";
    if (variant === "danger") return "danger";
    if (readBool(props.active)) return "accentStrong";
    return variant === "ghost" ? "secondary" : "text";
  };

  return (
    <View
      tooltip={makeTooltip(props.tooltip)}
      onPress={() => {
        if (!readBool(props.disabled)) props.onPress();
      }}
      class={(() => {
        const p = palette();
        const sizeClass =
          size === "xs"
            ? `h-[26px] px-2 ${p.radiusControl} gap-1.5`
            : size === "md"
              ? `h-[34px] px-3 ${p.radiusMd} gap-2`
              : `h-[30px] px-2.5 ${p.radiusControl} gap-1.5`;
        const isDisabled = readBool(props.disabled);
        const isActive = readBool(props.active);
        const interact = isDisabled ? "opacity-55" : "cursor-pointer";
        const extra = props.class ? ` ${props.class}` : "";

        if (variant === "primary") {
          const surface = isDisabled
            ? `${p.surfaceRaised} ${p.borderStrong}`
            : `${p.accentBg} ${p.accentBorder} ${p.accentHoverBg}`;
          return `flex-row items-center justify-center border ${sizeClass} ${surface} ${interact}${extra}`;
        }
        if (variant === "danger") {
          const hover = isDisabled ? "" : "hover:opacity-90";
          return `flex-row items-center justify-center border ${sizeClass} ${p.dangerBg} ${p.dangerBorder} ${hover} ${interact}${extra}`;
        }
        if (variant === "ghost") {
          const bg = isActive ? p.accentSoftBg : isDisabled ? "" : p.hoverSurface;
          return `flex-row items-center justify-center ${sizeClass} ${bg} ${interact}${extra}`;
        }
        const style = isActive
          ? `${p.accentSoftBg} ${p.accentBorderSoft}`
          : `${p.surfaceRaised} ${p.borderStrong} ${isDisabled ? "" : p.hoverSurface}`;
        return `flex-row items-center justify-center border ${sizeClass} ${style} ${interact}${extra}`;
      })()}
    >
      {props.icon ? <Icon name={props.icon} size={iconSize} tone={iconTone} /> : null}
      <Text
        class={(() => {
          const p = palette();
          const textSize = size === "xs" ? p.textCaption : p.textBody;
          const isDisabled = readBool(props.disabled);
          const isActive = readBool(props.active);
          const weight =
            variant === "primary"
              ? "font-semibold"
              : variant === "ghost"
                ? isActive
                  ? "font-semibold"
                  : "font-medium"
                : "font-medium";
          const color =
            variant === "primary"
              ? isDisabled
                ? p.textSecondary
                : p.onAccentText
              : variant === "danger"
                ? p.dangerText
                : isActive
                  ? p.accentStrongText
                  : variant === "ghost"
                    ? p.textSecondary
                    : p.text;
          return `${textSize} leading-tight ${weight} ${color}`;
        })()}
      >
        {() => readString(props.label)}
      </Text>
      {props.rightIcon ? <Icon name={props.rightIcon} size={13} tone="muted" /> : null}
      {props.shortcut ? <Kbd label={props.shortcut} /> : null}
    </View>
  );
}

export interface PointerPressEvent {
  pagePosition?: { x: number; y: number };
}

export interface IconButtonProps {
  icon?: string | (() => string);
  svgIcon?: IconName | (() => IconName);
  iconSize?: number;
  tone?: IconTone | (() => IconTone);
  variant?: "ghost" | "secondary";
  size?: "xs" | "sm";
  title?: string | (() => string);
  tooltip?: string | (() => string);
  active?: boolean | (() => boolean);
  disabled?: boolean | (() => boolean);
  onPress: (event?: PointerPressEvent) => void;
}

export function IconButton(props: IconButtonProps) {
  const variant = props.variant ?? "ghost";
  const sz = props.size ?? "sm";
  const box = sz === "xs" ? "w-[26px] h-[26px]" : "w-[30px] h-[30px]";

  return (
    <View
      tooltip={makeTooltip(props.tooltip ?? props.title)}
      onPress={(event?: PointerPressEvent) => {
        if (!readBool(props.disabled)) props.onPress(event);
      }}
      class={(() => {
        const p = palette();
        const isActive = readBool(props.active);
        const isDisabled = readBool(props.disabled);
        const interact = isDisabled ? "opacity-35" : "cursor-pointer";
        if (variant === "secondary") {
          const bg = isDisabled
            ? `${p.surfaceSoft} ${p.border}`
            : isActive
              ? `${p.accentSoftBg} ${p.accentBorder}`
              : `${p.surfaceRaised} ${p.border} ${p.hoverSoft}`;
          return `${box} shrink-0 items-center justify-center ${p.radiusControl} border ${bg} ${interact}`;
        }
        const bg = isActive && !isDisabled ? p.accentSoftBg : isDisabled ? "" : p.hoverSurface;
        return `${box} shrink-0 items-center justify-center ${p.radiusControl} ${bg} ${interact}`;
      })()}
    >
      {props.svgIcon ? (
        <Icon
          name={props.svgIcon}
          size={props.iconSize ?? 15}
          tone={() => {
            if (props.tone !== undefined) {
              return typeof props.tone === "function" ? props.tone() : props.tone;
            }
            return readBool(props.active) ? "accentStrong" : "secondary";
          }}
        />
      ) : (
        <Text
          class={`text-[13px] font-medium ${
            readBool(props.active) ? palette().accentStrongText : palette().textSecondary
          }`}
        >
          {() => readString(props.icon ?? "")}
        </Text>
      )}
    </View>
  );
}

export type BadgeTone = "neutral" | "default" | "accent" | "success" | "warning" | "danger" | "conflicted";

export interface BadgeProps {
  label: string | (() => string);
  tone?: BadgeTone;
}

export function Badge(props: BadgeProps) {
  const tone = props.tone ?? "neutral";
  return (
    <View
      class={(() => {
        const p = palette();
        const bg =
          tone === "accent"
            ? p.accentSoftBg
            : tone === "danger"
              ? p.dangerBg
              : tone === "success"
                ? p.successBg
                : tone === "warning"
                  ? p.warningBg
                  : tone === "conflicted"
                    ? p.conflictedBg
                    : p.mutedChipBg;
        return `shrink-0 px-1.5 py-0.5 rounded-full border ${
          tone === "neutral" || tone === "default" ? p.border : "border-transparent"
        } ${bg}`;
      })()}
    >
      <Text
        class={(() => {
          const p = palette();
          const color =
            tone === "accent"
              ? p.accentStrongText
              : tone === "success"
                ? p.successText
                : tone === "warning"
                  ? p.warningText
                  : tone === "danger"
                    ? p.dangerText
                    : tone === "conflicted"
                      ? p.conflictedText
                      : p.textSecondary;
          return `text-[12px] leading-tight font-medium ${color}`;
        })()}
      >
        {() => readString(props.label)}
      </Text>
    </View>
  );
}

export interface SegmentedOptionItem<T extends string> {
  value: T;
  label: string | (() => string);
  icon?: IconName;
  tooltip?: string | (() => string);
}

export interface SegmentedControlProps<T extends string> {
  options: ReadonlyArray<SegmentedOptionItem<T>>;
  value: () => T;
  onChange: (value: T) => void;
  size?: "xs" | "sm";
  fullWidth?: boolean;
  surface?: "soft" | "canvas";
  class?: string;
}

/** Unified borderless soft-pill segmented control (replaces legacy double-bordered tracks). */
export function SegmentedControl<T extends string>(props: SegmentedControlProps<T>) {
  const size = props.size ?? "sm";
  const surface = props.surface ?? "soft";
  const trackBg = () => (surface === "canvas" ? palette().canvas : palette().surfaceSoft);
  const itemHeight = size === "xs" ? "h-[24px] px-2" : "h-[26px] px-2.5";

  return (
    <View
      class={`flex-row items-center gap-0.5 p-[2px] ${palette().radiusMd} ${trackBg()} ${
        props.fullWidth ? "w-full" : ""
      }${props.class ? ` ${props.class}` : ""}`}
    >
      {props.options.map((opt) => {
        const isActive = () => props.value() === opt.value;
        return (
          <View
            tooltip={makeTooltip(opt.tooltip)}
            onPress={() => props.onChange(opt.value)}
            class={`${props.fullWidth ? "flex-1 " : ""}flex-row items-center justify-center gap-1 ${itemHeight} ${palette().radiusControl} cursor-pointer ${
              isActive() ? palette().surfaceRaised : palette().hoverSurface
            }`}
          >
            {opt.icon ? (
              <Icon
                name={opt.icon}
                size={size === "xs" ? 12 : 13}
                tone={() => (isActive() ? "accentStrong" : "muted")}
              />
            ) : null}
            <Text
              class={`text-[12px] leading-tight whitespace-nowrap ${
                isActive()
                  ? `font-semibold ${palette().text}`
                  : `font-medium ${palette().textSecondary}`
              }`}
            >
              {() => readString(opt.label)}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

export interface ToggleSwitchProps {
  checked: () => boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean | (() => boolean);
  tooltip?: string | (() => string);
}

/** Tactile 34×20px native pill switch replacing rectangular On/Off buttons in preferences. */
export function ToggleSwitch(props: ToggleSwitchProps) {
  return (
    <View
      tooltip={makeTooltip(props.tooltip)}
      onPress={() => {
        if (!readBool(props.disabled)) props.onChange(!props.checked());
      }}
      class={(() => {
        const p = palette();
        const on = props.checked();
        const isDisabled = readBool(props.disabled);
        return `w-[34px] h-[20px] rounded-full p-[2px] flex-row items-center shrink-0 ${
          on
            ? `${p.accentBg} justify-end`
            : `${p.surfaceSoft} border ${p.borderStrong} justify-start`
        } ${isDisabled ? "opacity-45" : "cursor-pointer"}`;
      })()}
    >
      <View
        class={(() => {
          const p = palette();
          const on = props.checked();
          return `w-[14px] h-[14px] rounded-full ${
            on
              ? p.mode === "dark"
                ? `bg-[${p.hex.onAccent}]`
                : "bg-white"
              : `bg-[${p.hex.textMuted}]`
          }`;
        })()}
      />
    </View>
  );
}

export interface SearchFieldProps {
  value: () => string;
  onChange: (value: string) => void;
  onSubmit?: () => void;
  placeholder: string | (() => string);
  size?: "xs" | "sm";
  outlined?: boolean;
  class?: string;
}

/** Integrated search input with leading search glyph and contextual clear button. */
export function SearchField(props: SearchFieldProps) {
  const size = props.size ?? "sm";
  const height = size === "xs" ? "h-[26px]" : "h-[30px]";

  return (
    <View class={`relative flex-row items-center ${props.class ?? "w-full"}`}>
      <View class="absolute left-2.5 z-10 pointer-events-none items-center justify-center">
        <Icon name="search" size={13} tone="muted" />
      </View>
      <Input
        class={`w-full ${height} pl-7 pr-6 ${
          props.outlined ? palette().inputClass : palette().softInputClass
        }`}
        placeholder={readString(props.placeholder)}
        value={props.value()}
        onChange={({ value }: { value: string }) => props.onChange(value)}
        onSubmit={props.onSubmit}
      />
      {() =>
        props.value().length > 0 ? (
          <View
            onPress={() => {
              props.onChange("");
              props.onSubmit?.();
            }}
            class={`absolute right-1.5 z-10 w-[18px] h-[18px] items-center justify-center rounded-full cursor-pointer ${palette().hoverSurface}`}
          >
            <Icon name="close" size={11} tone="muted" />
          </View>
        ) : null
      }
    </View>
  );
}
