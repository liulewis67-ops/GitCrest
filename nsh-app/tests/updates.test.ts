import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RepositoryDto, UpdateStatusDto } from "../src/api/native";
import { initUpdates, restartForUpdate, restarting, restoreUpdateSession, runUpdate, updateStatus } from "../src/features/settings/updates";

const { api, automatic, tabs, active, draft, notice, status } = vi.hoisted(() => {
  const status = (state: UpdateStatusDto["state"]): UpdateStatusDto => ({
    state, currentVersion: "1.0.0", latestVersion: "1.1.0", releaseUrl: "", platform: "windows",
    signatureVerified: state === "available", canInstall: true, totalBytes: 100, downloadedBytes: 0, message: "",
  });
  return {
    api: {
      getUpdateStatus: vi.fn(() => status("idle")),
      checkForUpdates: vi.fn(async (_repo: string) => status("available")),
      installUpdate: vi.fn(async () => status("ready")),
      subscribeToUpdateStatus: vi.fn<(_: (next: UpdateStatusDto) => void) => void>(),
      restartAfterUpdate: vi.fn(async (_session: string) => true),
    },
    automatic: vi.fn(() => true),
    tabs: Object.assign(vi.fn((): string[] => []), { set: vi.fn() }),
    active: vi.fn(), draft: vi.fn(() => ""), notice: vi.fn(), status,
  };
});

vi.mock("nsh", () => ({
  signal: (value: unknown) => Object.assign(() => value, { set: (next: unknown) => { value = next; } }),
  effect: (fn: () => void) => fn(),
}));
vi.mock("../src/api/native", () => ({ GitCrest: api }));
vi.mock("../src/domain/i18n", () => ({ uiText: (zh: string) => zh, formatCoreError: String }));
vi.mock("../src/stores", () => ({
  automaticUpdates: automatic, notificationsEnabled: () => true, openRepoIds: tabs,
  activeRepoId: () => "b", activateRepoTab: active, isOpeningRepository: () => false,
  pushNotice: notice,
  getRepoScope: () => ({ committing: () => false, commitSummary: draft, commitDescription: () => "" }),
}));

beforeEach(() => {
  vi.useFakeTimers();
  restarting.set(false);
  updateStatus.set(status("idle"));
});
afterEach(() => { vi.useRealTimers(); });

it("stages signed updates in the background without forcing a restart", async () => {
  initUpdates();
  await vi.advanceTimersByTimeAsync(14_999);
  expect(api.checkForUpdates).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(api.checkForUpdates).toHaveBeenCalledWith("");
  expect(api.installUpdate).toHaveBeenCalledOnce();
  const publish = api.subscribeToUpdateStatus.mock.calls[0][0];
  publish({ ...status("downloading"), downloadedBytes: 32 });
  expect(updateStatus().downloadedBytes).toBe(32);
  publish(status("ready"));
  expect(notice).toHaveBeenCalledOnce();
  expect(api.restartAfterUpdate).not.toHaveBeenCalled();
});

it("respects manual mode and never stages unverified metadata", async () => {
  automatic.mockReturnValueOnce(false);
  initUpdates();
  await vi.advanceTimersByTimeAsync(7 * 60 * 60_000);
  expect(api.checkForUpdates).not.toHaveBeenCalled();
  automatic.mockReturnValueOnce(false);
  await runUpdate();
  expect(api.installUpdate).not.toHaveBeenCalled();
  api.getUpdateStatus.mockReturnValueOnce({ ...status("available"), signatureVerified: false });
  await runUpdate();
  expect(api.installUpdate).not.toHaveBeenCalled();
  api.getUpdateStatus.mockReturnValueOnce(status("available"));
  await runUpdate();
  expect(api.installUpdate).toHaveBeenCalledOnce();
});

it("protects commit drafts and allows retry after a native restart refusal", async () => {
  updateStatus.set(status("ready"));
  tabs.mockReturnValue(["a", "b"]);
  draft.mockReturnValueOnce("draft");
  await restartForUpdate();
  expect(api.restartAfterUpdate).not.toHaveBeenCalled();
  api.restartAfterUpdate.mockRejectedValueOnce("UPDATE_TASKS_ACTIVE");
  await restartForUpdate();
  expect(restarting()).toBe(false);
  await restartForUpdate();
  expect(api.restartAfterUpdate).toHaveBeenLastCalledWith(JSON.stringify({ tabs: ["a", "b"], active: "b" }));
  tabs.mockReturnValue([]);
});

it("restores only known repository tabs, in order, and preserves the active repository", () => {
  const catalog = [{ repoId: "a" }, { repoId: "b" }] as RepositoryDto[];
  restoreUpdateSession("broken", catalog);
  expect(tabs.set).not.toHaveBeenCalled();
  restoreUpdateSession(JSON.stringify({ tabs: ["a", "missing", "b", "a"], active: "b" }), catalog);
  expect(tabs.set).toHaveBeenCalledWith(["a", "b"]);
  expect(active).toHaveBeenCalledWith("b");
});
