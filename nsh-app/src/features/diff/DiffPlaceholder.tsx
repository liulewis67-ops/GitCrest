import { effect, signal, Text, View } from "nsh";
import { Button, Icon } from "../../components";
import { uiText } from "../../domain/i18n";
import { palette } from "../../theme/tokens";

// Fast reads finish without flashing a loader. The old patch has already
// been removed so no stale hunk can be clicked while another file loads.
export function DiffPlaceholder(props: { error: string; retry: () => void }) {
  const slow = signal(false);
  effect(() => {
    if (props.error) return;
    const timer = setTimeout(() => slow.set(true), 120);
    return () => clearTimeout(timer);
  });
  return (
    <View class={`flex-1 items-center justify-center gap-2 p-4 ${palette().surface}`}>
      {() => props.error ? (
        <View class="items-center gap-2 max-w-full">
          <Icon name="warning" size={18} tone="danger" />
          <Text class={`text-[13px] font-semibold ${palette().text}`}>
            {() => uiText("无法加载差异", "Could not load diff")}
          </Text>
          <Text class={`text-[12px] text-center ${palette().textSecondary}`}>{props.error}</Text>
          <Button size="xs" icon="refresh" label={() => uiText("重试", "Retry")} onPress={props.retry} />
        </View>
      ) : slow() ? (
        <Text class={`text-[12px] ${palette().textSecondary}`}>
          {() => uiText("正在加载差异…", "Loading diff…")}
        </Text>
      ) : null}
    </View>
  );
}
