import { effect, signal } from "nsh";
import { GitCrest, type RepositoryDto, type UpdateStatusDto } from "../../api/native";
import { formatCoreError, uiText } from "../../domain/i18n";
import {
  activateRepoTab, activeRepoId, automaticUpdates, getRepoScope, isOpeningRepository,
  notificationsEnabled, openRepoIds, pushNotice,
} from "../../stores";

export const updateStatus = signal<UpdateStatusDto>(GitCrest.getUpdateStatus());
export const restarting = signal(false);

// The main window owns the subscription and timers, so leaving Settings never
// interrupts a download or starts a duplicate check.
export function initUpdates() {
  GitCrest.subscribeToUpdateStatus((status) => {
    const previous = updateStatus().state;
    updateStatus.set(status);
    if (status.state === "ready" && previous !== "ready" && notificationsEnabled()) {
      pushNotice("success", uiText(
        `GitCrest v${status.latestVersion} 已就绪，下次启动时生效`,
        `GitCrest v${status.latestVersion} is ready for your next launch`,
      ));
    }
  });
  effect(() => {
    if (!automaticUpdates() || !GitCrest.getUpdateStatus().canInstall) return;
    const run = () => {
      if (["idle", "upToDate", "error"].includes(GitCrest.getUpdateStatus().state)) {
        void runUpdate(true);
      }
    };
    const first = setTimeout(run, 15_000);
    const interval = setInterval(run, 6 * 60 * 60_000);
    return () => { clearTimeout(first); clearInterval(interval); };
  });
}

export async function runUpdate(background = false) {
  try {
    const status = GitCrest.getUpdateStatus();
    const next = status.state === "available" ? status : await GitCrest.checkForUpdates("");
    if (next.state === "available" && next.signatureVerified && next.canInstall &&
        (status.state === "available" || automaticUpdates())) {
      await GitCrest.installUpdate();
    }
  } catch (error) {
    if (!background) pushNotice("error", uiText("更新失败", "Update failed"), formatCoreError(error));
  }
}

export async function restartForUpdate() {
  if (restarting() || updateStatus().state !== "ready") return;
  if (isOpeningRepository() || openRepoIds().some((id) => {
    const scope = getRepoScope(id);
    return scope && (scope.committing() || scope.commitSummary() || scope.commitDescription());
  })) {
    pushNotice("warning", uiText(
      "请先处理提交草稿并等待仓库操作完成，再重启。",
      "Finish repository operations and save or clear commit drafts before restarting.",
    ));
    return;
  }
  restarting.set(true);
  try {
    const session = JSON.stringify({ tabs: openRepoIds(), active: activeRepoId() });
    await GitCrest.restartAfterUpdate(session);
  } catch (error) {
    const message = String(error);
    const detail = message.includes("UPDATE_TASKS_ACTIVE")
      ? uiText("请先完成正在运行或等待输入的任务。", "Finish active or waiting tasks before restarting.")
      : message.includes("UPDATE_WINDOWS_OPEN")
        ? uiText("请先关闭独立的差异和冲突窗口。", "Close separate diff and conflict windows first.")
        : formatCoreError(error);
    pushNotice("warning", uiText("暂时无法重启", "Cannot restart yet"), detail);
    restarting.set(false);
  }
}

export function restoreUpdateSession(raw: unknown, catalog: RepositoryDto[]) {
  if (typeof raw !== "string" || openRepoIds().length || isOpeningRepository()) return;
  try {
    const session = JSON.parse(raw);
    if (!Array.isArray(session?.tabs)) return;
    const known = new Set(catalog.map((repo) => repo.repoId));
    const tabs = [...new Set<string>(session.tabs.filter((id: string) => known.has(id)))];
    if (!tabs.length) return;
    openRepoIds.set(tabs);
    activateRepoTab(tabs.includes(session.active) ? session.active : tabs[0]);
  } catch {
    // Invalid handoff data must never interfere with normal startup.
  }
}
