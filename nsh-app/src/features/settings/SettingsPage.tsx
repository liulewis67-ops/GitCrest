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
import { formatCoreError, localeSignal, setLocale, t } from "../../domain/i18n";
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
      aiSettings.set(await GitCrest.getAiSettings());
    } catch (err) {
      pushNotice("error", "Could not load AI settings", formatCoreError(err));
    }
  }

  effect(() => {
    const sec = section();
    if (sec === "identity") void loadIdentitySection();
    if (sec === "accounts") void loadAccountsSection();
    if (sec === "ai") void loadAiSection();
  });

  const navItems: Array<{ id: SettingsSection; label: string; badge?: string }> = [
    { id: "appearance", label: "Appearance & Diff" },
    { id: "shortcuts", label: "Keyboard Shortcuts" },
    { id: "identity", label: "Git Identity & Signing" },
    { id: "accounts", label: "Accounts & Credentials" },
    { id: "ai", label: "AI Assistant" },
    { id: "automations", label: "Automations & Pipelines" },
    { id: "tools", label: "Tools, Languages & Updates" },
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
        class={() =>
          `w-[230px] flex-col border-r ${palette().border} ${palette().surface} min-h-0`
        }
      >
        <View
          class={() =>
            `flex-row items-center justify-between px-3 py-2.5 border-b ${palette().border}`
          }
        >
          <Text class={() => `text-xs font-semibold ${palette().text}`}>
            {() => t("titlebar.settings")}
          </Text>
          <Button
            label="← Back"
            size="xs"
            variant="ghost"
            onPress={() => setActivePage(activeRepository() ? "workspace" : "welcome")}
          />
        </View>
        <View class="flex-col p-2 gap-1">
          {navItems.map((item) => (
            <View
              key={item.id}
              onPress={() => section.set(item.id)}
              class={() =>
                `px-2.5 py-2 rounded-md cursor-pointer flex-row items-center justify-between ${
                  section() === item.id ? palette().accentSoftBg : ""
                }`
              }
            >
              <Text
                class={() =>
                  `text-xs font-medium ${
                    section() === item.id ? palette().accentText : palette().textSecondary
                  }`
                }
              >
                {item.label}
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
                  <Text class={() => `text-base font-semibold ${palette().text}`}>
                    Appearance & Workspace Defaults
                  </Text>

                  <View class={() => `p-4 rounded-lg border ${palette().border} ${palette().surface} flex-col gap-3`}>
                    <View class="flex-row items-center justify-between">
                      <View class="flex-col gap-0.5">
                        <Text class={() => `text-xs font-medium ${palette().text}`}>Color Theme</Text>
                        <Text class={() => `text-[11px] ${palette().textMuted}`}>
                          Synchronizes native GPUI chrome across Main, Diff, and Conflict windows
                        </Text>
                      </View>
                      <View class="flex-row items-center gap-1.5">
                        <Button
                          label="Dark"
                          size="xs"
                          active={() => themeMode() === "dark"}
                          onPress={() => setThemeMode("dark")}
                        />
                        <Button
                          label="Light"
                          size="xs"
                          active={() => themeMode() === "light"}
                          onPress={() => setThemeMode("light")}
                        />
                      </View>
                    </View>

                    <View class="flex-row items-center justify-between">
                      <Text class={() => `text-xs font-medium ${palette().text}`}>Display Language</Text>
                      <View class="flex-row items-center gap-1.5">
                        <Button
                          label="English"
                          size="xs"
                          active={() => localeSignal() === "en"}
                          onPress={() => setLocale("en")}
                        />
                        <Button
                          label="简体中文"
                          size="xs"
                          active={() => localeSignal() === "zh"}
                          onPress={() => setLocale("zh")}
                        />
                      </View>
                    </View>

                    <View class="flex-row items-center justify-between">
                      <Text class={() => `text-xs font-medium ${palette().text}`}>
                        Interface Zoom ({() => `${Math.round(zoomFactor() * 100)}%`})
                      </Text>
                      <View class="flex-row items-center gap-1.5">
                        <Button label="-" size="xs" onPress={() => adjustZoom(-0.1)} />
                        <Button label="Reset" size="xs" variant="ghost" onPress={resetZoom} />
                        <Button label="+" size="xs" onPress={() => adjustZoom(0.1)} />
                      </View>
                    </View>
                  </View>

                  <View class={() => `p-4 rounded-lg border ${palette().border} ${palette().surface} flex-col gap-3`}>
                    <Text class={() => `text-xs font-semibold ${palette().text}`}>Diff Viewer Defaults</Text>
                    <View class="flex-row items-center justify-between">
                      <Text class={() => `text-xs ${palette().textSecondary}`}>Default Diff Layout</Text>
                      <View class="flex-row items-center gap-1.5">
                        <Button
                          label="Split"
                          size="xs"
                          active={() => diffLayout() === "split"}
                          onPress={() => setDiffLayout("split")}
                        />
                        <Button
                          label="Unified"
                          size="xs"
                          active={() => diffLayout() === "unified"}
                          onPress={() => setDiffLayout("unified")}
                        />
                      </View>
                    </View>
                    <View class="flex-row items-center justify-between">
                      <Text class={() => `text-xs ${palette().textSecondary}`}>Full-File Context</Text>
                      <Button
                        label={() => (fullFileDiffMode() ? "On" : "Off")}
                        size="xs"
                        active={() => fullFileDiffMode()}
                        onPress={toggleFullFileDiffMode}
                      />
                    </View>
                    <View class="flex-row items-center justify-between">
                      <Text class={() => `text-xs ${palette().textSecondary}`}>Ignore Whitespace Changes</Text>
                      <Button
                        label={() => (ignoreWhitespace() ? "On" : "Off")}
                        size="xs"
                        active={() => ignoreWhitespace()}
                        onPress={toggleIgnoreWhitespace}
                      />
                    </View>
                    <View class="flex-row items-center justify-between">
                      <Text class={() => `text-xs ${palette().textSecondary}`}>Collapse Unchanged Regions</Text>
                      <Button
                        label={() => (collapseUnchanged() ? "On" : "Off")}
                        size="xs"
                        active={() => collapseUnchanged()}
                        onPress={toggleCollapseUnchanged}
                      />
                    </View>
                  </View>

                  <View class={() => `p-4 rounded-lg border ${palette().border} ${palette().surface} flex-row items-center justify-between`}>
                    <View class="flex-col gap-0.5">
                      <Text class={() => `text-xs font-medium ${palette().text}`}>Task History Retention</Text>
                      <Text class={() => `text-[11px] ${palette().textMuted}`}>
                        Duration to keep completed background task logs in SQLite
                      </Text>
                    </View>
                    <View class="flex-row items-center gap-1">
                      {[7, 14, 30, 90].map((days) => (
                        <Button
                          key={days}
                          label={`${days}d`}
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
                    <Text class={() => `text-base font-semibold ${palette().text}`}>
                      Keyboard Shortcuts
                    </Text>
                    <Button label="Reset Defaults" size="xs" variant="ghost" onPress={resetShortcutBindings} />
                  </View>
                  <View class="flex-col gap-1.5">
                    {shortcutActions.map((item) => (
                      <ShortcutRecorder key={item.id} action={item.id} label={t(item.labelKey)} />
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
                  <Text class={() => `text-base font-semibold ${palette().text}`}>
                    Git Identity & Commit Signing
                  </Text>

                  {/* Global Identity */}
                  <View class={() => `p-4 rounded-lg border ${palette().border} ${palette().surface} flex-col gap-2.5`}>
                    <Text class={() => `text-xs font-semibold ${palette().text}`}>Global Git Identity (~/.gitconfig)</Text>
                    <View class="flex-row items-center gap-2">
                      <Input
                        class={() => `flex-1 px-2.5 py-1.5 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`}
                        placeholder="Author Name"
                        value={() => gName()}
                        onChange={({ value }: { value: string }) => gName.set(value)}
                      />
                      <Input
                        class={() => `flex-1 px-2.5 py-1.5 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`}
                        placeholder="Author Email"
                        value={() => gEmail()}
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
                  <View class={() => `p-4 rounded-lg border ${palette().border} ${palette().surface} flex-col gap-2.5`}>
                    <View class="flex-row items-center justify-between">
                      <Text class={() => `text-xs font-semibold ${palette().text}`}>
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
                          class={() => `flex-1 px-2.5 py-1.5 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`}
                          placeholder="Local Name"
                          value={() => rName()}
                          onChange={({ value }: { value: string }) => rName.set(value)}
                        />
                        <Input
                          class={() => `flex-1 px-2.5 py-1.5 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`}
                          placeholder="Local Email"
                          value={() => rEmail()}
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
                      <Text class={() => `text-xs ${palette().textMuted}`}>
                        Open a repository to configure repository-specific identity and test commit signing.
                      </Text>
                    )}
                  </View>

                  {/* Commit Signing */}
                  <View class={() => `p-4 rounded-lg border ${palette().border} ${palette().surface} flex-col gap-2.5`}>
                    <View class="flex-row items-center justify-between">
                      <Text class={() => `text-xs font-semibold ${palette().text}`}>Commit Signing (GPG / SSH)</Text>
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
                        <Text class={() => `text-[11px] font-mono ${palette().textMuted}`}>
                          Signing Key: {sig.signingKey || "(not configured)"} · Program: {sig.program || "default"}
                        </Text>
                      </View>
                    ) : (
                      <Text class={() => `text-xs ${palette().textMuted}`}>
                        No active repository signing configuration loaded.
                      </Text>
                    )}
                    {testRes ? (
                      <View
                        class={`p-2 rounded border ${
                          testRes.ok
                            ? "border-emerald-500/40 bg-emerald-500/10"
                            : "border-red-500/40 bg-red-500/10"
                        }`}
                      >
                        <Text class={`text-xs ${testRes.ok ? "text-emerald-300" : "text-red-300"}`}>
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
                  <Text class={() => `text-base font-semibold ${palette().text}`}>
                    Hosting Accounts & HTTPS Credentials
                  </Text>

                  {/* Signed-in Accounts */}
                  <View class={() => `p-4 rounded-lg border ${palette().border} ${palette().surface} flex-col gap-2.5`}>
                    <Text class={() => `text-xs font-semibold ${palette().text}`}>
                      Connected Accounts ({() => accounts().length})
                    </Text>
                    {accounts().length === 0 ? (
                      <Text class={() => `text-xs ${palette().textMuted}`}>
                        No GitHub or GitLab accounts connected yet. Tokens are stored strictly in your OS keyring.
                      </Text>
                    ) : (
                      accounts().map((acc) => (
                        <View
                          key={acc.accountId}
                          class={() => `p-2.5 rounded border ${palette().border} ${palette().surfaceSoft} flex-row items-center justify-between`}
                        >
                          <View class="flex-col gap-0.5">
                            <View class="flex-row items-center gap-1.5">
                              <Text class={() => `text-xs font-medium ${palette().text}`}>
                                {acc.login} ({acc.host})
                              </Text>
                              <Badge label={acc.provider} tone="accent" />
                              {acc.selected ? <Badge label="Active" tone="success" /> : null}
                            </View>
                            <Text class={() => `text-[11px] ${palette().textMuted}`}>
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
                    <View class={() => `pt-2 border-t ${palette().border} flex-col gap-2`}>
                      <Text class={() => `text-xs font-medium ${palette().text}`}>Sign In with Personal Access Token</Text>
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
                          class={() => `w-36 px-2 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`}
                          placeholder="Host"
                          value={() => accHost()}
                          onChange={({ value }: { value: string }) => accHost.set(value)}
                        />
                        <Input
                          class={() => `flex-1 px-2 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`}
                          placeholder="Personal Access Token"
                          value={() => accToken()}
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
                  <View class={() => `p-4 rounded-lg border ${palette().border} ${palette().surface} flex-col gap-2.5`}>
                    <View class="flex-row items-center justify-between">
                      <Text class={() => `text-xs font-semibold ${palette().text}`}>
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
                        class={() => `w-36 px-2 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`}
                        placeholder="github.com"
                        value={() => credHost()}
                        onChange={({ value }: { value: string }) => credHost.set(value)}
                      />
                      <Input
                        class={() => `w-28 px-2 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`}
                        placeholder="Username"
                        value={() => credUser()}
                        onChange={({ value }: { value: string }) => credUser.set(value)}
                      />
                      <Input
                        class={() => `flex-1 px-2 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`}
                        placeholder="Token / Password"
                        value={() => credToken()}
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
                  <Text class={() => `text-base font-semibold ${palette().text}`}>
                    AI Assistant Providers
                  </Text>

                  <View class={() => `p-4 rounded-lg border ${palette().border} ${palette().surface} flex-col gap-2.5`}>
                    <Text class={() => `text-xs font-semibold ${palette().text}`}>
                      Configured Providers ({cfg?.providers.length ?? 0})
                    </Text>
                    {cfg?.providers.length ? (
                      cfg.providers.map((p) => {
                        const isActive = cfg.activeProviderId === p.id;
                        return (
                          <View
                            key={p.id}
                            class={() => `p-2.5 rounded border ${palette().border} ${palette().surfaceSoft} flex-row items-center justify-between`}
                          >
                            <View class="flex-col gap-0.5">
                              <View class="flex-row items-center gap-1.5">
                                <Text class={() => `text-xs font-semibold ${palette().text}`}>{p.name}</Text>
                                <Badge label={p.model} tone="accent" />
                                {isActive ? <Badge label="Active" tone="success" /> : null}
                                {p.isLocal ? <Badge label="Local" tone="neutral" /> : null}
                              </View>
                              <Text class={() => `text-[11px] font-mono ${palette().textMuted}`}>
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
                                  pushNotice("info", "Removed AI provider", p.name);
                                }}
                              />
                            </View>
                          </View>
                        );
                      })
                    ) : (
                      <Text class={() => `text-xs ${palette().textMuted}`}>
                        No AI provider configured. Conflict Resolver will automatically use local Rust 3-way Smart Merge.
                      </Text>
                    )}

                    {/* Add Provider Form */}
                    <View class={() => `pt-2 border-t ${palette().border} flex-col gap-2`}>
                      <Text class={() => `text-xs font-semibold ${palette().text}`}>Add Provider</Text>
                      <View class="flex-row items-center gap-1.5">
                        <Input
                          class={() => `w-36 px-2 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`}
                          placeholder="Provider name"
                          value={() => aiName()}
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
                          class={() => `flex-1 px-2 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`}
                          placeholder="Base URL (e.g. http://127.0.0.1:11434/v1)"
                          value={() => aiBaseUrl()}
                          onChange={({ value }: { value: string }) => aiBaseUrl.set(value)}
                        />
                        <Input
                          class={() => `w-40 px-2 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`}
                          placeholder="Model (e.g. gpt-4o-mini)"
                          value={() => aiModel()}
                          onChange={({ value }: { value: string }) => aiModel.set(value)}
                        />
                      </View>
                      <View class="flex-row items-center gap-1.5">
                        <Input
                          class={() => `flex-1 px-2 py-1 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`}
                          placeholder="API Key (optional for localhost/Ollama)"
                          value={() => aiApiKey()}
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
                  <Text class={() => `text-base font-semibold ${palette().text}`}>
                    Automations, Hooks & Pipelines
                  </Text>
                  <AutomationsPanel />
                </View>
              );
            }

            // 7. External Tools, Built-in Languages & App Updates
            return (
              <View class="flex-col gap-4">
                <Text class={() => `text-base font-semibold ${palette().text}`}>
                  External Tools, Languages & Updates
                </Text>

                <View class={() => `p-4 rounded-lg border ${palette().border} ${palette().surface} flex-col gap-2.5`}>
                  <Text class={() => `text-xs font-semibold ${palette().text}`}>External Tools</Text>
                  <View class="flex-row items-center gap-2">
                    <Text class={() => `text-xs w-32 ${palette().textSecondary}`}>External Editor</Text>
                    <Input
                      class={() => `flex-1 px-2.5 py-1.5 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`}
                      value={() => externalEditor()}
                      onChange={({ value }: { value: string }) => externalEditor.set(value)}
                    />
                  </View>
                  <View class="flex-row items-center gap-2">
                    <Text class={() => `text-xs w-32 ${palette().textSecondary}`}>External Terminal</Text>
                    <Input
                      class={() => `flex-1 px-2.5 py-1.5 rounded border ${palette().border} ${palette().canvas} text-xs ${palette().text}`}
                      value={() => externalTerminal()}
                      onChange={({ value }: { value: string }) => externalTerminal.set(value)}
                    />
                  </View>
                </View>

                <View class={() => `p-4 rounded-lg border ${palette().border} ${palette().surface} flex-col gap-2`}>
                  <View class="flex-row items-center justify-between">
                    <Text class={() => `text-xs font-semibold ${palette().text}`}>
                      Native Rust Syntax Highlighting (gitcrest-syntax)
                    </Text>
                    <Badge label="Tree-sitter Native" tone="success" />
                  </View>
                  <View class="flex-row flex-wrap gap-1.5 pt-1">
                    {BUILTIN_LANGUAGES.map((lang) => (
                      <Badge key={lang} label={lang} tone="neutral" />
                    ))}
                  </View>
                </View>

                <View class={() => `p-4 rounded-lg border ${palette().border} ${palette().surface} flex-col gap-3`}>
                  <View class="flex-row items-center justify-between">
                    <View class="flex-col gap-0.5">
                      <Text class={() => `text-xs font-semibold ${palette().text}`}>
                        GitCrest Native Desktop (NSH + GPUI)
                      </Text>
                      <Text class={() => `text-[11px] ${palette().textMuted}`}>
                        {() =>
                          `v${updateStatus().currentVersion} · ${updateStatus().platform} · In-process gitcrest-core · Zero WebView / Zero HTTP`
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
                      <Text class={() => `text-[11px] ${palette().textSecondary}`}>{msg}</Text>
                    ) : null;
                  }}
                  <View class="flex-row items-center gap-2">
                    <Button
                      label={checkingUpdates() ? "Checking..." : "Check for Updates"}
                      size="sm"
                      disabled={checkingUpdates()}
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
