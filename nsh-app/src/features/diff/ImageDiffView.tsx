// Native GPUI visual Image Diff viewer: Side-by-Side, Onion-Skin opacity blend, and A/B Toggle.

import { Image, signal, Text, View } from "nsh";
import type { ImageDiffDto } from "../../api/native";
import { Badge, Button } from "../../components";
import { uiText } from "../../domain/i18n";
import { palette } from "../../theme/tokens";

type ImageCompareMode = "sideBySide" | "onion" | "toggle";

function formatBytes(bytes: number): string {
  if (bytes <= 0) return uiText("无", "missing");
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export interface ImageDiffViewProps {
  diff: () => ImageDiffDto | null;
}

export function ImageDiffView(props: ImageDiffViewProps) {
  const mode = signal<ImageCompareMode>("sideBySide");
  const onionAlpha = signal(50);
  const showNewInToggle = signal(true);

  return (
    <View class={`flex-1 flex-col min-h-0 ${palette().canvas}`}>
      <View
        class={`flex-row flex-wrap items-center justify-between gap-2 px-3 py-1.5 border-b ${palette().border} ${palette().surfaceSoft}`
        }
      >
        <View class="flex-row items-center gap-1.5">
          <Button
            label={() => uiText("左右并排", "Side by Side")}
            size="xs"
            active={() => mode() === "sideBySide"}
            onPress={() => mode.set("sideBySide")}
          />
          <Button
            label={() => uiText("洋葱皮叠合", "Onion Skin")}
            size="xs"
            active={() => mode() === "onion"}
            onPress={() => mode.set("onion")}
          />
          <Button
            label={() => uiText("A/B 切换", "A/B Flip")}
            size="xs"
            active={() => mode() === "toggle"}
            onPress={() => mode.set("toggle")}
          />
        </View>

        {() => {
          const d = props.diff();
          if (!d) return null;
          return (
            <View class="flex-row items-center gap-2">
              {mode() === "onion" ? (
                <View class="flex-row items-center gap-1">
                  <Text class={`text-[12px] ${palette().textMuted}`}>
                    {() => uiText("不透明度：", "Opacity:")}
                  </Text>
                  {[0, 25, 50, 75, 100].map((val) => (
                    <Button
                      label={`${val}%`}
                      size="xs"
                      active={() => onionAlpha() === val}
                      onPress={() => onionAlpha.set(val)}
                    />
                  ))}
                </View>
              ) : mode() === "toggle" ? (
                <Button
                  label={() =>
                    showNewInToggle()
                      ? uiText("当前显示：修改后（新）", "Showing: Updated (New)")
                      : uiText("当前显示：修改前（旧）", "Showing: Original (Old)")
                  }
                  size="xs"
                  variant="primary"
                  onPress={() => showNewInToggle.set(!showNewInToggle())}
                />
              ) : null}
              <Badge label={d.mediaType} />
              <Badge
                label={() =>
                  uiText(
                    `旧 ${formatBytes(d.oldBytes)} → 新 ${formatBytes(d.newBytes)}`,
                    `Old ${formatBytes(d.oldBytes)} → New ${formatBytes(d.newBytes)}`,
                  )
                }
                tone="accent"
              />
            </View>
          );
        }}
      </View>

      <View class="flex-1 min-h-0 p-4">
        {() => {
          const d = props.diff();
          if (!d) {
            return (
              <View class="flex-1 items-center justify-center">
                <Text class={`text-[12px] ${palette().textMuted}`}>
                  {() => uiText("正在加载图片预览…", "Loading image preview...")}
                </Text>
              </View>
            );
          }

          if (mode() === "sideBySide") {
            return (
              <View class="flex-1 flex-row gap-4 min-h-0">
                <View
                  class={`flex-1 flex-col rounded-md border ${palette().border} ${palette().surface} overflow-hidden`
                  }
                >
                  <View class={`px-3 py-1.5 border-b ${palette().border} flex-row justify-between`}>
                    <Text class={`text-[12px] font-medium ${palette().dangerText}`}>
                      {() => uiText("修改前", "Before")}
                    </Text>
                    <Text class={`text-[12px] ${palette().textMuted}`}>{formatBytes(d.oldBytes)}</Text>
                  </View>
                  <View class="flex-1 items-center justify-center p-4">
                    {d.oldDataUri ? (
                      <Image src={d.oldDataUri} class="w-full h-full" resizeMode="contain" />
                    ) : (
                      <Text class={`text-[12px] ${palette().textMuted}`}>
                        {() => uiText("新增图片（无旧版本）", "Added file (no previous version)")}
                      </Text>
                    )}
                  </View>
                </View>

                <View
                  class={`flex-1 flex-col rounded-md border ${palette().border} ${palette().surface} overflow-hidden`
                  }
                >
                  <View class={`px-3 py-1.5 border-b ${palette().border} flex-row justify-between`}>
                    <Text class={`text-[12px] font-medium ${palette().successText}`}>
                      {() => uiText("修改后", "After")}
                    </Text>
                    <Text class={`text-[12px] ${palette().textMuted}`}>{formatBytes(d.newBytes)}</Text>
                  </View>
                  <View class="flex-1 items-center justify-center p-4">
                    {d.newDataUri ? (
                      <Image src={d.newDataUri} class="w-full h-full" resizeMode="contain" />
                    ) : (
                      <Text class={`text-[12px] ${palette().textMuted}`}>
                        {() => uiText("已删除的图片", "Deleted file")}
                      </Text>
                    )}
                  </View>
                </View>
              </View>
            );
          }

          if (mode() === "onion") {
            return (
              <View
                class={`relative flex-1 rounded-md border ${palette().border} ${palette().surface} items-center justify-center p-4`
                }
              >
                {d.oldDataUri ? (
                  <Image
                    src={d.oldDataUri}
                    class="absolute inset-4 w-full h-full"
                    resizeMode="contain"
                  />
                ) : null}
                {d.newDataUri ? (
                  <Image
                    src={d.newDataUri}
                    class="absolute inset-4 w-full h-full"
                    style={{ opacity: onionAlpha() / 100 }}
                    resizeMode="contain"
                  />
                ) : null}
              </View>
            );
          }

          const uri = showNewInToggle() ? d.newDataUri : d.oldDataUri;
          return (
            <View
              onPress={() => showNewInToggle.set(!showNewInToggle())}
              class={`flex-1 rounded-md border ${palette().border} ${palette().surface} items-center justify-center p-4`
              }
            >
              {uri ? (
                <Image src={uri} class="w-full h-full" resizeMode="contain" />
              ) : (
                <Text class={`text-[12px] ${palette().textMuted}`}>
                  {showNewInToggle()
                    ? uiText("新版本中已删除该文件", "File deleted in new version")
                    : uiText("新增文件（无旧版本）", "File added (no old version)")}
                </Text>
              )}
            </View>
          );
        }}
      </View>
    </View>
  );
}
