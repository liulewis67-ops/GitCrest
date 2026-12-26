// Settings Page faithfully aligned with Electron v0.1.13 (`src/features/settings/ui/SettingsPage.tsx` & `globals.css`):
// Full-page header (`设置` + `×` close button), 200px 8-section left nav rail
// (General, Accounts, Appearance, Languages, Shortcuts, AI Assistant, Automations, Updates),
// spacious 820px content column with unified cards, segmented controls, visual theme swatches,
// live typography/diff preview, searchable 5-group shortcuts, and full bilingual localization.

import { computed, effect, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import {
  GitCrest,
  type AccountItemDto,
  type AiSettingsDto,
  type CredentialStatusDto,
  type DeviceFlowDto,
  type IdentityDto,
  type SigningDto,
  type SigningTestDto,
} from "../../api/native";
import { Badge, Button, Icon, IconButton, ShortcutRecorder } from "../../components";
import { formatCoreError, localeSignal, setLocale, t, uiText, type MessageKey } from "../../domain/i18n";
import { displayShortcut, shortcutActions, shortcutGroups } from "../../domain/shortcuts";
import {
  activeRepository,
  BACKGROUND_FETCH_INTERVALS,
  backgroundFetchEnabled,
  backgroundFetchIntervalMinutes,
  branchChangePolicy,
  collapseUnchanged,
  diffLayout,
  externalEditor,
  externalTerminal,
  fullFileDiffMode,
  getRepoScope,
  hostPlatform,
  ignoreWhitespace,
  isBackgroundFetchEnabledForRepo,
  notificationsEnabled,
  openPathInExternalEditor,
  openPathInExternalTerminal,
  pushNotice,
  refreshAiConfigured,
  resetShortcutBindings,
  saveTaskRetentionDays,
  setActivePage,
  setBackgroundFetchForRepo,
  setDiffLayout,
  settingsSection,
  shortcutPreferences,
  taskRetentionDays,
  toggleCollapseUnchanged,
  toggleFullFileDiffMode,
  toggleIgnoreWhitespace,
  type BranchChangePolicy,
  type SettingsSectionId,
} from "../../stores";
import { previewTheme } from "../../theme/appearanceStore";
import { palette } from "../../theme/tokens";
import { AutomationsPanel } from "../pipelines/AutomationsPanel";
import { AppearanceSection } from "./AppearanceSection";

const SETTINGS_SECTIONS: ReadonlyArray<{ id: SettingsSectionId; labelKey: MessageKey }> = [
  { id: "general", labelKey: "settings.section.general" },
  { id: "accounts", labelKey: "settings.section.accounts" },
  { id: "appearance", labelKey: "settings.section.appearance" },
  { id: "languages", labelKey: "settings.section.languages" },
  { id: "shortcuts", labelKey: "settings.section.shortcuts" },
  { id: "ai", labelKey: "settings.section.ai" },
  { id: "automations", labelKey: "settings.section.automations" },
  { id: "updates", labelKey: "settings.section.updates" },
];

const BUILTIN_LANGUAGES: ReadonlyArray<{ name: string; exts: string }> = [
  { name: "Rust", exts: ".rs" },
  { name: "TypeScript / TSX", exts: ".ts · .tsx" },
  { name: "JavaScript / JSX", exts: ".js · .jsx" },
  { name: "Python", exts: ".py" },
  { name: "Go", exts: ".go" },
  { name: "JSON", exts: ".json" },
  { name: "CSS", exts: ".css" },
  { name: "HTML", exts: ".html" },
  { name: "TOML", exts: ".toml" },
  { name: "Markdown", exts: ".md" },
];

function SegmentedOption(props: {
  label: () => string;
  selected: () => boolean;
  onPress: () => void;
}) {
  return (
    <View
      onPress={props.onPress}
      class={`px-3 h-[28px] items-center justify-center rounded-[4px] cursor-pointer ${
        props.selected()
          ? `${palette().surfaceRaised} border ${palette().borderStrong}`
          : palette().hoverSoft
      }`}
    >
      <Text
        class={`text-[13px] ${
          props.selected() ? `font-semibold ${palette().text}` : palette().textSecondary
        }`}
      >
        {() => props.label()}
      </Text>
    </View>
  );
}

export function SettingsPage() {
  const section = settingsSection;
  const shortcutQuery = signal("");

  // Identity & Signing state
  const globalIdentity = signal<IdentityDto>({ name: "", email: "" });
  const repoIdentity = signal<IdentityDto>({ name: "", email: "" });
  const gName = signal("");
  const gEmail = signal("");
  const rName = signal("");
  const rEmail = signal("");
  const signingCfg = signal<SigningDto | null>(null);
  const signingTest = signal<SigningTestDto | null>(null);
  const signingTesting = signal(false);

  // Accounts & Credentials state
  const accounts = signal<AccountItemDto[]>([]);
  const accProvider = signal<"github" | "gitlab">("github");
  const accHost = signal("github.com");
  const accToken = signal("");
  const deviceFlow = signal<DeviceFlowDto | null>(null);
  const deviceFlowBusy = signal(false);
  const validatingAccountId = signal<string | null>(null);
  const credHost = signal("github.com");
  const credUser = signal("");
  const credToken = signal("");
  const credStatus = signal<CredentialStatusDto | null>(null);

  // AI Settings state
  const aiSettings = signal<AiSettingsDto | null>(null);
  const aiEditingId = signal<string | null>(null);
  const aiName = signal("");
  const aiFormat = signal<"openAiChatCompletions" | "openAiResponses" | "anthropicMessages">(
    "openAiChatCompletions",
  );
  const aiBaseUrl = signal("https://api.openai.com/v1");
  const aiModel = signal("gpt-4o-mini");
  const aiApiKey = signal("");
  const aiTesting = signal(false);
  const aiTestResult = signal<{ ok: boolean; text: string } | null>(null);

  let deviceFlowPollTimer: ReturnType<typeof setInterval> | undefined;

  function stopDeviceFlowPolling() {
    if (deviceFlowPollTimer !== undefined) {
      clearInterval(deviceFlowPollTimer);
      deviceFlowPollTimer = undefined;
    }
  }

  async function startBrowserSignIn() {
    const hostVal = accHost().trim() || (accProvider() === "github" ? "github.com" : "gitlab.com");
    deviceFlowBusy.set(true);
    stopDeviceFlowPolling();
    try {
      const flow = await GitCrest.startAccountDeviceFlow(accProvider(), hostVal);
      deviceFlow.set(flow);
      const url = flow.verificationUriComplete || flow.verificationUri;
      if (url) GitCrest.openExternalUrl(url);
      pushNotice(
        "info",
        uiText("请在浏览器中完成授权登录", "Complete sign-in in your browser"),
        flow.userCode ? uiText(`设备验证码：${flow.userCode}`, `Code: ${flow.userCode}`) : hostVal,
      );
      deviceFlowPollTimer = setInterval(() => {
        const cur = deviceFlow();
        if (!cur || cur.status !== "pending") {
          stopDeviceFlowPolling();
          return;
        }
        void GitCrest.getAccountDeviceFlow(cur.flowId)
          .then((next) => {
            deviceFlow.set(next);
            if (next.status === "completed") {
              stopDeviceFlowPolling();
              pushNotice(
                "success",
                uiText("浏览器登录成功", "Signed in via browser"),
                next.accountLogin || next.host,
              );
              deviceFlow.set(null);
              void loadAccountsSection();
            } else if (next.status !== "pending") {
              stopDeviceFlowPolling();
              pushNotice(
                "warning",
                uiText(`授权未完成 (${next.status})`, `Sign-in ended (${next.status})`),
                next.errorMessage || undefined,
              );
            }
          })
          .catch(() => {
            stopDeviceFlowPolling();
          });
      }, 2500);
    } catch (err) {
      pushNotice(
        "error",
        uiText("无法启动浏览器登录", "Could not start browser sign-in"),
        formatCoreError(err),
      );
    } finally {
      deviceFlowBusy.set(false);
    }
  }

  async function cancelBrowserSignIn() {
    stopDeviceFlowPolling();
    const cur = deviceFlow();
    deviceFlow.set(null);
    if (!cur) return;
    try {
      await GitCrest.cancelAccountDeviceFlow(cur.flowId);
    } catch {
      // Ignore already-completed flow cleanup errors
    }
  }

  function resetAiForm() {
    aiEditingId.set(null);
    aiName.set("");
    aiApiKey.set("");
    aiTestResult.set(null);
  }

  async function runAiProviderTest(providerPayload: {
    id: string;
    name: string;
    apiFormat: string;
    baseUrl: string;
    model: string;
    maxOutputTokens?: number;
    apiKey?: string;
  }) {
    aiTesting.set(true);
    aiTestResult.set(null);
    try {
      const res = await GitCrest.testAiProviderJson(JSON.stringify(providerPayload));
      aiTestResult.set({
        ok: true,
        text: uiText(
          `连接成功（${res.model}）：${res.response}`,
          `Connected (${res.model}): ${res.response}`,
        ),
      });
      pushNotice("success", uiText("AI 服务商连接测试通过", "AI connection test succeeded"), res.model);
    } catch (err) {
      const msg = formatCoreError(err);
      aiTestResult.set({ ok: false, text: msg });
      pushNotice("error", uiText("AI 连接测试失败", "AI connection test failed"), msg);
    } finally {
      aiTesting.set(false);
    }
  }

  // Updates state
  const updateStatus = signal<ReturnType<typeof GitCrest.getUpdateStatus>>(GitCrest.getUpdateStatus());
  const checkingUpdates = signal(false);

  const actionById = new Map(shortcutActions.map((a) => [a.id, a]));

  const matchingShortcutGroups = computed(() => {
    const q = shortcutQuery().trim().toLowerCase();
    const prefs = shortcutPreferences();
    return shortcutGroups
      .map((group) => ({
        ...group,
        actions: group.actions.filter((id) => {
          if (!q) return true;
          const item = actionById.get(id);
          const label = item ? t(item.labelKey) : id;
          const binding = displayShortcut(prefs[id]);
          return `${label} ${binding}`.toLowerCase().includes(q);
        }),
      }))
      .filter((group) => group.actions.length > 0);
  });

  function closeSettings() {
    stopDeviceFlowPolling();
    previewTheme(undefined);
    setActivePage(activeRepository() ? "workspace" : "welcome");
  }

  async function loadIdentitySection() {
    try {
      const g = await GitCrest.getIdentity("");
      globalIdentity.set(g);
      gName.set(g.name);
      gEmail.set(g.email);
    } catch {
      // ignore if unset
    }
    const repo = activeRepository();
    if (repo) {
      try {
        const r = await GitCrest.getIdentity(repo.repoId);
        repoIdentity.set(r);
        rName.set(r.name);
        rEmail.set(r.email);
      } catch {
        // ignore
      }
      try {
        signingCfg.set(await GitCrest.getSigningConfig(repo.repoId));
      } catch {
        signingCfg.set(null);
      }
    } else {
      signingCfg.set(null);
    }
  }

  async function loadAccountsSection() {
    try {
      accounts.set(await GitCrest.listAccounts());
    } catch (err) {
      pushNotice("error", uiText("无法加载账户列表", "Could not load accounts"), formatCoreError(err));
    }
    try {
      credStatus.set(await GitCrest.getCredentialStatus(credHost().trim() || "github.com"));
    } catch {
      credStatus.set(null);
    }
  }

  async function loadAiSection() {
    try {
      const cfg = await GitCrest.getAiSettings();
      aiSettings.set(cfg);
      void refreshAiConfigured();
    } catch (err) {
      pushNotice("error", uiText("无法加载 AI 设置", "Could not load AI settings"), formatCoreError(err));
    }
  }

  async function runUpdateCheck() {
    checkingUpdates.set(true);
    try {
      const next = await GitCrest.checkForUpdates("");
      updateStatus.set(next);
      if (next.state === "available") {
        pushNotice("info", uiText("发现新版本", "Update available"), next.message);
      } else if (next.state === "error") {
        pushNotice("error", uiText("检查更新失败", "Update check failed"), next.message);
      } else {
        pushNotice("success", uiText("已是最新版本", "Up to date"), next.message);
      }
    } catch (err) {
      pushNotice("error", uiText("检查更新失败", "Update check failed"), formatCoreError(err));
    } finally {
      checkingUpdates.set(false);
    }
  }

  effect(() => {
    const sec = section();
    if (sec !== "appearance") {
      previewTheme(undefined);
    }
    if (sec !== "accounts") {
      stopDeviceFlowPolling();
    }
    queueMicrotask(() => {
      if (sec === "general") void loadIdentitySection();
      if (sec === "accounts") void loadAccountsSection();
      if (sec === "ai") void loadAiSection();
    });
  });

  return (
    <View class={`flex-1 flex-col min-h-0 min-w-0 ${palette().canvas}`}>
      {/* Full-Width Settings Page Header matching Electron `.settingsPageHeader` */}
      <View
        class={`h-[48px] flex-row items-center justify-between px-6 border-b ${palette().border} ${palette().surface}`}
      >
        <View class="flex-row items-center gap-2.5">
          <Text class={`text-[16px] font-semibold ${palette().text}`}>
            {() => t("settings.title")}
          </Text>
          <Text class={`text-[13px] ${palette().textMuted}`}>/</Text>
          <Text class={`text-[13px] font-medium ${palette().textSecondary}`}>
            {() => {
              const cur = SETTINGS_SECTIONS.find((s) => s.id === section());
              return cur ? t(cur.labelKey) : "";
            }}
          </Text>
        </View>
        <View class="flex-row items-center gap-2">
          <View
            onPress={closeSettings}
            class={`px-1.5 py-[2px] rounded-[4px] border cursor-pointer ${palette().borderStrong} ${palette().canvas}`}
          >
            <Text class={`text-[11px] leading-none font-mono ${palette().textMuted}`}>Esc</Text>
          </View>
          <IconButton
            svgIcon="close"
            iconSize={15}
            size="sm"
            tooltip={() => t("settings.closeTitle")}
            onPress={closeSettings}
          />
        </View>
      </View>

      {/* Body Grid: 212px Left Nav Rail + Centered Balanced Right Content Column */}
      <View class="flex-1 flex-row min-h-0 min-w-0">
        {/* Left Navigation Rail matching Electron `.settingsNav` */}
        <View
          class={`w-[212px] shrink-0 flex-col border-r ${palette().border} ${palette().surface} py-5 px-3 gap-1 min-h-0`}
        >
          {SETTINGS_SECTIONS.map((item) => (
            <View
              onPress={() => section.set(item.id)}
              class={`px-3 py-2 rounded-[6px] cursor-pointer flex-row items-center ${
                section() === item.id ? palette().accentSoftBg : palette().hoverSurface
              }`}
            >
              <Text
                class={`text-[13px] ${
                  section() === item.id
                    ? `font-semibold ${palette().text}`
                    : `font-normal ${palette().textSecondary}`
                }`}
              >
                {() => t(item.labelKey)}
              </Text>
            </View>
          ))}
        </View>

        {/* Right Scrollable Settings Content Column — centered with balanced breathing room */}
        <Scroll class="flex-1 min-h-0">
          <View class="w-full items-center px-8 pt-6 pb-16">
            <View class="w-full max-w-[920px] flex-col gap-5">
            {() => {
              const sec = section();

              // 1. General (Git & Identity, Workflows & Sync, App & Notifications)
              if (sec === "general") {
                const repo = activeRepository();
                const sig = signingCfg();
                const testRes = signingTest();

                return (
                  <View class="flex-col gap-4">
                    <Text class={`text-[16px] font-semibold ${palette().text}`}>
                      {() => t("settings.section.general")}
                    </Text>

                    {/* Subgroup 1: Git & Identity */}
                    <Text class={`text-[13px] font-semibold mt-1 ${palette().textSecondary}`}>
                      {() => t("settings.subgroup.gitIdentity")}
                    </Text>

                    {/* Commit Author Card (Global + Repo Override) */}
                    <View
                      class={`p-5 rounded-[8px] border ${palette().border} ${palette().surface} flex-col gap-4`}
                    >
                      <View class="flex-col gap-0.5">
                        <Text class={`text-[13px] font-semibold ${palette().text}`}>
                          {() => t("id.title")}
                        </Text>
                        <Text class={`text-[12px] ${palette().textMuted}`}>
                          {() =>
                            uiText(
                              "全局身份写入 ~/.gitconfig；也可针对当前打开的仓库设置本地覆盖。",
                              "Global identity writes to ~/.gitconfig; you can also override it per repository.",
                            )
                          }
                        </Text>
                      </View>

                      <View class="flex-row items-end gap-3">
                        <View class="flex-1 flex-col gap-1.5">
                          <Text class={`text-[12px] font-medium ${palette().textSecondary}`}>
                            {() => uiText("全局作者名", "Global author name")}
                          </Text>
                          <Input
                            class={`w-full h-[30px] px-2.5 ${palette().inputClass}`}
                            placeholder={uiText("例如：Zhang San", "Author name")}
                            value={gName()}
                            onChange={({ value }: { value: string }) => gName.set(value)}
                          />
                        </View>
                        <View class="flex-1 flex-col gap-1.5">
                          <Text class={`text-[12px] font-medium ${palette().textSecondary}`}>
                            {() => uiText("全局邮箱", "Global email")}
                          </Text>
                          <Input
                            class={`w-full h-[30px] px-2.5 ${palette().inputClass}`}
                            placeholder="name@example.com"
                            value={gEmail()}
                            onChange={({ value }: { value: string }) => gEmail.set(value)}
                          />
                        </View>
                        <Button
                          label={() => uiText("保存全局", "Save global")}
                          size="sm"
                          variant="primary"
                          class="w-[96px]"
                          onPress={async () => {
                            try {
                              const updated = await GitCrest.setIdentity(
                                "",
                                gName().trim(),
                                gEmail().trim(),
                              );
                              globalIdentity.set(updated);
                              const active = activeRepository();
                              if (active) void getRepoScope(active.repoId)?.refreshCommitContext();
                              pushNotice("success", uiText("已保存全局 Git 身份", "Saved global Git identity"));
                            } catch (err) {
                              pushNotice(
                                "error",
                                uiText("保存全局身份失败", "Failed to save global identity"),
                                formatCoreError(err),
                              );
                            }
                          }}
                        />
                      </View>

                      {/* Repository Local Override */}
                      <View class={`pt-4 border-t ${palette().border} flex-col gap-2.5`}>
                        <View class="flex-row items-center justify-between gap-2">
                          <Text class={`text-[13px] font-semibold ${palette().text}`}>
                            {() =>
                              repo
                                ? uiText(`当前仓库覆盖（${repo.name}）`, `Repository override (${repo.name})`)
                                : uiText("当前仓库覆盖（未打开仓库）", "Repository override (no active repo)")
                            }
                          </Text>
                          {repo ? (
                            <Button
                              label={() => uiText("清除本地覆盖", "Clear local override")}
                              size="xs"
                              variant="ghost"
                              onPress={async () => {
                                try {
                                  await GitCrest.clearRepoIdentity(repo.repoId);
                                  pushNotice("info", uiText("已清除仓库本地身份覆盖", "Cleared local identity override"));
                                  await loadIdentitySection();
                                } catch (err) {
                                  pushNotice(
                                    "error",
                                    uiText("清除本地覆盖失败", "Failed to clear override"),
                                    formatCoreError(err),
                                  );
                                }
                              }}
                            />
                          ) : null}
                        </View>

                        {repo ? (
                          <View class="flex-row items-end gap-3">
                            <View class="flex-1 flex-col gap-1.5">
                              <Text class={`text-[12px] font-medium ${palette().textSecondary}`}>
                                {() => uiText("本地作者名", "Local name")}
                              </Text>
                              <Input
                                class={`w-full h-[30px] px-2.5 ${palette().inputClass}`}
                                placeholder={globalIdentity().name || uiText("继承全局", "Inherit global")}
                                value={rName()}
                                onChange={({ value }: { value: string }) => rName.set(value)}
                              />
                            </View>
                            <View class="flex-1 flex-col gap-1.5">
                              <Text class={`text-[12px] font-medium ${palette().textSecondary}`}>
                                {() => uiText("本地邮箱", "Local email")}
                              </Text>
                              <Input
                                class={`w-full h-[30px] px-2.5 ${palette().inputClass}`}
                                placeholder={globalIdentity().email || uiText("继承全局", "Inherit global")}
                                value={rEmail()}
                                onChange={({ value }: { value: string }) => rEmail.set(value)}
                              />
                            </View>
                            <Button
                              label={() => uiText("保存本地", "Save local")}
                              size="sm"
                              variant="secondary"
                              class="w-[96px]"
                              onPress={async () => {
                                try {
                                  const updated = await GitCrest.setIdentity(
                                    repo.repoId,
                                    rName().trim(),
                                    rEmail().trim(),
                                  );
                                  repoIdentity.set(updated);
                                  void getRepoScope(repo.repoId)?.refreshCommitContext();
                                  pushNotice("success", uiText("已保存仓库 Git 身份", "Saved repository Git identity"));
                                } catch (err) {
                                  pushNotice(
                                    "error",
                                    uiText("保存本地身份失败", "Failed to save local identity"),
                                    formatCoreError(err),
                                  );
                                }
                              }}
                            />
                          </View>
                        ) : (
                          <Text class={`text-[12px] ${palette().textMuted}`}>
                            {() =>
                              uiText(
                                "打开任意仓库后，可在此配置仓库级提交身份并测试签名。",
                                "Open a repository to configure repository-specific identity and test commit signing.",
                              )
                            }
                          </Text>
                        )}
                      </View>
                    </View>

                    {/* Commit Signing Card */}
                    <View
                      class={`p-4 rounded-[8px] border ${palette().border} ${palette().surface} flex-col gap-3`}
                    >
                      <View class="flex-row items-center justify-between gap-3">
                        <View class="flex-col gap-0.5 flex-1">
                          <Text class={`text-[13px] font-semibold ${palette().text}`}>
                            {() => t("sg.title")}
                          </Text>
                          <Text class={`text-[12px] ${palette().textMuted}`}>
                            {() =>
                              uiText(
                                "检查当前仓库的 GPG / SSH 签名配置并验证签名环境。",
                                "Inspect GPG / SSH commit signing configuration and verify your signing setup.",
                              )
                            }
                          </Text>
                        </View>
                        {repo ? (
                          <Button
                            label={() =>
                              signingTesting()
                                ? uiText("测试中…", "Testing…")
                                : uiText("测试签名", "Test signing")
                            }
                            size="sm"
                            variant="secondary"
                            disabled={() => signingTesting()}
                            onPress={async () => {
                              signingTesting.set(true);
                              try {
                                signingTest.set(await GitCrest.testSigning(repo.repoId));
                              } catch (err) {
                                pushNotice(
                                  "error",
                                  uiText("签名测试失败", "Signing test error"),
                                  formatCoreError(err),
                                );
                              } finally {
                                signingTesting.set(false);
                              }
                            }}
                          />
                        ) : null}
                      </View>

                      {sig ? (
                        <View class="flex-col gap-1.5">
                          <View class="flex-row items-center gap-2">
                            <Badge label={sig.format.toUpperCase()} tone="accent" />
                            <Badge
                              label={
                                sig.enabled
                                  ? uiText("默认启用签名 (commit.gpgsign = true)", "commit.gpgsign = true")
                                  : uiText("默认不签名", "Sign by default: off")
                              }
                              tone={sig.enabled ? "success" : "neutral"}
                            />
                          </View>
                          <Text class={`text-[12px] font-mono ${palette().textMuted}`}>
                            {() =>
                              uiText(
                                `签名密钥：${sig.signingKey || "（未配置）"} · 签名程序：${sig.program || "默认"}`,
                                `Signing key: ${sig.signingKey || "(not configured)"} · Program: ${sig.program || "default"}`,
                              )
                            }
                          </Text>
                        </View>
                      ) : (
                        <Text class={`text-[12px] ${palette().textMuted}`}>
                          {() =>
                            uiText(
                              "当前未加载仓库签名配置，请先打开一个仓库。",
                              "No active repository signing configuration loaded.",
                            )
                          }
                        </Text>
                      )}

                      {testRes ? (
                        <View
                          class={`p-2.5 rounded-[5px] border ${
                            testRes.ok
                              ? `${palette().successBorder} ${palette().successBg}`
                              : `${palette().dangerBorder} ${palette().dangerBg}`
                          }`}
                        >
                          <Text
                            class={`text-[12px] ${
                              testRes.ok ? palette().successText : palette().dangerText
                            }`}
                          >
                            {testRes.message} {testRes.detail ? `— ${testRes.detail}` : ""}
                          </Text>
                        </View>
                      ) : null}
                    </View>

                    {/* Subgroup 2: Workflows & Sync (Diff Viewer Defaults) */}
                    <Text class={`text-[13px] font-semibold mt-2 ${palette().textSecondary}`}>
                      {() => t("settings.subgroup.workflowSync")}
                    </Text>

                    <View
                      class={`p-4 rounded-[8px] border ${palette().border} ${palette().surface} flex-col gap-3.5`}
                    >
                      <View class="flex-row items-center justify-between gap-4">
                        <View class="flex-col gap-0.5 flex-1">
                          <Text class={`text-[13px] font-semibold ${palette().text}`}>
                            {() => uiText("默认差异布局", "Default diff layout")}
                          </Text>
                          <Text class={`text-[12px] ${palette().textMuted}`}>
                            {() =>
                              uiText(
                                "选择打开文件差异时默认使用分栏对比或统一视图。",
                                "Choose whether diffs open side-by-side or unified by default.",
                              )
                            }
                          </Text>
                        </View>
                        <View
                          class={`flex-row items-center gap-0.5 p-[2px] rounded-[6px] border ${palette().borderStrong} ${palette().canvas}`}
                        >
                          <SegmentedOption
                            label={() => t("dw.split")}
                            selected={() => diffLayout() === "split"}
                            onPress={() => setDiffLayout("split")}
                          />
                          <SegmentedOption
                            label={() => t("dw.unified")}
                            selected={() => diffLayout() === "unified"}
                            onPress={() => setDiffLayout("unified")}
                          />
                        </View>
                      </View>

                      <View class={`pt-3 border-t ${palette().border} flex-row items-center justify-between`}>
                        <View class="flex-col gap-0.5">
                          <Text class={`text-[13px] font-medium ${palette().text}`}>
                            {() => uiText("完整文件上下文", "Full-file context")}
                          </Text>
                          <Text class={`text-[12px] ${palette().textMuted}`}>
                            {() => uiText("显示完整文件内容而非仅显示变更代码块。", "Show entire files instead of changed hunks only.")}
                          </Text>
                        </View>
                        <Button
                          label={() => (fullFileDiffMode() ? uiText("已开启", "On") : uiText("已关闭", "Off"))}
                          size="xs"
                          active={() => fullFileDiffMode()}
                          onPress={toggleFullFileDiffMode}
                        />
                      </View>

                      <View class={`pt-3 border-t ${palette().border} flex-row items-center justify-between`}>
                        <View class="flex-col gap-0.5">
                          <Text class={`text-[13px] font-medium ${palette().text}`}>
                            {() => uiText("忽略空白字符变化", "Ignore whitespace changes")}
                          </Text>
                          <Text class={`text-[12px] ${palette().textMuted}`}>
                            {() => uiText("减少缩进或行尾空格调整带来的视觉干扰。", "Reduce visual noise from indentation or trailing space edits.")}
                          </Text>
                        </View>
                        <Button
                          label={() => (ignoreWhitespace() ? uiText("已开启", "On") : uiText("已关闭", "Off"))}
                          size="xs"
                          active={() => ignoreWhitespace()}
                          onPress={toggleIgnoreWhitespace}
                        />
                      </View>

                      <View class={`pt-3 border-t ${palette().border} flex-row items-center justify-between`}>
                        <View class="flex-col gap-0.5">
                          <Text class={`text-[13px] font-medium ${palette().text}`}>
                            {() => uiText("折叠未改动区域", "Collapse unchanged regions")}
                          </Text>
                          <Text class={`text-[12px] ${palette().textMuted}`}>
                            {() => uiText("大文件中自动折叠无关代码段以聚焦审查。", "Fold unmodified sections in large files to focus review.")}
                          </Text>
                        </View>
                        <Button
                          label={() => (collapseUnchanged() ? uiText("已开启", "On") : uiText("已关闭", "Off"))}
                          size="xs"
                          active={() => collapseUnchanged()}
                          onPress={toggleCollapseUnchanged}
                        />
                      </View>
                    </View>

                    {/* Branch Switch Change Policy Card (v0.1.13 parity) */}
                    <View
                      class={`p-4 rounded-[8px] border ${palette().border} ${palette().surface} flex-row items-center justify-between gap-4`}
                    >
                      <View class="flex-col gap-0.5 flex-1">
                        <Text class={`text-[13px] font-semibold ${palette().text}`}>
                          {() => uiText("切换分支时的未提交改动策略", "Uncommitted changes on branch switch")}
                        </Text>
                        <Text class={`text-[12px] ${palette().textMuted}`}>
                          {() =>
                            uiText(
                              "默认采用本地优先携带切换（不阻断）：无重叠直接带过去，有重叠自动保护并三方合并到目标分支；也可切换为自动搁置或每次询问。",
                              "Local-first carry by default (non-blocking): carries uncommitted edits to the target branch with automatic backup & 3-way merge on overlap, or choose auto-shelve / ask.",
                            )
                          }
                        </Text>
                      </View>
                      <View
                        class={`flex-row items-center gap-0.5 p-[2px] rounded-[6px] border ${palette().borderStrong} ${palette().canvas}`}
                      >
                        {(
                          [
                            { id: "carry", zh: "携带切换", en: "Carry" },
                            { id: "keep", zh: "自动搁置", en: "Shelve" },
                            { id: "ask", zh: "每次询问", en: "Ask" },
                          ] as ReadonlyArray<{ id: BranchChangePolicy; zh: string; en: string }>
                        ).map((opt) => (
                          <SegmentedOption
                            label={() => uiText(opt.zh, opt.en)}
                            selected={() => branchChangePolicy() === opt.id}
                            onPress={() => branchChangePolicy.set(opt.id)}
                          />
                        ))}
                      </View>
                    </View>

                    {/* Background Fetch Card (v0.1.13 parity) */}
                    <View
                      class={`p-4 rounded-[8px] border ${palette().border} ${palette().surface} flex-col gap-3`}
                    >
                      <View class="flex-row items-center justify-between gap-4">
                        <View class="flex-col gap-0.5 flex-1">
                          <Text class={`text-[13px] font-semibold ${palette().text}`}>
                            {() => uiText("自动后台拉取 (Background Fetch)", "Background fetch")}
                          </Text>
                          <Text class={`text-[12px] ${palette().textMuted}`}>
                            {() =>
                              uiText(
                                "在空闲时定期执行静默 git fetch，实时更新分支领先/落后计数。",
                                "Periodically fetch remotes silently in the background to keep ahead/behind badges fresh.",
                              )
                            }
                          </Text>
                        </View>
                        <Button
                          label={() =>
                            backgroundFetchEnabled()
                              ? uiText("已开启", "Enabled")
                              : uiText("已关闭", "Off")
                          }
                          size="xs"
                          active={() => backgroundFetchEnabled()}
                          onPress={() => backgroundFetchEnabled.set(!backgroundFetchEnabled())}
                        />
                      </View>

                      {() =>
                        backgroundFetchEnabled() ? (
                          <View class={`pt-3 border-t ${palette().border} flex-col gap-3`}>
                            <View class="flex-row items-center justify-between gap-4">
                              <Text class={`text-[12.5px] font-medium ${palette().textSecondary}`}>
                                {() => uiText("拉取间隔", "Fetch interval")}
                              </Text>
                              <View
                                class={`flex-row items-center gap-0.5 p-[2px] rounded-[6px] border ${palette().borderStrong} ${palette().canvas}`}
                              >
                                {BACKGROUND_FETCH_INTERVALS.map((minutes) => (
                                  <SegmentedOption
                                    label={() => uiText(`${minutes} 分钟`, `${minutes}m`)}
                                    selected={() => backgroundFetchIntervalMinutes() === minutes}
                                    onPress={() => backgroundFetchIntervalMinutes.set(minutes)}
                                  />
                                ))}
                              </View>
                            </View>
                            {repo ? (
                              <View class="flex-row items-center justify-between gap-4">
                                <Text class={`text-[12.5px] ${palette().textSecondary}`}>
                                  {() =>
                                    uiText(
                                      `对当前仓库（${repo.name}）启用后台拉取`,
                                      `Enable background fetch for ${repo.name}`,
                                    )
                                  }
                                </Text>
                                <Button
                                  label={() =>
                                    isBackgroundFetchEnabledForRepo(repo.repoId)
                                      ? uiText("已启用", "On")
                                      : uiText("已排除", "Paused")
                                  }
                                  size="xs"
                                  active={() => isBackgroundFetchEnabledForRepo(repo.repoId)}
                                  onPress={() =>
                                    setBackgroundFetchForRepo(
                                      repo.repoId,
                                      !isBackgroundFetchEnabledForRepo(repo.repoId),
                                    )
                                  }
                                />
                              </View>
                            ) : null}
                          </View>
                        ) : null
                      }
                    </View>

                    {/* Subgroup 3: App & Notifications */}
                    <Text class={`text-[13px] font-semibold mt-2 ${palette().textSecondary}`}>
                      {() => t("settings.subgroup.appPrefs")}
                    </Text>

                    {/* Display Language Card */}
                    <View
                      class={`p-4 rounded-[8px] border ${palette().border} ${palette().surface} flex-row items-center justify-between gap-4`}
                    >
                      <View class="flex-col gap-0.5 flex-1">
                        <Text class={`text-[13px] font-semibold ${palette().text}`}>
                          {() => t("language.label")}
                        </Text>
                        <Text class={`text-[12px] ${palette().textMuted}`}>
                          {() => uiText("立即切换整个桌面工作台的界面语言。", "Switch interface language across all windows immediately.")}
                        </Text>
                      </View>
                      <View
                        class={`flex-row items-center gap-0.5 p-[2px] rounded-[6px] border ${palette().borderStrong} ${palette().canvas}`}
                      >
                        <SegmentedOption
                          label={() => t("language.zh")}
                          selected={() => localeSignal() === "zh"}
                          onPress={() => setLocale("zh")}
                        />
                        <SegmentedOption
                          label={() => t("language.en")}
                          selected={() => localeSignal() === "en"}
                          onPress={() => setLocale("en")}
                        />
                      </View>
                    </View>

                    {/* External Editor & Terminal Card */}
                    <View
                      class={`p-4 rounded-[8px] border ${palette().border} ${palette().surface} flex-col gap-3`}
                    >
                      <View class="flex-row items-center justify-between gap-3">
                        <View class="flex-col gap-0.5 flex-1">
                          <Text class={`text-[13px] font-semibold ${palette().text}`}>
                            {() => t("tools.title")}
                          </Text>
                          <Text class={`text-[12px] ${palette().textMuted}`}>
                            {() => t("tools.description")}
                          </Text>
                        </View>
                        {repo ? (
                          <View class="flex-row items-center gap-1.5">
                            <Button
                              label={() => uiText("打开编辑器", "Open editor")}
                              size="xs"
                              variant="ghost"
                              onPress={() => {
                                try {
                                  openPathInExternalEditor(repo.path);
                                } catch (err) {
                                  pushNotice("error", formatCoreError(err));
                                }
                              }}
                            />
                            <Button
                              label={() => uiText("打开终端", "Open terminal")}
                              size="xs"
                              variant="ghost"
                              onPress={() => {
                                try {
                                  openPathInExternalTerminal(repo.path);
                                } catch (err) {
                                  pushNotice("error", formatCoreError(err));
                                }
                              }}
                            />
                          </View>
                        ) : null}
                      </View>
                      <View class="flex-row items-start gap-3">
                        <View class="flex-1 flex-col gap-1.5">
                          <Text class={`text-[12px] font-medium ${palette().textSecondary}`}>
                            {() => uiText("外部编辑器命令", "External editor command")}
                          </Text>
                          <Input
                            class={`w-full h-[30px] px-2.5 ${palette().inputClass}`}
                            placeholder="code"
                            value={externalEditor()}
                            onChange={({ value }: { value: string }) => externalEditor.set(value)}
                          />
                          <View class="flex-row items-center gap-1 flex-wrap pt-0.5">
                            {[
                              { label: "VS Code", cmd: "code" },
                              { label: "Cursor", cmd: "cursor" },
                              { label: "Zed", cmd: "zed" },
                              { label: "Sublime", cmd: "subl" },
                            ].map((preset) => (
                              <Button
                                label={preset.label}
                                size="xs"
                                variant="ghost"
                                active={() => externalEditor().trim() === preset.cmd}
                                onPress={() => externalEditor.set(preset.cmd)}
                              />
                            ))}
                          </View>
                        </View>
                        <View class="flex-1 flex-col gap-1.5">
                          <Text class={`text-[12px] font-medium ${palette().textSecondary}`}>
                            {() => uiText("外部终端命令", "External terminal command")}
                          </Text>
                          <Input
                            class={`w-full h-[30px] px-2.5 ${palette().inputClass}`}
                            placeholder={hostPlatform() === "macos" ? "Terminal" : "wt"}
                            value={externalTerminal()}
                            onChange={({ value }: { value: string }) => externalTerminal.set(value)}
                          />
                          <View class="flex-row items-center gap-1 flex-wrap pt-0.5">
                            {(hostPlatform() === "macos"
                              ? [
                                  { label: "Terminal", cmd: "Terminal" },
                                  { label: "iTerm", cmd: "iTerm" },
                                  { label: "Warp", cmd: "Warp" },
                                ]
                              : hostPlatform() === "linux"
                                ? [
                                    { label: "Default", cmd: "x-terminal-emulator" },
                                    { label: "Kitty", cmd: "kitty" },
                                    { label: "Alacritty", cmd: "alacritty" },
                                  ]
                                : [
                                    { label: "Win Terminal", cmd: "wt" },
                                    { label: "PowerShell", cmd: "pwsh" },
                                    { label: "CMD", cmd: "cmd" },
                                  ]
                            ).map((preset) => (
                              <Button
                                label={preset.label}
                                size="xs"
                                variant="ghost"
                                active={() => externalTerminal().trim() === preset.cmd}
                                onPress={() => externalTerminal.set(preset.cmd)}
                              />
                            ))}
                          </View>
                        </View>
                      </View>
                    </View>

                    {/* Task Notifications Card */}
                    <View
                      class={`p-4 rounded-[8px] border ${palette().border} ${palette().surface} flex-row items-center justify-between gap-4`}
                    >
                      <View class="flex-col gap-0.5 flex-1">
                        <Text class={`text-[13px] font-semibold ${palette().text}`}>
                          {() => uiText("后台任务通知", "Task completion notices")}
                        </Text>
                        <Text class={`text-[12px] ${palette().textMuted}`}>
                          {() =>
                            uiText(
                              "当推送、拉取或变基等长时间 Git 任务完成或失败时显示提示。",
                              "Show feedback when background Git operations finish or require attention.",
                            )
                          }
                        </Text>
                      </View>
                      <Button
                        label={() =>
                          notificationsEnabled() ? uiText("已开启", "On") : uiText("已关闭", "Off")
                        }
                        size="xs"
                        active={() => notificationsEnabled()}
                        onPress={() => notificationsEnabled.set(!notificationsEnabled())}
                      />
                    </View>

                    {/* Task History Retention Card */}
                    <View
                      class={`p-4 rounded-[8px] border ${palette().border} ${palette().surface} flex-row items-center justify-between gap-4`}
                    >
                      <View class="flex-col gap-0.5 flex-1">
                        <Text class={`text-[13px] font-semibold ${palette().text}`}>
                          {() => uiText("任务历史保留时长", "Task history retention")}
                        </Text>
                        <Text class={`text-[12px] ${palette().textMuted}`}>
                          {() =>
                            uiText(
                              "在本地 SQLite 中保留已完成后台 Git 任务日志的天数。",
                              "How long completed background Git task logs stay in local SQLite.",
                            )
                          }
                        </Text>
                      </View>
                      <View
                        class={`flex-row items-center gap-0.5 p-[2px] rounded-[6px] border ${palette().borderStrong} ${palette().canvas}`}
                      >
                        {[7, 15, 30, 90].map((days) => (
                          <SegmentedOption
                            label={() => uiText(`${days} 天`, `${days}d`)}
                            selected={() => taskRetentionDays() === days}
                            onPress={() => void saveTaskRetentionDays(days)}
                          />
                        ))}
                      </View>
                    </View>
                  </View>
                );
              }

              // 2. Accounts & Credentials
              if (sec === "accounts") {
                return (
                  <View class="flex-col gap-4">
                    <Text class={`text-[16px] font-semibold ${palette().text}`}>
                      {() => t("settings.section.accounts")}
                    </Text>

                    {/* Connected Hosting Accounts Card */}
                    <View
                      class={`p-4 rounded-[8px] border ${palette().border} ${palette().surface} flex-col gap-3`}
                    >
                      <View class="flex-row items-center justify-between">
                        <Text class={`text-[13px] font-semibold ${palette().text}`}>
                          {() =>
                            uiText(
                              `已连接托管账户 (${accounts().length})`,
                              `Connected hosting accounts (${accounts().length})`,
                            )
                          }
                        </Text>
                        <Badge label={() => uiText("系统密钥链加密", "OS Keyring")} tone="neutral" />
                      </View>

                      {accounts().length === 0 ? (
                        <Text class={`text-[12px] ${palette().textMuted}`}>
                          {() =>
                            uiText(
                              "尚未连接 GitHub 或 GitLab 账户。访问令牌仅保存在操作系统安全密钥链中。",
                              "No GitHub or GitLab accounts connected yet. Tokens are stored strictly in your OS keyring.",
                            )
                          }
                        </Text>
                      ) : (
                        <View class="flex-col">
                          {accounts().map((acc, idx) => (
                            <View
                              class={`py-2.5 flex-row items-center justify-between gap-3 ${
                                idx > 0 ? `border-t ${palette().border}` : ""
                              }`}
                            >
                              <View class="flex-row items-center gap-3 flex-1 min-w-0">
                                <View
                                  class={`w-8 h-8 rounded-full items-center justify-center border ${palette().border} ${palette().surfaceRaised}`}
                                >
                                  <Text class={`text-[13px] font-semibold ${palette().textSecondary}`}>
                                    {(acc.login || "?").slice(0, 1).toUpperCase()}
                                  </Text>
                                </View>
                                <View class="flex-col gap-0.5 flex-1 min-w-0">
                                  <View class="flex-row items-center gap-1.5 flex-wrap">
                                    <Text class={`text-[13px] font-semibold ${palette().text}`}>
                                      {acc.displayName || acc.login}
                                    </Text>
                                    <Text class={`text-[12px] font-mono ${palette().textMuted}`}>
                                      @{acc.login} · {acc.host}
                                    </Text>
                                    <Badge label={acc.provider} tone="accent" />
                                    {acc.selected ? (
                                      <Badge label={() => uiText("当前使用", "Active")} tone="success" />
                                    ) : null}
                                  </View>
                                  <Text class={`text-[12px] ${palette().textMuted}`}>
                                    {acc.authKind} · {acc.state}
                                  </Text>
                                </View>
                              </View>
                              <View class="flex-row items-center gap-1.5">
                                <Button
                                  label={() =>
                                    validatingAccountId() === acc.accountId
                                      ? uiText("校验中…", "Checking…")
                                      : uiText("校验", "Validate")
                                  }
                                  size="xs"
                                  variant="ghost"
                                  disabled={() => validatingAccountId() === acc.accountId}
                                  onPress={async () => {
                                    validatingAccountId.set(acc.accountId);
                                    try {
                                      const checked = await GitCrest.validateAccount(acc.accountId);
                                      pushNotice(
                                        "success",
                                        uiText("账户校验通过", "Account validated"),
                                        `${checked.login} (${checked.state})`,
                                      );
                                      await loadAccountsSection();
                                    } catch (err) {
                                      pushNotice(
                                        "error",
                                        uiText("账户校验失败", "Account validation failed"),
                                        formatCoreError(err),
                                      );
                                    } finally {
                                      validatingAccountId.set(null);
                                    }
                                  }}
                                />
                                {!acc.selected ? (
                                  <Button
                                    label={() => uiText("设为当前", "Select")}
                                    size="xs"
                                    onPress={async () => {
                                      try {
                                        await GitCrest.selectAccount(acc.accountId);
                                        await loadAccountsSection();
                                      } catch (err) {
                                        pushNotice(
                                          "error",
                                          uiText("切换账户失败", "Could not select account"),
                                          formatCoreError(err),
                                        );
                                      }
                                    }}
                                  />
                                ) : null}
                                <Button
                                  label={() => uiText("退出", "Sign out")}
                                  size="xs"
                                  variant="danger"
                                  onPress={async () => {
                                    try {
                                      await GitCrest.signOutAccount(acc.accountId);
                                      pushNotice("info", uiText("已退出账户", "Signed out"), acc.login);
                                      await loadAccountsSection();
                                    } catch (err) {
                                      pushNotice(
                                        "error",
                                        uiText("退出账户失败", "Could not sign out"),
                                        formatCoreError(err),
                                      );
                                    }
                                  }}
                                />
                              </View>
                            </View>
                          ))}
                        </View>
                      )}

                      {/* Sign In with PAT */}
                      <View class={`pt-3.5 border-t ${palette().border} flex-col gap-3`}>
                        <View class="flex-row items-center justify-between gap-3">
                          <Text class={`text-[13px] font-semibold ${palette().text}`}>
                            {() => uiText("使用个人访问令牌 (PAT) 登录", "Sign in with Personal Access Token")}
                          </Text>
                          <View
                            class={`flex-row items-center gap-0.5 p-[2px] rounded-[6px] border ${palette().borderStrong} ${palette().canvas}`}
                          >
                            <SegmentedOption
                              label={() => "GitHub"}
                              selected={() => accProvider() === "github"}
                              onPress={() => {
                                accProvider.set("github");
                                accHost.set("github.com");
                              }}
                            />
                            <SegmentedOption
                              label={() => "GitLab"}
                              selected={() => accProvider() === "gitlab"}
                              onPress={() => {
                                accProvider.set("gitlab");
                                accHost.set("gitlab.com");
                              }}
                            />
                          </View>
                        </View>

                        <View class="flex-row items-end gap-2.5">
                          <View class="w-[180px] flex-col gap-1.5">
                            <Text class={`text-[12px] font-medium ${palette().textSecondary}`}>
                              {() => uiText("主机地址", "Host")}
                            </Text>
                            <Input
                              class={`w-full h-[30px] px-2.5 ${palette().inputClass}`}
                              placeholder="github.com"
                              value={accHost()}
                              onChange={({ value }: { value: string }) => accHost.set(value)}
                            />
                          </View>
                          <View class="flex-1 flex-col gap-1.5">
                            <Text class={`text-[12px] font-medium ${palette().textSecondary}`}>
                              {() => uiText("个人访问令牌", "Personal access token")}
                            </Text>
                            <Input
                              class={`w-full h-[30px] px-2.5 ${palette().inputClass}`}
                              placeholder="ghp_… / glpat-…"
                              value={accToken()}
                              onChange={({ value }: { value: string }) => accToken.set(value)}
                            />
                          </View>
                          <Button
                            label={() =>
                              deviceFlowBusy()
                                ? uiText("启动中…", "Starting…")
                                : uiText("浏览器登录 (OAuth)", "Browser OAuth")
                            }
                            size="sm"
                            variant="secondary"
                            disabled={() => deviceFlowBusy() || !accHost().trim()}
                            onPress={() => void startBrowserSignIn()}
                          />
                          <Button
                            label={() => uiText("连接账户", "Sign in")}
                            size="sm"
                            variant="primary"
                            disabled={() => !accHost().trim() || !accToken().trim()}
                            onPress={async () => {
                              try {
                                await GitCrest.signInAccountToken(
                                  accProvider(),
                                  accHost().trim(),
                                  accToken().trim(),
                                );
                                accToken.set("");
                                pushNotice("success", uiText("账户已连接", "Account connected"));
                                await loadAccountsSection();
                              } catch (err) {
                                pushNotice(
                                  "error",
                                  uiText("登录失败", "Sign in failed"),
                                  formatCoreError(err),
                                );
                              }
                            }}
                          />
                        </View>
                        {() => {
                          const flow = deviceFlow();
                          if (!flow) return null;
                          const url = flow.verificationUriComplete || flow.verificationUri;
                          return (
                            <View
                              class={`p-3 rounded-[6px] border ${palette().accentBorder} ${palette().accentSoftBg} flex-col gap-2`}
                            >
                              <View class="flex-row items-center justify-between gap-2">
                                <Text class={`text-[12.5px] font-semibold ${palette().text}`}>
                                  {() =>
                                    uiText(
                                      `等待 ${flow.host} 浏览器授权（状态：${flow.status}）`,
                                      `Waiting for ${flow.host} browser authorization (${flow.status})`,
                                    )
                                  }
                                </Text>
                                <Button
                                  label={() => uiText("取消授权", "Cancel")}
                                  size="xs"
                                  variant="ghost"
                                  onPress={() => void cancelBrowserSignIn()}
                                />
                              </View>
                              <View class="flex-row items-center gap-2 flex-wrap">
                                <Text class={`text-[12px] ${palette().textSecondary}`}>
                                  {() => uiText("验证码：", "User code:")}
                                </Text>
                                <Text class={`text-[13px] font-mono font-semibold ${palette().accentStrongText}`}>
                                  {flow.userCode}
                                </Text>
                                <Button
                                  label={() => uiText("复制验证码", "Copy code")}
                                  size="xs"
                                  onPress={() => {
                                    GitCrest.copyToClipboard(flow.userCode);
                                    pushNotice("info", uiText("已复制验证码", "Copied code"), flow.userCode);
                                  }}
                                />
                                {url ? (
                                  <Button
                                    label={() => uiText("重新打开授权页", "Open browser")}
                                    size="xs"
                                    variant="primary"
                                    onPress={() => GitCrest.openExternalUrl(url)}
                                  />
                                ) : null}
                              </View>
                            </View>
                          );
                        }}
                      </View>
                    </View>

                    {/* Host HTTPS Keyring Credentials Card */}
                    <View
                      class={`p-4 rounded-[8px] border ${palette().border} ${palette().surface} flex-col gap-3`}
                    >
                      <View class="flex-row items-center justify-between gap-2">
                        <View class="flex-col gap-0.5">
                          <Text class={`text-[13px] font-semibold ${palette().text}`}>
                            {() => uiText("主机 HTTPS 凭据（系统密钥链）", "Host HTTPS credentials (OS keyring)")}
                          </Text>
                          <Text class={`text-[12px] ${palette().textMuted}`}>
                            {() => uiText("用于克隆、拉取与推送 HTTPS 远程仓库时的自动认证。", "Used automatically by Git for HTTPS clone, fetch, pull, and push.")}
                          </Text>
                        </View>
                        <View class="flex-row items-center gap-2">
                          <Button
                            label={() => uiText("检查主机", "Check host")}
                            size="xs"
                            variant="ghost"
                            disabled={() => !credHost().trim()}
                            onPress={async () => {
                              try {
                                credStatus.set(await GitCrest.getCredentialStatus(credHost().trim()));
                              } catch (err) {
                                pushNotice("error", formatCoreError(err));
                              }
                            }}
                          />
                          {credStatus() ? (
                            <Badge
                              label={
                                credStatus()!.isConfigured
                                  ? uiText(`已保存 (${credStatus()!.username})`, `Stored (${credStatus()!.username})`)
                                  : uiText("未保存", "Not stored")
                              }
                              tone={credStatus()!.isConfigured ? "success" : "neutral"}
                            />
                          ) : null}
                        </View>
                      </View>

                      <View class="flex-row items-end gap-2">
                        <View class="w-[155px] flex-col gap-1.5">
                          <Text class={`text-[12px] font-medium ${palette().textSecondary}`}>
                            {() => uiText("主机", "Host")}
                          </Text>
                          <Input
                            class={`w-full h-[30px] px-2.5 ${palette().inputClass}`}
                            placeholder="github.com"
                            value={credHost()}
                            onChange={({ value }: { value: string }) => credHost.set(value)}
                          />
                        </View>
                        <View class="w-[130px] flex-col gap-1.5">
                          <Text class={`text-[12px] font-medium ${palette().textSecondary}`}>
                            {() => uiText("用户名", "Username")}
                          </Text>
                          <Input
                            class={`w-full h-[30px] px-2.5 ${palette().inputClass}`}
                            placeholder="git"
                            value={credUser()}
                            onChange={({ value }: { value: string }) => credUser.set(value)}
                          />
                        </View>
                        <View class="flex-1 flex-col gap-1.5">
                          <Text class={`text-[12px] font-medium ${palette().textSecondary}`}>
                            {() => uiText("令牌 / 密码", "Token / Password")}
                          </Text>
                          <Input
                            class={`w-full h-[30px] px-2.5 ${palette().inputClass}`}
                            placeholder={uiText("输入密码或 PAT", "Token or password")}
                            value={credToken()}
                            onChange={({ value }: { value: string }) => credToken.set(value)}
                          />
                        </View>
                        <Button
                          label={() => uiText("保存", "Save")}
                          size="sm"
                          variant="primary"
                          disabled={() => !credHost().trim() || !credUser().trim() || !credToken().trim()}
                          onPress={async () => {
                            try {
                              const st = await GitCrest.setCredential(
                                credHost().trim(),
                                credUser().trim(),
                                credToken().trim(),
                              );
                              credStatus.set(st);
                              credToken.set("");
                              pushNotice("success", uiText("已保存密钥链凭据", "Saved keyring credential"), st.host);
                            } catch (err) {
                              pushNotice(
                                "error",
                                uiText("保存凭据失败", "Save credential failed"),
                                formatCoreError(err),
                              );
                            }
                          }}
                        />
                        <Button
                          label={() => uiText("删除", "Delete")}
                          size="sm"
                          variant="danger"
                          onPress={async () => {
                            try {
                              await GitCrest.deleteCredential(credHost().trim());
                              credStatus.set(await GitCrest.getCredentialStatus(credHost().trim()));
                              pushNotice("info", uiText("已删除凭据", "Deleted credential"), credHost().trim());
                            } catch (err) {
                              pushNotice(
                                "error",
                                uiText("删除凭据失败", "Delete failed"),
                                formatCoreError(err),
                              );
                            }
                          }}
                        />
                      </View>
                    </View>
                  </View>
                );
              }

              // 3. Appearance (Full Electron-parity 10-Theme Gallery, Custom Theme Editor, Style & Typography)
              if (sec === "appearance") {
                return <AppearanceSection />;
              }

              // 4. Languages (Native Rust Tree-sitter Syntax Highlighting)
              if (sec === "languages") {
                return (
                  <View class="flex-col gap-4">
                    <Text class={`text-[16px] font-semibold ${palette().text}`}>
                      {() => t("settings.section.languages")}
                    </Text>

                    <View
                      class={`p-4 rounded-[8px] border ${palette().border} ${palette().surface} flex-col gap-3`}
                    >
                      <View class="flex-row items-center justify-between gap-3">
                        <View class="flex-col gap-0.5 flex-1">
                          <Text class={`text-[13px] font-semibold ${palette().text}`}>
                            {() => uiText("内置原生语法高亮引擎 (gitcrest-syntax)", "Built-in native syntax highlighting (gitcrest-syntax)")}
                          </Text>
                          <Text class={`text-[12px] ${palette().textMuted}`}>
                            {() =>
                              uiText(
                                "基于 Rust Tree-sitter 零开销解析，为差异视图与代码大纲提供离线高亮支持。",
                                "Powered by native Rust Tree-sitter grammars for offline diff highlighting and AST outline.",
                              )
                            }
                          </Text>
                        </View>
                        <Badge label={() => uiText("Tree-sitter 原生", "Tree-sitter Native")} tone="success" />
                      </View>

                      {/* Balanced 2-Column Language Grid (flush left & right edges) */}
                      <View class="flex-col gap-2 pt-1">
                        {Array.from(
                          { length: Math.ceil(BUILTIN_LANGUAGES.length / 2) },
                          (_, rowIdx) => BUILTIN_LANGUAGES.slice(rowIdx * 2, rowIdx * 2 + 2),
                        ).map((pair) => (
                          <View class="flex-row gap-2.5">
                            {pair.map((lang) => (
                              <View
                                class={`flex-1 px-3.5 py-2.5 rounded-[6px] border ${palette().border} ${palette().surfaceSoft} flex-row items-center justify-between gap-2`}
                              >
                                <View class="flex-col gap-0.5">
                                  <Text class={`text-[13px] font-medium ${palette().text}`}>
                                    {lang.name}
                                  </Text>
                                  <Text class={`text-[12px] font-mono ${palette().textMuted}`}>
                                    {lang.exts}
                                  </Text>
                                </View>
                                <View
                                  style={{ backgroundColor: palette().hex.green }}
                                  class="w-[7px] h-[7px] rounded-full"
                                />
                              </View>
                            ))}
                          </View>
                        ))}
                      </View>
                    </View>
                  </View>
                );
              }

              // 5. Shortcuts (Exact Electron 5-Group Layout + Live Search)
              if (sec === "shortcuts") {
                return (
                  <View class="flex-col gap-4">
                    <View class="flex-row items-center justify-between gap-3">
                      <Text class={`text-[16px] font-semibold ${palette().text}`}>
                        {() => t("settings.section.shortcuts")}
                      </Text>
                      <Button
                        label={() => t("settings.restoreDefaults")}
                        size="xs"
                        variant="ghost"
                        onPress={() => {
                          resetShortcutBindings();
                          pushNotice("info", uiText("已恢复默认快捷键", "Restored default shortcuts"));
                        }}
                      />
                    </View>

                    <View
                      class={`p-5 rounded-[8px] border ${palette().border} ${palette().surface} flex-col gap-4`}
                    >
                      <View class="flex-row items-center justify-between gap-4">
                        <Text class={`text-[12px] flex-1 ${palette().textMuted}`}>
                          {() => t("settings.shortcutsHelp")}
                        </Text>

                        {/* Search Shortcuts Input (magnifying glass integrated inside input border) */}
                        <View
                          class={`flex-row items-center gap-2 w-[260px] h-[30px] px-2.5 rounded-[5px] border ${palette().borderStrong} ${palette().canvas}`}
                        >
                          <Icon name="search" size={14} tone="muted" />
                          <Input
                            class={`flex-1 bg-transparent text-[13px] ${palette().text} placeholder:text-[#8693a2]`}
                            placeholder={t("settings.searchShortcuts")}
                            value={shortcutQuery()}
                            onChange={({ value }: { value: string }) => shortcutQuery.set(value)}
                          />
                        </View>
                      </View>

                      {/* 5 Categorized Shortcut Groups */}
                      {() => {
                        const groups = matchingShortcutGroups();
                        if (groups.length === 0) {
                          return (
                            <Text class={`text-[13px] py-4 ${palette().textMuted}`}>
                              {() => t("settings.noShortcuts")}
                            </Text>
                          );
                        }
                        return (
                          <View class="flex-col gap-4">
                            {groups.map((group, idx) => (
                              <View
                                class={`flex-col gap-1.5 ${
                                  idx > 0 ? `pt-3.5 border-t ${palette().border}` : ""
                                }`}
                              >
                                <Text class={`text-[12px] font-semibold px-2.5 ${palette().textSecondary}`}>
                                  {() => t(`settings.shortcutGroup.${group.id}` as MessageKey)}
                                </Text>
                                <View class="flex-col gap-0.5">
                                  {group.actions.map((id) => {
                                    const item = actionById.get(id);
                                    return (
                                      <ShortcutRecorder
                                        action={id}
                                        label={item ? t(item.labelKey) : id}
                                      />
                                    );
                                  })}
                                </View>
                              </View>
                            ))}
                          </View>
                        );
                      }}
                    </View>
                  </View>
                );
              }

              // 6. AI Assistant Providers (Aligned with Electron `AiProvidersSection.tsx`)
              if (sec === "ai") {
                const cfg = aiSettings();
                const activeProvider = cfg?.providers.find((p) => p.id === cfg.activeProviderId);

                return (
                  <View class="flex-col gap-4">
                    <Text class={`text-[16px] font-semibold ${palette().text}`}>
                      {() => t("settings.section.ai")}
                    </Text>

                    <Text class={`text-[12px] ${palette().textMuted}`}>
                      {() => t("aip.notice")}
                    </Text>

                    {/* Active Provider Summary Card */}
                    <View
                      class={`p-4 rounded-[8px] border ${palette().border} ${palette().surface} flex-row items-center justify-between gap-4`}
                    >
                      <View class="flex-col gap-0.5 flex-1">
                        <Text class={`text-[13px] font-semibold ${palette().text}`}>
                          {() => t("aip.active")}
                        </Text>
                        <Text class={`text-[12px] ${palette().textMuted}`}>
                          {() => t("aip.activeHelp")}
                        </Text>
                      </View>
                      <Badge
                        label={() =>
                          activeProvider
                            ? `${activeProvider.name} (${activeProvider.model})`
                            : uiText("未启用", "Off")
                        }
                        tone={activeProvider ? "success" : "neutral"}
                      />
                    </View>

                    {/* Configured Providers Card */}
                    <View
                      class={`p-4 rounded-[8px] border ${palette().border} ${palette().surface} flex-col gap-3`}
                    >
                      <Text class={`text-[13px] font-semibold ${palette().text}`}>
                        {() =>
                          uiText(
                            `已配置服务商 (${cfg?.providers.length ?? 0})`,
                            `Configured providers (${cfg?.providers.length ?? 0})`,
                          )
                        }
                      </Text>

                      {cfg?.providers.length ? (
                        <View class="flex-col gap-2">
                          {cfg.providers.map((p) => {
                            const isActive = cfg.activeProviderId === p.id;
                            return (
                              <View
                                class={`p-3 rounded-[6px] border ${
                                  isActive ? palette().accentBorder : palette().border
                                } ${palette().surfaceSoft} flex-row items-center justify-between gap-3`}
                              >
                                <View class="flex-col gap-1 flex-1 min-w-0">
                                  <View class="flex-row items-center gap-1.5 flex-wrap">
                                    <Text class={`text-[13px] font-semibold ${palette().text}`}>
                                      {p.name}
                                    </Text>
                                    <Badge label={p.model} tone="accent" />
                                    {isActive ? (
                                      <Badge label={() => uiText("当前使用", "Active")} tone="success" />
                                    ) : null}
                                    {p.isLocal ? (
                                      <Badge label={() => uiText("本地", "Local")} tone="neutral" />
                                    ) : null}
                                  </View>
                                  <Text class={`text-[12px] font-mono truncate ${palette().textMuted}`}>
                                    {p.baseUrl} · {p.apiFormat} ·{" "}
                                    {p.hasApiKey
                                      ? uiText("已保存 API 密钥", "API key saved")
                                      : uiText("无密钥", "no key")}
                                  </Text>
                                </View>
                                <View class="flex-row items-center gap-1.5">
                                  <Button
                                    label={() => uiText("测试", "Test")}
                                    size="xs"
                                    variant="ghost"
                                    disabled={() => aiTesting()}
                                    onPress={() =>
                                      void runAiProviderTest({
                                        id: p.id,
                                        name: p.name,
                                        apiFormat: p.apiFormat,
                                        baseUrl: p.baseUrl,
                                        model: p.model,
                                        maxOutputTokens: p.maxOutputTokens || undefined,
                                      })
                                    }
                                  />
                                  <Button
                                    label={() => uiText("编辑", "Edit")}
                                    size="xs"
                                    variant="ghost"
                                    active={() => aiEditingId() === p.id}
                                    onPress={() => {
                                      aiEditingId.set(p.id);
                                      aiName.set(p.name);
                                      aiFormat.set(
                                        p.apiFormat === "anthropicMessages"
                                          ? "anthropicMessages"
                                          : p.apiFormat === "openAiResponses"
                                            ? "openAiResponses"
                                            : "openAiChatCompletions",
                                      );
                                      aiBaseUrl.set(p.baseUrl);
                                      aiModel.set(p.model);
                                      aiApiKey.set("");
                                      aiTestResult.set(null);
                                    }}
                                  />
                                  {isActive ? (
                                    <Button
                                      label={() => uiText("停用", "Turn off")}
                                      size="xs"
                                      variant="ghost"
                                      onPress={async () => {
                                        try {
                                          const next = await GitCrest.setAiSettingsJson(
                                            "",
                                            JSON.stringify(cfg.providers),
                                          );
                                          aiSettings.set(next);
                                          void refreshAiConfigured();
                                          pushNotice("info", uiText("已暂停 AI 助手", "AI assistance turned off"));
                                        } catch (err) {
                                          pushNotice("error", formatCoreError(err));
                                        }
                                      }}
                                    />
                                  ) : (
                                    <Button
                                      label={() => uiText("设为当前", "Set active")}
                                      size="xs"
                                      onPress={async () => {
                                        try {
                                          const next = await GitCrest.setAiSettingsJson(
                                            p.id,
                                            JSON.stringify(cfg.providers),
                                          );
                                          aiSettings.set(next);
                                          void refreshAiConfigured();
                                          pushNotice("success", uiText("已切换当前 AI 服务商", "Active AI provider updated"), p.name);
                                        } catch (err) {
                                          pushNotice("error", formatCoreError(err));
                                        }
                                      }}
                                    />
                                  )}
                                  <Button
                                    label={() => uiText("移除", "Remove")}
                                    size="xs"
                                    variant="danger"
                                    onPress={async () => {
                                      try {
                                        const remaining = cfg.providers.filter((item) => item.id !== p.id);
                                        const nextActive =
                                          cfg.activeProviderId === p.id
                                            ? (remaining[0]?.id ?? "")
                                            : cfg.activeProviderId;
                                        const next = await GitCrest.setAiSettingsJson(
                                          nextActive,
                                          JSON.stringify(remaining),
                                        );
                                        if (aiEditingId() === p.id) resetAiForm();
                                        aiSettings.set(next);
                                        void refreshAiConfigured();
                                        pushNotice("info", uiText("已移除 AI 服务商", "Removed AI provider"), p.name);
                                      } catch (err) {
                                        pushNotice("error", formatCoreError(err));
                                      }
                                    }}
                                  />
                                </View>
                              </View>
                            );
                          })}
                        </View>
                      ) : (
                        <Text class={`text-[12px] ${palette().textMuted}`}>
                          {() =>
                            uiText(
                              "尚未配置 AI 服务商。未配置时，冲突解决器将自动使用内置 Rust 三方智能合并。",
                              "No AI provider configured. Conflict Resolver will automatically use local Rust 3-way Smart Merge.",
                            )
                          }
                        </Text>
                      )}

                      {/* Add Provider Form */}
                      <View class={`pt-3.5 border-t ${palette().border} flex-col gap-3`}>
                        <View class="flex-row items-center justify-between gap-3">
                          <Text class={`text-[13px] font-semibold ${palette().text}`}>
                            {() =>
                              aiEditingId()
                                ? uiText("编辑 AI 服务商", "Edit AI provider")
                                : t("aip.add")
                            }
                          </Text>
                          <View
                            class={`flex-row items-center gap-0.5 p-[2px] rounded-[6px] border ${palette().borderStrong} ${palette().canvas}`}
                          >
                            <SegmentedOption
                              label={() => "OpenAI Chat"}
                              selected={() => aiFormat() === "openAiChatCompletions"}
                              onPress={() => aiFormat.set("openAiChatCompletions")}
                            />
                            <SegmentedOption
                              label={() => "OpenAI Responses"}
                              selected={() => aiFormat() === "openAiResponses"}
                              onPress={() => aiFormat.set("openAiResponses")}
                            />
                            <SegmentedOption
                              label={() => "Anthropic"}
                              selected={() => aiFormat() === "anthropicMessages"}
                              onPress={() => aiFormat.set("anthropicMessages")}
                            />
                          </View>
                        </View>

                        <View class="flex-row items-end gap-3">
                          <View class="flex-1 flex-col gap-1.5">
                            <Text class={`text-[12px] font-medium ${palette().textSecondary}`}>
                              {() => uiText("服务商名称", "Provider name")}
                            </Text>
                            <Input
                              class={`w-full h-[30px] px-2.5 ${palette().inputClass}`}
                              placeholder={uiText("例如：OpenAI / 本地 Ollama", "e.g. OpenAI / Local Ollama")}
                              value={aiName()}
                              onChange={({ value }: { value: string }) => aiName.set(value)}
                            />
                          </View>
                          <View class="flex-1 flex-col gap-1.5">
                            <Text class={`text-[12px] font-medium ${palette().textSecondary}`}>
                              {() => uiText("模型名称", "Model")}
                            </Text>
                            <Input
                              class={`w-full h-[30px] px-2.5 ${palette().inputClass}`}
                              placeholder="gpt-4o-mini"
                              value={aiModel()}
                              onChange={({ value }: { value: string }) => aiModel.set(value)}
                            />
                          </View>
                        </View>

                        <View class="flex-row items-end gap-3">
                          <View class="flex-1 flex-col gap-1.5">
                            <Text class={`text-[12px] font-medium ${palette().textSecondary}`}>
                              Base URL
                            </Text>
                            <Input
                              class={`w-full h-[30px] px-2.5 ${palette().inputClass}`}
                              placeholder="http://127.0.0.1:11434/v1"
                              value={aiBaseUrl()}
                              onChange={({ value }: { value: string }) => aiBaseUrl.set(value)}
                            />
                          </View>
                          <View class="flex-1 flex-col gap-1.5">
                            <Text class={`text-[12px] font-medium ${palette().textSecondary}`}>
                              {() => uiText("API 密钥（本地 Ollama 可留空）", "API Key (optional for localhost)")}
                            </Text>
                            <Input
                              class={`w-full h-[30px] px-2.5 ${palette().inputClass}`}
                              placeholder="sk-…"
                              value={aiApiKey()}
                              onChange={({ value }: { value: string }) => aiApiKey.set(value)}
                            />
                          </View>
                          <Button
                            label={() =>
                              aiTesting()
                                ? uiText("测试中…", "Testing…")
                                : uiText("测试连接", "Test")
                            }
                            size="sm"
                            variant="secondary"
                            disabled={() =>
                              aiTesting() || !aiName().trim() || !aiBaseUrl().trim() || !aiModel().trim()
                            }
                            onPress={() =>
                              void runAiProviderTest({
                                id: aiEditingId() || `test-${Date.now()}`,
                                name: aiName().trim(),
                                apiFormat: aiFormat(),
                                baseUrl: aiBaseUrl().trim(),
                                model: aiModel().trim(),
                                apiKey: aiApiKey().trim() || undefined,
                              })
                            }
                          />
                          {() =>
                            aiEditingId() ? (
                              <Button
                                label={() => uiText("取消", "Cancel")}
                                size="sm"
                                variant="ghost"
                                onPress={resetAiForm}
                              />
                            ) : null
                          }
                          <Button
                            label={() =>
                              aiEditingId()
                                ? uiText("保存修改", "Save changes")
                                : uiText("添加并启用", "Add & activate")
                            }
                            size="sm"
                            variant="primary"
                            disabled={() => !aiName().trim() || !aiBaseUrl().trim() || !aiModel().trim()}
                            onPress={async () => {
                              try {
                                const editId = aiEditingId();
                                const id = editId || `provider-${Date.now()}`;
                                const existing = cfg?.providers ?? [];
                                const entry = {
                                  id,
                                  name: aiName().trim(),
                                  apiFormat: aiFormat(),
                                  baseUrl: aiBaseUrl().trim(),
                                  model: aiModel().trim(),
                                  apiKey: aiApiKey().trim() || undefined,
                                };
                                const payload = editId
                                  ? existing.map((p) =>
                                      p.id === editId
                                        ? entry
                                        : {
                                            id: p.id,
                                            name: p.name,
                                            apiFormat: p.apiFormat,
                                            baseUrl: p.baseUrl,
                                            model: p.model,
                                            maxOutputTokens: p.maxOutputTokens || undefined,
                                          },
                                    )
                                  : [
                                      ...existing.map((p) => ({
                                        id: p.id,
                                        name: p.name,
                                        apiFormat: p.apiFormat,
                                        baseUrl: p.baseUrl,
                                        model: p.model,
                                        maxOutputTokens: p.maxOutputTokens || undefined,
                                      })),
                                      entry,
                                    ];
                                const activeId = editId ? cfg?.activeProviderId || id : id;
                                const saved = await GitCrest.setAiSettingsJson(
                                  activeId,
                                  JSON.stringify(payload),
                                );
                                aiSettings.set(saved);
                                void refreshAiConfigured();
                                resetAiForm();
                                pushNotice("success", uiText("已保存 AI 服务商", "Saved AI provider"));
                              } catch (err) {
                                pushNotice(
                                  "error",
                                  uiText("保存 AI 服务商失败", "Failed to save AI provider"),
                                  formatCoreError(err),
                                );
                              }
                            }}
                          />
                        </View>
                        {() => {
                          const res = aiTestResult();
                          if (!res) return null;
                          return (
                            <Text
                              class={`text-[12px] ${
                                res.ok ? palette().successText : palette().dangerText
                              }`}
                            >
                              {res.text}
                            </Text>
                          );
                        }}
                      </View>
                    </View>
                  </View>
                );
              }

              // 7. Automations & Pipelines
              if (sec === "automations") {
                return (
                  <View class="flex-col gap-4">
                    <Text class={`text-[16px] font-semibold ${palette().text}`}>
                      {() => t("settings.section.automations")}
                    </Text>
                    <AutomationsPanel />
                  </View>
                );
              }

              // 8. Updates
              return (
                <View class="flex-col gap-4">
                  <Text class={`text-[16px] font-semibold ${palette().text}`}>
                    {() => t("settings.section.updates")}
                  </Text>

                  <View
                    class={`p-4 rounded-[8px] border ${palette().border} ${palette().surface} flex-col gap-3.5`}
                  >
                    <View class="flex-row items-center justify-between gap-3">
                      <View class="flex-col gap-0.5">
                        <Text class={`text-[14px] font-semibold ${palette().text}`}>
                          GitCrest Desktop
                        </Text>
                        <Text class={`text-[12px] ${palette().textMuted}`}>
                          {() =>
                            `v${updateStatus().currentVersion} · ${updateStatus().platform} · NSH + GPUI`
                          }
                        </Text>
                      </View>
                      {() => {
                        const st = updateStatus();
                        const tone =
                          st.state === "available"
                            ? "warning"
                            : st.state === "error"
                              ? "danger"
                              : "success";
                        const label =
                          st.state === "available"
                            ? uiText(`发现 v${st.latestVersion}`, `v${st.latestVersion} available`)
                            : st.state === "error"
                              ? uiText("检查失败", "Check failed")
                              : uiText("已是最新", "Up to date");
                        return <Badge label={label} tone={tone} />;
                      }}
                    </View>

                    <Text class={`text-[12px] ${palette().textMuted}`}>
                      {() =>
                        uiText(
                          "安装包与更新清单均采用 Ed25519 签名校验。",
                          "Release manifests are verified with Ed25519 signatures.",
                        )
                      }
                    </Text>

                    {() => {
                      const msg = updateStatus().message;
                      return msg ? (
                        <Text class={`text-[12px] ${palette().textSecondary}`}>{msg}</Text>
                      ) : null;
                    }}

                    <View class="flex-row items-center gap-2 pt-1">
                      <Button
                        label={() =>
                          checkingUpdates()
                            ? uiText("检查中…", "Checking…")
                            : uiText("检查更新", "Check for updates")
                        }
                        size="sm"
                        variant="secondary"
                        disabled={() => checkingUpdates()}
                        onPress={() => void runUpdateCheck()}
                      />
                      {() =>
                        updateStatus().state === "available" ? (
                          <Button
                            label={() => uiText("打开发布页", "Open release page")}
                            variant="primary"
                            size="sm"
                            onPress={() => GitCrest.openExternalUrl(updateStatus().releaseUrl)}
                          />
                        ) : null
                      }
                    </View>
                  </View>
                </View>
              );
            }}
            </View>
          </View>
        </Scroll>
      </View>
    </View>
  );
}
