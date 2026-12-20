// Modal Dialog & ConfirmDialog primitives with backdrop overlay and keyboard/button dismissal.

import { Text, View } from "nsh";
import { palette } from "../theme/tokens";
import { Button } from "./Button";

export interface DialogProps {
  open: () => boolean;
  title: string | (() => string);
  subtitle?: string | (() => string);
  widthClass?: string;
  onClose: () => void;
  children?: unknown;
  footer?: unknown;
}

export function Dialog(props: DialogProps) {
  return (
    <>
      {() =>
        props.open() ? (
          <View class="absolute inset-0 z-50 items-center justify-center bg-black/60 p-6">
            <View
              class={() => {
                const p = palette();
                return `${props.widthClass ?? "w-[460px]"} max-w-full rounded-lg border ${p.borderStrong} ${p.surface} flex-col`;
              }}
            >
              <View
                class={() =>
                  `flex-row items-center justify-between px-4 py-3 border-b ${palette().border}`
                }
              >
                <View class="flex-col gap-0.5 flex-1">
                  <Text class={() => `text-sm font-semibold ${palette().text}`}>
                    {() => (typeof props.title === "function" ? props.title() : props.title)}
                  </Text>
                  {props.subtitle ? (
                    <Text class={() => `text-xs ${palette().textMuted}`}>
                      {() =>
                        typeof props.subtitle === "function"
                          ? props.subtitle()
                          : (props.subtitle ?? "")
                      }
                    </Text>
                  ) : null}
                </View>
                <Button label="✕" variant="ghost" size="xs" onPress={props.onClose} />
              </View>

              <View class="p-4 flex-col gap-3">{props.children}</View>

              {props.footer ? (
                <View
                  class={() =>
                    `flex-row items-center justify-end gap-2 px-4 py-2.5 border-t ${palette().border}`
                  }
                >
                  {props.footer}
                </View>
              ) : null}
            </View>
          </View>
        ) : null
      }
    </>
  );
}
