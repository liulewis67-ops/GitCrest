import { Text, View } from "nsh";
import { GitCrest, type UpdateStatusDto } from "../../api/native";
import { Badge, Button, ToggleSwitch } from "../../components";
import { t, uiText } from "../../domain/i18n";
import { automaticUpdates } from "../../stores";
import { palette } from "../../theme/tokens";
import { restarting, restartForUpdate, runUpdate, updateStatus } from "./updates";

function statusLabel(s: UpdateStatusDto) {
  switch (s.state) {
    case "idle": return uiText("尚未检查", "Not checked");
    case "checking": return uiText("检查中…", "Checking…");
    case "upToDate": return uiText("已是最新", "Up to date");
    case "manual":
    case "available": return uiText(`发现 v${s.latestVersion}`, `v${s.latestVersion} available`);
    case "downloading": return uiText("正在下载", "Downloading");
    case "cancelling": return uiText("正在取消", "Cancelling");
    case "installing": return uiText("正在安装", "Installing");
    case "ready": return uiText(`v${s.latestVersion} 已就绪`, `v${s.latestVersion} ready`);
    case "error": return uiText("更新失败", "Update failed");
  }
}

function description(s: UpdateStatusDto) {
  if (s.state === "error") return s.message;
  if (!s.canInstall) return uiText(
    "当前构建仅支持检查版本。请安装带更新签名公钥的官方发行版，以启用后台更新。",
    "This build can only check for releases. Install an official build with a verification key to enable background updates.",
  );
  if (s.state === "ready") return uiText(
    "新版已安装。可以继续工作，下次启动时生效。立即重启会恢复已打开的仓库标签。",
    "Update installed. Keep working until your next launch, or restart now to reopen your repository tabs.",
  );
  if (s.state === "installing") return uiText(
    "下载校验通过，正在准备新版。请保持应用开启。",
    "Download verified. Keep GitCrest open while the update is installed.",
  );
  if (s.state === "available") return uiText(
    "更新清单签名已验证，下载和安装期间可以继续工作。",
    "Update signature verified. You can keep working during download and installation.",
  );
  return uiText(
    "更新会在后台下载、校验并安装，下次启动时生效。不会自动重启。",
    "Updates download, verify and install in the background. They take effect on your next launch without an automatic restart.",
  );
}

function size(bytes: number) {
  return (bytes / (1024 * 1024)).toFixed(1);
}

export function UpdatesSection() {
  const p = palette();
  return (
    <View class="flex-col gap-4">
      <Text class={`text-[16px] font-semibold ${p.text}`}>{() => t("settings.section.updates")}</Text>
      <View class={`p-4 rounded-[8px] border ${p.border} ${p.surface} flex-col gap-3.5`}>
        <View class="flex-row items-center justify-between gap-3">
          <View class="flex-col gap-0.5">
            <Text class={`text-[14px] font-semibold ${p.text}`}>GitCrest Desktop</Text>
            <Text class={`text-[12px] ${p.textMuted}`}>
              {() => `v${updateStatus().currentVersion} · ${updateStatus().platform} · NSH + GPUI`}
            </Text>
          </View>
          {() => {
            const s = updateStatus();
            const tone = s.state === "error" ? "danger" : s.state === "idle" ? "neutral"
              : s.state === "upToDate" || s.state === "ready" ? "success" : "accent";
            return <Badge label={statusLabel(s)} tone={tone} />;
          }}
        </View>

        {() => {
          const s = updateStatus();
          if (s.state !== "downloading" && s.state !== "cancelling") return null;
          const percent = Math.floor(100 * s.downloadedBytes / Math.max(1, s.totalBytes));
          return (
            <View class="flex-col gap-1.5">
              <View class="flex-row justify-between items-center">
                <Text class={`text-[12px] ${p.textSecondary}`}>
                  {`v${s.latestVersion} · ${size(s.downloadedBytes)} / ${size(s.totalBytes)} MiB`}
                </Text>
                <Text class={`text-[12px] ${p.accentText}`}>{`${percent}%`}</Text>
              </View>
              <View class={`w-full h-[4px] rounded-full overflow-hidden ${p.surfaceSoft}`}>
                <View style={{ width: `${percent}%`, backgroundColor: p.hex.accent }} class="h-full rounded-full" />
              </View>
            </View>
          );
        }}
        {() => {
          const s = updateStatus();
          return <Text class={`text-[12px] ${s.state === "error" ? p.dangerText : p.textSecondary}`}>{description(s)}</Text>;
        }}

        <View class="flex-row items-center gap-2">
          {() => {
            const s = updateStatus();
            if (s.state === "ready") return (
              <Button size="sm" variant="primary" disabled={restarting}
                label={() => restarting() ? uiText("正在重启…", "Restarting…") : uiText("立即重启", "Restart now")}
                onPress={() => void restartForUpdate()} />
            );
            if (s.state === "downloading" || s.state === "cancelling") return (
              <Button label={uiText("取消下载", "Cancel download")} size="sm" variant="secondary"
                disabled={s.state === "cancelling"} onPress={() => GitCrest.cancelUpdate()} />
            );
            const label = s.state === "available" ? uiText("后台更新", "Update in background")
              : s.state === "error" ? uiText("重试", "Retry")
              : s.state === "installing" || s.state === "checking" ? statusLabel(s)
              : uiText("检查更新", "Check for updates");
            return (
              <Button label={label} size="sm" variant={s.state === "available" ? "primary" : "secondary"}
                disabled={s.state === "checking" || s.state === "installing"} onPress={() => void runUpdate()} />
            );
          }}
          {() => updateStatus().state === "manual" ? (
            <Button label={uiText("获取官方版本", "Get official build")} variant="primary" size="sm"
              onPress={() => GitCrest.openExternalUrl(updateStatus().releaseUrl)} />
          ) : null}
        </View>

        {() => updateStatus().canInstall ? (
          <View class={`border-t ${p.border} pt-3 flex-row items-center justify-between gap-3`}>
            <Text class={`text-[13px] ${p.text}`}>{uiText("自动检查并在后台更新", "Automatically check and install updates")}</Text>
            <ToggleSwitch checked={automaticUpdates} onChange={(enabled) => automaticUpdates.set(enabled)} />
          </View>
        ) : null}
      </View>
    </View>
  );
}
