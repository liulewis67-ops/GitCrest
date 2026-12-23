// Full SettingsPage:
// 1. Appearance & Workspace (Theme, Locale, Zoom, Diff Defaults, Task Retention)
// 2. Keyboard Shortcuts (ShortcutRecorder + Conflict Validation + Reset Defaults)
// 3. Git Identity & Commit Signing (Global & Repo Identity + GPG/SSH Signing Config & Live Test)
// 4. Accounts & Credentials (Hosting PAT Accounts + HTTPS Keyring Credentials)
// 5. AI Assistant (OpenAI / Anthropic / Local Ollama Providers)
// 6. Automations & Pipelines (Rules CRUD + Runs + 120Hz NativeLogConsole)
// 7. External Tools, Languages & Updates (Editor/Terminal, Built-in gitcrest-syntax 9 Languages, Version)

import { effect, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import {
  GitCrest,
  type AccountItemDto,
  type AiSettingsDto,
  type CredentialStatusDto,
  type IdentityDto,
  type SigningDto,
  type SigningTestDto,
} from "../../api/native";
import { Badge, Button, ShortcutRecorder } from "../../components";
import { formatCoreError, localeSignal, setLocale, t, uiText } from "../../domain/i18n";
import { shortcutActions } from "../../domain/shortcuts";
import {
  activeRepository,
  adjustZoom,
  collapseUnchanged,
  diffLayout,
  externalEditor,
  externalTerminal,
  fullFileDiffMode,
  ignoreWhitespace,
  pushNotice,
  refreshAiConfigured,
  resetShortcutBindings,
  resetZoom,
  setActivePage,
  setDiffLayout,
  setThemeMode,
  taskRetentionDays,
  themeMode,
  toggleCollapseUnchanged,
  toggleFullFileDiffMode,
  toggleIgnoreWhitespace,
  zoomFactor,
} from "../../stores";
import { palette } from "../../theme/tokens";
import { AutomationsPanel } from "../pipelines/AutomationsPanel";

type SettingsSection =
  | "appearance"
  | "shortcuts"
  | "identity"
  | "accounts"
  | "ai"
  | "automations"
  | "tools";

const BUILTIN_LANGUAGES = [
  "Rust (.rs)",
  "TypeScript / TSX (.ts/.tsx)",
  "JavaScript / JSX (.js/.jsx)",
  "Python (.py)",
  "Go (.go)",
  "JSON (.json)",
  "CSS (.css)",
  "HTML (.html)",
  "TOML (.toml)",
  "Markdown (.md)",
];

export function SettingsPage() {
  const section = signal<SettingsSection>("appearance");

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
  const credHost = signal("github.com");
  const credUser = signal("");
  const credToken = signal("");
  const credStatus = signal<CredentialStatusDto | null>(null);

  // AI Settings state
  const aiSettings = signal<AiSettingsDto | null>(null);
  const aiName = signal("");
  const aiFormat = signal<"openAiChatCompletions" | "openAiResponses" | "anthropicMessages">(
    "openAiChatCompletions",
  );
  const aiBaseUrl = signal("https://api.openai.com/v1");
  const aiModel = signal("gpt-4o-mini");
  const aiApiKey = signal("");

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
      pushNotice("error", "Could not load accounts", formatCoreError(err));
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
      pushNotice("error", "Could not load AI settings", formatCoreError(err));
    }
  }

  effect(() => {
    const sec = section();
    queueMicrotask(() => {
      if (sec === "identity") void loadIdentitySection();
      if (sec === "accounts") void loadAccountsSection();
      if (sec === "ai") void loadAiSection();
    });
  });

  const navItems: Array<{ id: SettingsSection; zh: string; en: string }> = [
    { id: "appearance", zh: "外观与差异", en: "Appearance & Diff" },
    { id: "shortcuts", zh: "快捷键", en: "Keyboard Shortcuts" },
    { id: "identity", zh: "Git 身份与签名", en: "Git Identity & Signing" },
    { id: "accounts", zh: "账号与凭据", en: "Accounts & Credentials" },
    { id: "ai", zh: "AI 助手", en: "AI Assistant" },
    { id: "automations", zh: "自动化与流水线", en: "Automations & Pipelines" },
    { id: "tools", zh: "工具、语言与更新", en: "Tools, Languages & Updates" },
  ];

  const updateStatus = signal<ReturnType<typeof GitCrest.getUpdateStatus>>(GitCrest.getUpdateStatus());
  const checkingUpdates = signal(false);

  async function runUpdateCheck() {
    checkingUpdates.set(true);
    try {
      const next = await GitCrest.checkForUpdates("");
      updateStatus.set(next);
      if (next.state === "available") {
        pushNotice("info", "Update available", next.message);
      } else if (next.state === "error") {
        pushNotice("error", "Update check failed", next.message);
      } else {
        pushNotice("success", "Up to date", next.message);
      }
    } catch (err) {
      pushNotice("error", "Update check failed", formatCoreError(err));
    } finally {
      checkingUpdates.set(false);
    }
  }

  return (
    <View class="flex-1 flex-row min-h-0 min-w-0">
      {/* Left Settings Navigation Rail */}
      <View
        class={`w-[230px] flex-col border-r ${palette().border} ${palette().surface} min-h-0`
        }
      >
        <View
          class={`h-[44px] flex-row items-center justify-between px-3 border-b ${palette().border}`}
        >
          <Text class={`text-[13px] font-semibold ${palette().text}`}>
            {() => t("titlebar.settings")}
          </Text>
          <Button
            label={() => uiText("← 返回", "← Back")}
            size="xs"
            variant="ghost"
            onPress={() => setActivePage(activeRepository() ? "workspace" : "welcome")}
          />
        </View>
        <View class="flex-col p-2 gap-0.5">
          {navItems.map((item) => (
            <View
              onPress={() => section.set(item.id)}
              class={`px-3 py-2 rounded-[5px] cursor-pointer flex-row items-center justify-between ${
                section() === item.id ? palette().accentSoftBg : palette().hoverSoft
              }`}
            >
              <Text
                class={`text-[13px] ${
                  section() === item.id
                    ? `font-semibold ${palette().text}`
                    : `font-medium ${palette().textSecondary}`
                }`}
              >
                {() => uiText(item.zh, item.en)}
              </Text>
            </View>
          ))}
        </View>
      </View>

      {/* Right Settings Content */}
      <Scroll class="flex-1 min-h-0">
        <View class="max-w-[780px] p-6 flex-col gap-5">
          {() => {
            const sec = section();

            // 1. Appearance, Diff Defaults, Zoom & Task Retention
            if (sec === "appearance") {
              return (
                <View class="flex-col gap-4">
                  <Text class={`text-[16px] font-semibold ${palette().text}`}>
                    {() => uiText("外观与工作区默认设置", "Appearance & Workspace Defaults")}
                  </Text>

                  <View class={`p-4 rounded-[8px] border ${palette().border} ${palette().surface} flex-col gap-3.5`}>
                    <View class="flex-row items-center justify-between gap-4">
                      <View class="flex-col gap-0.5 flex-1">
                        <Text class={`text-[13px] font-medium ${palette().text}`}>
                          {() => t("titlebar.theme")}
                        </Text>
                        <Text class={`text-[12px] ${palette().textMuted}`}>
                          {() =>
                            uiText(
                              "同步主窗口、差异窗口和冲突解决窗口的原生外观",
                              "Synchronizes native GPUI chrome across Main, Diff, and Conflict windows",
                            )
                          }
                        </Text>
                      </View>
                      <View
                        class={`flex-row items-center gap-0.5 p-[2px] rounded-[6px] border ${palette().border} ${palette().canvas}`}
                      >
                        <View
                          onPress={() => setThemeMode("dark")}
                          class={`px-3 h-[26px] items-center justify-center rounded-[4px] cursor-pointer ${
                            themeMode() === "dark"
                              ? `${palette().surfaceRaised} border ${palette().border}`
                              : palette().hoverSoft
                          }`}
                        >
                          <Text
                            class={`text-[12px] ${
                              themeMode() === "dark" ? `font-semibold ${palette().text}` : palette().textMuted
                            }`}
                          >
                            {() => t("theme.dark")}
                          </Text>
                        </View>
                        <View
                          onPress={() => setThemeMode("light")}
                          class={`px-3 h-[26px] items-center justify-center rounded-[4px] cursor-pointer ${
                            themeMode() === "light"
                              ? `${palette().surfaceRaised} border ${palette().border}`
                              : palette().hoverSoft
                          }`}
                        >
                          <Text
                            class={`text-[12px] ${
                              themeMode() === "light" ? `font-semibold ${palette().text}` : palette().textMuted
                            }`}
                          >
                            {() => t("theme.light")}
                          </Text>
                        </View>
                      </View>
                    </View>

                    <View class={`border-t ${palette().border} pt-3.5 flex-row items-center justify-between gap-4`}>
                      <Text class={`text-[13px] font-medium ${palette().text}`}>
                        {() => t("language.label")}
                      </Text>
                      <View
                        class={`flex-row items-center gap-0.5 p-[2px] rounded-[6px] border ${palette().border} ${palette().canvas}`}
                      >
                        <View
                          onPress={() => setLocale("zh")}
                          class={`px-3 h-[26px] items-center justify-center rounded-[4px] cursor-pointer ${
                            localeSignal() === "zh"
                              ? `${palette().surfaceRaised} border ${palette().border}`
                              : palette().hoverSoft
                          }`}
                        >
                          <Text
                            class={`text-[12px] ${
                              localeSignal() === "zh" ? `font-semibold ${palette().text}` : palette().textMuted
                            }`}
                          >
                            简体中文
                          </Text>
                        </View>
                        <View
                          onPress={() => setLocale("en")}
                          class={`px-3 h-[26px] items-center justify-center rounded-[4px] cursor-pointer ${
                            localeSignal() === "en"
                              ? `${palette().surfaceRaised} border ${palette().border}`
                              : palette().hoverSoft
                          }`}
                        >
                          <Text
                            class={`text-[12px] ${
                              localeSignal() === "en" ? `font-semibold ${palette().text}` : palette().textMuted
                            }`}
                          >
                            English
                          </Text>
                        </View>
                      </View>
                    </View>

                    <View class={`border-t ${palette().border} pt-3.5 flex-row items-center justify-between gap-4`}>
                      <Text class={`text-[13px] font-medium ${palette().text}`}>
                        {() =>
                          uiText(
                            `界面缩放 (${Math.round(zoomFactor() * 100)}%)`,
                            `Interface Zoom (${Math.round(zoomFactor() * 100)}%)`,
                          )
                        }
                      </Text>
                      <View class="flex-row items-center gap-1.5">
                        <Button label="−" size="xs" onPress={() => adjustZoom(-0.1)} />
                        <Button label={() => uiText("重置", "Reset")} size="xs" variant="ghost" onPress={resetZoom} />
                        <Button label="+" size="xs" onPress={() => adjustZoom(0.1)} />
                      </View>
                    </View>
                  </View>

                  <View class={`p-4 rounded-[8px] border ${palette().border} ${palette().surface} flex-col gap-3`}>
                    <Text class={`text-[13px] font-semibold ${palette().text}`}>
                      {() => uiText("差异视图默认项", "Diff Viewer Defaults")}
                    </Text>
                    <View class="flex-row items-center justify-between">
                      <Text class={`text-[13px] ${palette().textSecondary}`}>
                        {() => uiText("默认差异布局", "Default Diff Layout")}
                      </Text>
                      <View
                        class={`flex-row items-center gap-0.5 p-[2px] rounded-[6px] border ${palette().border} ${palette().canvas}`}
                      >
                        <View
                          onPress={() => setDiffLayout("split")}
                          class={`px-3 h-[26px] items-center justify-center rounded-[4px] cursor-pointer ${
                            diffLayout() === "split"
                              ? `${palette().surfaceRaised} border ${palette().border}`
                              : palette().hoverSoft
                          }`}
                        >
                          <Text
                            class={`text-[12px] ${
                              diffLayout() === "split" ? `font-semibold ${palette().text}` : palette().textMuted
                            }`}
                          >
                            {() => t("dw.split")}
                          </Text>
                        </View>
                        <View
                          onPress={() => setDiffLayout("unified")}
                          class={`px-3 h-[26px] items-center justify-center rounded-[4px] cursor-pointer ${
                            diffLayout() === "unified"
                              ? `${palette().surfaceRaised} border ${palette().border}`
                              : palette().hoverSoft
                          }`}
                        >
                          <Text
                            class={`text-[12px] ${
                              diffLayout() === "unified" ? `font-semibold ${palette().text}` : palette().textMuted
                            }`}
                          >
                            {() => t("dw.unified")}
                          </Text>
                        </View>
                      </View>
                    </View>
                    <View class="flex-row items-center justify-between">
                      <Text class={`text-[13px] ${palette().textSecondary}`}>
                        {() => uiText("完整文件上下文", "Full-File Context")}
                      </Text>
                      <Button
                        label={() => (fullFileDiffMode() ? uiText("开", "On") : uiText("关", "Off"))}
                        size="xs"
                        active={() => fullFileDiffMode()}
                        onPress={toggleFullFileDiffMode}
                      />
                    </View>
                    <View class="flex-row items-center justify-between">
                      <Text class={`text-[13px] ${palette().textSecondary}`}>
                        {() => uiText("忽略空白变化", "Ignore Whitespace Changes")}
                      </Text>
                      <Button
                        label={() => (ignoreWhitespace() ? uiText("开", "On") : uiText("关", "Off"))}
                        size="xs"
                        active={() => ignoreWhitespace()}
                        onPress={toggleIgnoreWhitespace}
                      />
                    </View>
                    <View class="flex-row items-center justify-between">
                      <Text class={`text-[13px] ${palette().textSecondary}`}>
                        {() => uiText("折叠未改动区域", "Collapse Unchanged Regions")}
                      </Text>
                      <Button
                        label={() => (collapseUnchanged() ? uiText("开", "On") : uiText("关", "Off"))}
                        size="xs"
                        active={() => collapseUnchanged()}
                        onPress={toggleCollapseUnchanged}
                      />
                    </View>
                  </View>

                  <View class={`p-4 rounded-[8px] border ${palette().border} ${palette().surface} flex-row items-center justify-between gap-4`}>
                    <View class="flex-col gap-0.5 flex-1">
                      <Text class={`text-[13px] font-medium ${palette().text}`}>
                        {() => uiText("任务历史保留时长", "Task History Retention")}
                      </Text>
                      <Text class={`text-[12px] ${palette().textMuted}`}>
                        {() =>
                          uiText(
                            "本地 SQLite 中保留已完成后台任务日志的天数",
                            "Duration to keep completed background task logs in SQLite",
                          )
                        }
                      </Text>
                    </View>
                    <View class="flex-row items-center gap-1">
                      {[7, 14, 30, 90].map((days) => (
                        <Button
                          label={() => uiText(`${days} 天`, `${days}d`)}
                          size="xs"
                          active={() => taskRetentionDays() === days}
                          onPress={() => taskRetentionDays.set(days)}
                        />
                      ))}
                    </View>
                  </View>
                </View>
              );
            }

            // 2. Keyboard Shortcuts
            if (sec === "shortcuts") {
              return (
                <View class="flex-col gap-3">
                  <View class="flex-row items-center justify-between">
                    <Text class={`text-[16px] font-semibold ${palette().text}`}>
                      {() => t("settings.shortcuts")}
                    </Text>
                    <Button
                      label={() => t("settings.restoreDefaults")}
                      size="xs"
                      variant="ghost"
                      onPress={resetShortcutBindings}
                    />
                  </View>
                  <View class="flex-col gap-1.5">
                    {shortcutActions.map((item) => (
                      <ShortcutRecorder action={item.id} label={t(item.labelKey)} />
                    ))}
                  </View>
                </View>
              );
            }

            // 3. Git Identity & Commit Signing
            if (sec === "identity") {
              const repo = activeRepository();
              const sig = signingCfg();
              const testRes = signingTest();
              return (
                <View class="flex-col gap-4">
                  <Text class={`text-base font-semibold ${palette().text}`}>
                    Git Identity & Commit Signing
                  </Text>

                  {/* Global Identity */}
                  <View class={`p-4 rounded-lg border ${palette().border} ${palette().surface} flex-col gap-2.5`}>
                    <Text class={`text-xs font-semibold ${palette().text}`}>Global Git Identity (~/.gitconfig)</Text>
                    <View class="flex-row items-center gap-2">
                      <Input
                        class={`flex-1 px-2.5 py-1.5 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`}
                        placeholder="Author Name"
                        value={gName()}
                        onChange={({ value }: { value: string }) => gName.set(value)}
                      />
                      <Input
                        class={`flex-1 px-2.5 py-1.5 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`}
                        placeholder="Author Email"
                        value={gEmail()}
                        onChange={({ value }: { value: string }) => gEmail.set(value)}
                      />
                      <Button
                        label="Save Global"
                        size="sm"
                        variant="primary"
                        onPress={async () => {
                          try {
                            const updated = await GitCrest.setIdentity("", gName().trim(), gEmail().trim());
                            globalIdentity.set(updated);
                            pushNotice("success", "Saved global Git identity");
                          } catch (err) {
                            pushNotice("error", "Failed to save global identity", formatCoreError(err));
                          }
                        }}
                      />
                    </View>
                  </View>

                  {/* Repository Identity */}
                  <View class={`p-4 rounded-lg border ${palette().border} ${palette().surface} flex-col gap-2.5`}>
                    <View class="flex-row items-center justify-between">
                      <Text class={`text-xs font-semibold ${palette().text}`}>
                        Repository Identity {repo ? `(${repo.name})` : "(No Active Repo)"}
                      </Text>
                      {repo ? (
                        <Button
                          label="Clear Local Override"
                          size="xs"
                          variant="ghost"
                          onPress={async () => {
                            try {
                              await GitCrest.clearRepoIdentity(repo.repoId);
                              pushNotice("info", "Cleared local identity override");
                              await loadIdentitySection();
                            } catch (err) {
                              pushNotice("error", "Failed to clear override", formatCoreError(err));
                            }
                          }}
                        />
                      ) : null}
                    </View>
                    {repo ? (
                      <View class="flex-row items-center gap-2">
                        <Input
                          class={`flex-1 px-2.5 py-1.5 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`}
                          placeholder="Local Name"
                          value={rName()}
                          onChange={({ value }: { value: string }) => rName.set(value)}
                        />
                        <Input
                          class={`flex-1 px-2.5 py-1.5 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`}
                          placeholder="Local Email"
                          value={rEmail()}
                          onChange={({ value }: { value: string }) => rEmail.set(value)}
                        />
                        <Button
                          label="Save Local"
                          size="sm"
                          variant="primary"
                          onPress={async () => {
                            try {
                              const updated = await GitCrest.setIdentity(repo.repoId, rName().trim(), rEmail().trim());
                              repoIdentity.set(updated);
                              pushNotice("success", "Saved repository Git identity");
                            } catch (err) {
                              pushNotice("error", "Failed to save local identity", formatCoreError(err));
                            }
                          }}
                        />
                      </View>
                    ) : (
                      <Text class={`text-xs ${palette().textMuted}`}>
                        Open a repository to configure repository-specific identity and test commit signing.
                      </Text>
                    )}
                  </View>

                  {/* Commit Signing */}
                  <View class={`p-4 rounded-lg border ${palette().border} ${palette().surface} flex-col gap-2.5`}>
                    <View class="flex-row items-center justify-between">
                      <Text class={`text-xs font-semibold ${palette().text}`}>Commit Signing (GPG / SSH)</Text>
                      {repo ? (
                        <Button
                          label={() => (signingTesting() ? "Testing..." : "Test Signing")}
                          size="xs"
                          variant="primary"
                          disabled={() => signingTesting()}
                          onPress={async () => {
                            signingTesting.set(true);
                            try {
                              signingTest.set(await GitCrest.testSigning(repo.repoId));
                            } catch (err) {
                              pushNotice("error", "Signing test error", formatCoreError(err));
                            } finally {
                              signingTesting.set(false);
                            }
                          }}
                        />
                      ) : null}
                    </View>
                    {sig ? (
                      <View class="flex-col gap-1">
                        <View class="flex-row items-center gap-2">
                          <Badge label={sig.format.toUpperCase()} tone="accent" />
                          <Badge
                            label={sig.enabled ? "commit.gpgsign = true" : "sign by default: off"}
                            tone={sig.enabled ? "success" : "neutral"}
                          />
                        </View>
                        <Text class={`text-[12px] font-mono ${palette().textMuted}`}>
                          Signing Key: {sig.signingKey || "(not configured)"} · Program: {sig.program || "default"}
                        </Text>
                      </View>
                    ) : (
                      <Text class={`text-xs ${palette().textMuted}`}>
                        No active repository signing configuration loaded.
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
                        <Text class={`text-[12px] ${testRes.ok ? palette().successText : palette().dangerText}`}>
                          {testRes.message} {testRes.detail ? `— ${testRes.detail}` : ""}
                        </Text>
                      </View>
                    ) : null}
                  </View>
                </View>
              );
            }

            // 4. Accounts & Credentials
            if (sec === "accounts") {
              return (
                <View class="flex-col gap-4">
                  <Text class={`text-base font-semibold ${palette().text}`}>
                    Hosting Accounts & HTTPS Credentials
                  </Text>

                  {/* Signed-in Accounts */}
                  <View class={`p-4 rounded-lg border ${palette().border} ${palette().surface} flex-col gap-2.5`}>
                    <Text class={`text-xs font-semibold ${palette().text}`}>
                      Connected Accounts ({() => accounts().length})
                    </Text>
                    {accounts().length === 0 ? (
                      <Text class={`text-xs ${palette().textMuted}`}>
                        No GitHub or GitLab accounts connected yet. Tokens are stored strictly in your OS keyring.
                      </Text>
                    ) : (
                      accounts().map((acc) => (
                        <View
                          class={`p-2.5 rounded border ${palette().border} ${palette().surfaceSoft} flex-row items-center justify-between`}
                        >
                          <View class="flex-col gap-0.5">
                            <View class="flex-row items-center gap-1.5">
                              <Text class={`text-xs font-medium ${palette().text}`}>
                                {acc.login} ({acc.host})
                              </Text>
                              <Badge label={acc.provider} tone="accent" />
                              {acc.selected ? <Badge label="Active" tone="success" /> : null}
                            </View>
                            <Text class={`text-[12px] ${palette().textMuted}`}>
                              {acc.displayName || acc.authKind} · {acc.state}
                            </Text>
                          </View>
                          <View class="flex-row items-center gap-1">
                            {!acc.selected ? (
                              <Button
                                label="Select"
                                size="xs"
                                onPress={async () => {
                                  await GitCrest.selectAccount(acc.accountId);
                                  await loadAccountsSection();
                                }}
                              />
                            ) : null}
                            <Button
                              label="Sign Out"
                              size="xs"
                              variant="danger"
                              onPress={async () => {
                                await GitCrest.signOutAccount(acc.accountId);
                                pushNotice("info", "Signed out", acc.login);
                                await loadAccountsSection();
                              }}
                            />
                          </View>
                        </View>
                      ))
                    )}

                    {/* Token Sign-In */}
                    <View class={`pt-2 border-t ${palette().border} flex-col gap-2`}>
                      <Text class={`text-xs font-medium ${palette().text}`}>Sign In with Personal Access Token</Text>
                      <View class="flex-row items-center gap-1.5">
                        <Button
                          label="GitHub"
                          size="xs"
                          active={() => accProvider() === "github"}
                          onPress={() => {
                            accProvider.set("github");
                            accHost.set("github.com");
                          }}
                        />
                        <Button
                          label="GitLab"
                          size="xs"
                          active={() => accProvider() === "gitlab"}
                          onPress={() => {
                            accProvider.set("gitlab");
                            accHost.set("gitlab.com");
                          }}
                        />
                        <Input
                          class={`w-36 px-2 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`}
                          placeholder="Host"
                          value={accHost()}
                          onChange={({ value }: { value: string }) => accHost.set(value)}
                        />
                        <Input
                          class={`flex-1 px-2 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`}
                          placeholder="Personal Access Token"
                          value={accToken()}
                          onChange={({ value }: { value: string }) => accToken.set(value)}
                        />
                        <Button
                          label="Sign In"
                          size="xs"
                          variant="primary"
                          disabled={() => !accHost().trim() || !accToken().trim()}
                          onPress={async () => {
                            try {
                              await GitCrest.signInAccountToken(accProvider(), accHost().trim(), accToken().trim());
                              accToken.set("");
                              pushNotice("success", "Account connected");
                              await loadAccountsSection();
                            } catch (err) {
                              pushNotice("error", "Sign in failed", formatCoreError(err));
                            }
                          }}
                        />
                      </View>
                    </View>
                  </View>

                  {/* Host HTTPS Keyring Credentials */}
                  <View class={`p-4 rounded-lg border ${palette().border} ${palette().surface} flex-col gap-2.5`}>
                    <View class="flex-row items-center justify-between">
                      <Text class={`text-xs font-semibold ${palette().text}`}>
                        Host HTTPS Credentials (OS Keyring)
                      </Text>
                      {credStatus() ? (
                        <Badge
                          label={credStatus()!.isConfigured ? `Stored (${credStatus()!.username})` : "Not stored"}
                          tone={credStatus()!.isConfigured ? "success" : "neutral"}
                        />
                      ) : null}
                    </View>
                    <View class="flex-row items-center gap-1.5">
                      <Input
                        class={`w-36 px-2 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`}
                        placeholder="github.com"
                        value={credHost()}
                        onChange={({ value }: { value: string }) => credHost.set(value)}
                      />
                      <Input
                        class={`w-28 px-2 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`}
                        placeholder="Username"
                        value={credUser()}
                        onChange={({ value }: { value: string }) => credUser.set(value)}
                      />
                      <Input
                        class={`flex-1 px-2 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`}
                        placeholder="Token / Password"
                        value={credToken()}
                        onChange={({ value }: { value: string }) => credToken.set(value)}
                      />
                      <Button
                        label="Save"
                        size="xs"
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
                            pushNotice("success", "Saved keyring credential", st.host);
                          } catch (err) {
                            pushNotice("error", "Save credential failed", formatCoreError(err));
                          }
                        }}
                      />
                      <Button
                        label="Delete"
                        size="xs"
                        variant="danger"
                        onPress={async () => {
                          try {
                            await GitCrest.deleteCredential(credHost().trim());
                            credStatus.set(await GitCrest.getCredentialStatus(credHost().trim()));
                            pushNotice("info", "Deleted credential", credHost().trim());
                          } catch (err) {
                            pushNotice("error", "Delete failed", formatCoreError(err));
                          }
                        }}
                      />
                    </View>
                  </View>
                </View>
              );
            }

            // 5. AI Assistant Providers
            if (sec === "ai") {
              const cfg = aiSettings();
              return (
                <View class="flex-col gap-4">
                  <Text class={`text-base font-semibold ${palette().text}`}>
                    AI Assistant Providers
                  </Text>

                  <View class={`p-4 rounded-lg border ${palette().border} ${palette().surface} flex-col gap-2.5`}>
                    <Text class={`text-xs font-semibold ${palette().text}`}>
                      Configured Providers ({cfg?.providers.length ?? 0})
                    </Text>
                    {cfg?.providers.length ? (
                      cfg.providers.map((p) => {
                        const isActive = cfg.activeProviderId === p.id;
                        return (
                          <View
                            class={`p-2.5 rounded border ${palette().border} ${palette().surfaceSoft} flex-row items-center justify-between`}
                          >
                            <View class="flex-col gap-0.5">
                              <View class="flex-row items-center gap-1.5">
                                <Text class={`text-xs font-semibold ${palette().text}`}>{p.name}</Text>
                                <Badge label={p.model} tone="accent" />
                                {isActive ? <Badge label="Active" tone="success" /> : null}
                                {p.isLocal ? <Badge label="Local" tone="neutral" /> : null}
                              </View>
                              <Text class={`text-[12px] font-mono ${palette().textMuted}`}>
                                {p.baseUrl} · {p.apiFormat} · {p.hasApiKey ? "API key saved" : "no key"}
                              </Text>
                            </View>
                            <View class="flex-row items-center gap-1">
                              {!isActive ? (
                                <Button
                                  label="Set Active"
                                  size="xs"
                                  onPress={async () => {
                                    const next = await GitCrest.setAiSettingsJson(
                                      p.id,
                                      JSON.stringify(cfg.providers),
                                    );
                                    aiSettings.set(next);
                                    void refreshAiConfigured();
                                    pushNotice("success", "Active AI provider updated", p.name);
                                  }}
                                />
                              ) : null}
                              <Button
                                label="Remove"
                                size="xs"
                                variant="danger"
                                onPress={async () => {
                                  const remaining = cfg.providers.filter((item) => item.id !== p.id);
                                  const nextActive =
                                    cfg.activeProviderId === p.id
                                      ? (remaining[0]?.id ?? "")
                                      : cfg.activeProviderId;
                                  const next = await GitCrest.setAiSettingsJson(
                                    nextActive,
                                    JSON.stringify(remaining),
                                  );
                                  aiSettings.set(next);
                                  void refreshAiConfigured();
                                  pushNotice("info", "Removed AI provider", p.name);
                                }}
                              />
                            </View>
                          </View>
                        );
                      })
                    ) : (
                      <Text class={`text-xs ${palette().textMuted}`}>
                        No AI provider configured. Conflict Resolver will automatically use local Rust 3-way Smart Merge.
                      </Text>
                    )}

                    {/* Add Provider Form */}
                    <View class={`pt-2 border-t ${palette().border} flex-col gap-2`}>
                      <Text class={`text-xs font-semibold ${palette().text}`}>Add Provider</Text>
                      <View class="flex-row items-center gap-1.5">
                        <Input
                          class={`w-36 px-2 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`}
                          placeholder="Provider name"
                          value={aiName()}
                          onChange={({ value }: { value: string }) => aiName.set(value)}
                        />
                        <Button
                          label="OpenAI Chat"
                          size="xs"
                          active={() => aiFormat() === "openAiChatCompletions"}
                          onPress={() => aiFormat.set("openAiChatCompletions")}
                        />
                        <Button
                          label="Anthropic"
                          size="xs"
                          active={() => aiFormat() === "anthropicMessages"}
                          onPress={() => aiFormat.set("anthropicMessages")}
                        />
                      </View>
                      <View class="flex-row items-center gap-1.5">
                        <Input
                          class={`flex-1 px-2 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`}
                          placeholder="Base URL (e.g. http://127.0.0.1:11434/v1)"
                          value={aiBaseUrl()}
                          onChange={({ value }: { value: string }) => aiBaseUrl.set(value)}
                        />
                        <Input
                          class={`w-40 px-2 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`}
                          placeholder="Model (e.g. gpt-4o-mini)"
                          value={aiModel()}
                          onChange={({ value }: { value: string }) => aiModel.set(value)}
                        />
                      </View>
                      <View class="flex-row items-center gap-1.5">
                        <Input
                          class={`flex-1 px-2 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`}
                          placeholder="API Key (optional for localhost/Ollama)"
                          value={aiApiKey()}
                          onChange={({ value }: { value: string }) => aiApiKey.set(value)}
                        />
                        <Button
                          label="Add & Activate"
                          size="xs"
                          variant="primary"
                          disabled={() => !aiName().trim() || !aiBaseUrl().trim() || !aiModel().trim()}
                          onPress={async () => {
                            try {
                              const id = `provider-${Date.now()}`;
                              const existing = cfg?.providers ?? [];
                              const payload = [
                                ...existing.map((p) => ({
                                  id: p.id,
                                  name: p.name,
                                  apiFormat: p.apiFormat,
                                  baseUrl: p.baseUrl,
                                  model: p.model,
                                  maxOutputTokens: p.maxOutputTokens || undefined,
                                })),
                                {
                                  id,
                                  name: aiName().trim(),
                                  apiFormat: aiFormat(),
                                  baseUrl: aiBaseUrl().trim(),
                                  model: aiModel().trim(),
                                  apiKey: aiApiKey().trim() || undefined,
                                },
                              ];
                              const saved = await GitCrest.setAiSettingsJson(
                                id,
                                JSON.stringify(payload),
                              );
                              aiSettings.set(saved);
                              void refreshAiConfigured();
                              aiName.set("");
                              aiApiKey.set("");
                              pushNotice("success", "Saved AI provider");
                            } catch (err) {
                              pushNotice("error", "Failed to save AI provider", formatCoreError(err));
                            }
                          }}
                        />
                      </View>
                    </View>
                  </View>
                </View>
              );
            }

            // 6. Automations & Pipelines
            if (sec === "automations") {
              return (
                <View class="flex-col gap-3">
                  <Text class={`text-base font-semibold ${palette().text}`}>
                    Automations, Hooks & Pipelines
                  </Text>
                  <AutomationsPanel />
                </View>
              );
            }

            // 7. External Tools, Built-in Languages & App Updates
            return (
              <View class="flex-col gap-4">
                <Text class={`text-base font-semibold ${palette().text}`}>
                  External Tools, Languages & Updates
                </Text>

                <View class={`p-4 rounded-lg border ${palette().border} ${palette().surface} flex-col gap-2.5`}>
                  <Text class={`text-xs font-semibold ${palette().text}`}>External Tools</Text>
                  <View class="flex-row items-center gap-2">
                    <Text class={`text-xs w-32 ${palette().textSecondary}`}>External Editor</Text>
                    <Input
                      class={`flex-1 px-2.5 py-1.5 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`}
                      value={externalEditor()}
                      onChange={({ value }: { value: string }) => externalEditor.set(value)}
                    />
                  </View>
                  <View class="flex-row items-center gap-2">
                    <Text class={`text-xs w-32 ${palette().textSecondary}`}>External Terminal</Text>
                    <Input
                      class={`flex-1 px-2.5 py-1.5 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`}
                      value={externalTerminal()}
                      onChange={({ value }: { value: string }) => externalTerminal.set(value)}
                    />
                  </View>
                </View>

                <View class={`p-4 rounded-lg border ${palette().border} ${palette().surface} flex-col gap-2`}>
                  <View class="flex-row items-center justify-between">
                    <Text class={`text-xs font-semibold ${palette().text}`}>
                      Native Rust Syntax Highlighting (gitcrest-syntax)
                    </Text>
                    <Badge label="Tree-sitter Native" tone="success" />
                  </View>
                  <View class="flex-row flex-wrap gap-1.5 pt-1">
                    {BUILTIN_LANGUAGES.map((lang) => (
                      <Badge label={lang} tone="neutral" />
                    ))}
                  </View>
                </View>

                <View class={`p-4 rounded-lg border ${palette().border} ${palette().surface} flex-col gap-3`}>
                  <View class="flex-row items-center justify-between">
                    <View class="flex-col gap-0.5">
                      <Text class={`text-[13px] font-semibold ${palette().text}`}>
                        GitCrest Desktop
                      </Text>
                      <Text class={`text-[12px] ${palette().textMuted}`}>
                        {() => `v${updateStatus().currentVersion} · ${updateStatus().platform}`}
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
                          ? `v${st.latestVersion} Available`
                          : st.state === "error"
                            ? "Check Failed"
                            : "Up to Date";
                      return <Badge label={label} tone={tone} />;
                    }}
                  </View>
                  {() => {
                    const msg = updateStatus().message;
                    return msg ? (
                      <Text class={`text-[12px] ${palette().textSecondary}`}>{msg}</Text>
                    ) : null;
                  }}
                  <View class="flex-row items-center gap-2">
                    <Button
                      label={() => (checkingUpdates() ? "Checking..." : "Check for Updates")}
                      size="sm"
                      disabled={() => checkingUpdates()}
                      onPress={() => void runUpdateCheck()}
                    />
                    {() =>
                      updateStatus().state === "available" ? (
                        <Button
                          label="Open Release Page"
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
      </Scroll>
    </View>
  );
}
