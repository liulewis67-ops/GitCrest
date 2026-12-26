// Atomic Button, IconButton, Badge, and Kbd primitives matching v0.1.13 `.gcButton` & `DESIGN.md`.

import { Text, View } from "nsh";
import { Tooltip } from "nsh/base";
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
      class={`px-1.5 py-[2px] ${palette().radiusSm} border ${palette().borderStrong} ${palette().canvas}`}
    >
      <Text class={`text-[12px] leading-none font-mono ${palette().textMuted}`}>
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
          return `${textSize} leading-none ${weight} ${color}`;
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
          return `${box} items-center justify-center ${p.radiusControl} border ${bg} ${interact}`;
        }
        const bg = isActive && !isDisabled ? p.accentSoftBg : isDisabled ? "" : p.hoverSurface;
        return `${box} items-center justify-center ${p.radiusControl} ${bg} ${interact}`;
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
        return `px-1.5 py-0.5 rounded-full border ${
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
          return `text-[12px] leading-none font-medium ${color}`;
        })()}
      >
        {() => readString(props.label)}
      </Text>
    </View>
  );
}
