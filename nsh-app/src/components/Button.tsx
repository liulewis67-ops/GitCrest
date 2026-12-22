// Atomic Button, IconButton, and Badge primitives styled with GitCrest semantic tokens.

import { Text, View } from "nsh";
import { palette } from "../theme/tokens";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "xs" | "sm" | "md";

export interface ButtonProps {
  label: string | (() => string);
  variant?: ButtonVariant;
  size?: ButtonSize;
  disabled?: boolean | (() => boolean);
  active?: boolean | (() => boolean);
  shortcut?: string;
  onPress: () => void;
}

function readBool(value?: boolean | (() => boolean)): boolean {
  return typeof value === "function" ? value() : Boolean(value);
}

function readString(value: string | (() => string)): string {
  return typeof value === "function" ? value() : value;
}

export function Button(props: ButtonProps) {
  const variant = props.variant ?? "secondary";
  const size = props.size ?? "sm";

  const sizeClass =
    size === "xs"
      ? "px-2 py-0.5 rounded"
      : size === "md"
        ? "px-3.5 py-1.5 rounded-md"
        : "px-2.5 py-1 rounded-md";

  return (
    <View
      onPress={() => {
        if (!readBool(props.disabled)) props.onPress();
      }}
      class={(() => {
        const p = palette();
        const isDisabled = readBool(props.disabled);
        const isActive = readBool(props.active);
        const opacity = isDisabled ? "opacity-45" : "cursor-pointer hover:opacity-90";
        if (variant === "primary") {
          const textTone = p.mode === "light" ? "text-white" : "text-[#10232c]";
          return `flex-row items-center gap-1.5 ${sizeClass} ${p.accentBg} ${textTone} ${opacity}`;
        }
        if (variant === "danger") {
          return `flex-row items-center gap-1.5 ${sizeClass} ${p.dangerBg} border ${p.border} ${opacity}`;
        }
        if (variant === "ghost") {
          const bg = isActive ? p.accentSoftBg : "";
          return `flex-row items-center gap-1.5 ${sizeClass} ${bg} ${opacity}`;
        }
        const activeStyle = isActive
          ? `${p.accentSoftBg} border-[#6db6d8]`
          : `${p.surfaceRaised} ${p.border}`;
        return `flex-row items-center gap-1.5 ${sizeClass} border ${activeStyle} ${opacity}`;
      })()}
    >
      <Text
        class={(() => {
          const p = palette();
          const weight = variant === "primary" ? "font-semibold" : "font-medium";
          const color =
            variant === "primary"
              ? p.mode === "light"
                ? "text-white"
                : "text-[#10232c]"
              : variant === "danger"
                ? p.dangerText
                : readBool(props.active)
                  ? p.accentText
                  : p.text;
          return `text-xs ${weight} ${color}`;
        })()}
      >
        {() => readString(props.label)}
      </Text>
      {props.shortcut ? (
        <Text class={`text-[11px] ${palette().textMuted}`}>{props.shortcut}</Text>
      ) : null}
    </View>
  );
}

export interface IconButtonProps {
  icon: string | (() => string);
  title?: string;
  active?: boolean | (() => boolean);
  disabled?: boolean | (() => boolean);
  onPress: () => void;
}

export function IconButton(props: IconButtonProps) {
  return (
    <View
      onPress={() => {
        if (!readBool(props.disabled)) props.onPress();
      }}
      class={(() => {
        const p = palette();
        const isActive = readBool(props.active);
        const isDisabled = readBool(props.disabled);
        const bg = isActive ? p.accentSoftBg : p.surfaceRaised;
        return `px-2 py-1 rounded border ${p.border} ${bg} ${isDisabled ? "opacity-45" : "cursor-pointer hover:opacity-90"}`;
      })()}
    >
      <Text class={`text-xs font-medium ${readBool(props.active) ? palette().accentText : palette().text}`}>
        {() => readString(props.icon)}
      </Text>
    </View>
  );
}

export type BadgeTone = "neutral" | "accent" | "success" | "warning" | "danger";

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
              : p.surfaceSoft;
        return `px-1.5 py-0.5 rounded border ${p.border} ${bg}`;
      })()}
    >
      <Text
        class={(() => {
          const p = palette();
          const color =
            tone === "accent"
              ? p.accentText
              : tone === "success"
                ? p.successText
                : tone === "warning"
                  ? p.warningText
                  : tone === "danger"
                    ? p.dangerText
                    : p.textSecondary;
          return `text-[11px] font-medium ${color}`;
        })()}
      >
        {() => readString(props.label)}
      </Text>
    </View>
  );
}
