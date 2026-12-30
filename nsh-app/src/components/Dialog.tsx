// Modal Dialog primitive faithfully matching v0.1.13 `.sharedDialog` anatomy.

import { effect, Scroll, Text, View } from "nsh";
import { registerDialogCloseLock } from "../stores/dialogStore";
import { windowBounds } from "../stores/shellStore";
import { palette } from "../theme/tokens";
import { IconButton } from "./Button";

export interface DialogProps {
  open: () => boolean;
  title: string | (() => string);
  subtitle?: string | (() => string);
  widthClass?: string;
  preventClose?: () => boolean;
  onClose: () => void;
  children?: unknown;
  footer?: unknown;
}

export function Dialog(props: DialogProps) {
  effect(() => {
    if (props.open() && props.preventClose?.()) {
      return registerDialogCloseLock();
    }
  });

  function tryClose() {
    if (props.preventClose?.()) return;
    props.onClose();
  }

  return (
    <>
      {() => {
        if (!props.open()) return null;
        const p = palette();
        const maxDialogHeight = Math.max(320, windowBounds().height - 48);
        const chromeReserve = (props.subtitle ? 96 : 64) + (props.footer ? 60 : 0);
        const bodyMaxHeight = Math.max(160, maxDialogHeight - chromeReserve);
        return (
          <View class="absolute inset-0 z-50 items-center justify-center p-6">
            {/* Click-outside backdrop sibling (never intercepts clicks inside the dialog card) */}
            <View onPress={tryClose} class={`absolute inset-0 ${p.scrimBg}`} />
            <View
              style={{ maxHeight: maxDialogHeight }}
              class={`relative ${props.widthClass ?? "w-[480px]"} max-w-full ${p.radiusDialog} border ${p.borderStrong} ${p.surfaceRaised} ${p.shadowOverlay} flex-col overflow-hidden`}
            >
              {/* DialogHeader */}
              <View
                class={`flex-row items-start justify-between gap-3 px-4 py-3.5 border-b ${p.border} ${p.surfaceRaised} shrink-0`}
              >
                <View class="flex-col gap-1 flex-1 min-w-0">
                  <Text class={`text-[16px] font-semibold leading-tight ${p.text}`}>
                    {() => (typeof props.title === "function" ? props.title() : props.title)}
                  </Text>
                  {props.subtitle ? (
                    <Text class={`text-[13px] ${p.textSecondary}`}>
                      {() =>
                        typeof props.subtitle === "function"
                          ? props.subtitle()
                          : (props.subtitle ?? "")
                      }
                    </Text>
                  ) : null}
                </View>
                <IconButton
                  svgIcon="close"
                  iconSize={15}
                  size="sm"
                  disabled={props.preventClose}
                  onPress={tryClose}
                />
              </View>

              {/* DialogBody */}
              <Scroll smoothWheel style={{ maxHeight: bodyMaxHeight }} class={p.surface}>
                <View class="p-4 flex-col gap-3">{props.children}</View>
              </Scroll>

              {/* DialogFooter */}
              {props.footer ? (
                <View
                  class={`flex-row items-center justify-end gap-2 px-4 py-3 border-t ${p.border} ${p.surfaceRaised} shrink-0`}
                >
                  {props.footer}
                </View>
              ) : null}
            </View>
          </View>
        );
      }}
    </>
  );
}
