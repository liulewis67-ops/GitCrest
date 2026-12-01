import { compareBranchActivity } from "../../../shared/lib/branch-order";
import { HelpDisclosure } from "../../../shared/ui/HelpDisclosure";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { MetaList } from "../../../shared/ui/MetaList";
import { Icon as UiIcon } from "../../../shared/ui/Icon";
import { ErrorMessage } from "../../../shared/ui/ErrorMessage";
import { describeApiError, type DisplayError } from "../../../shared/i18n/api-errors";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  type GitCrestApiClient,
  type PipelineAppSettingsResponse,
  type PipelineRepositorySettingsResponse,
  type PipelineRule,
} from "../../../api/client";
import { useI18n } from "../../../shared/i18n";
import { hasProtectedTarget, moveItem, newPipelineRule, nextRuleId, splitRemoteBranch } from "../model/rule-form";
import { PipelineRuleEditor, type RemoteBranchChoice } from "./PipelineRuleEditor";

type Mode = PipelineAppSettingsResponse["executionMode"];
type Policy = PipelineAppSettingsResponse["inPlaceDirtyPolicy"];

function message(reason: unknown, fallback: string): DisplayError {
  return describeApiError(reason, fallback);
}

/** Settings → Automations: global Hooks by default, with separate project rules. */
export function AutomationsSection({ api, repoId }: { api: GitCrestApiClient; repoId?: string }) {
  const { t } = useI18n();
  const [app, setApp] = useState<PipelineAppSettingsResponse>();
  const [repository, setRepository] = useState<PipelineRepositorySettingsResponse>();
  const [scope, setScope] = useState<"global" | "project">("global");
  const [globalRules, setGlobalRules] = useState<PipelineRule[]>();
  const [projectRules, setProjectRules] = useState<PipelineRule[]>();
  const rules = scope === "global" ? globalRules : projectRules;
  const setRules = scope === "global" ? setGlobalRules : setProjectRules;
  const [localBranches, setLocalBranches] = useState<string[]>([]);
  const [remoteBranches, setRemoteBranches] = useState<RemoteBranchChoice[]>([]);
  const [editing, setEditing] = useState<{ rule: PipelineRule; isNew: boolean }>();
  const [error, setError] = useState<DisplayError>("");
  const [editorError, setEditorError] = useState<DisplayError>("");
  const [saving, setSaving] = useState(false);
  const [review, setReview] = useState<PipelineRule[]>();
  const [notice, setNotice] = useState("");
  const editorOpener = useRef<HTMLElement | null>(null);
  const [focusRuleId, setFocusRuleId] = useState<string>();
  const contextVersion = useRef(0);
  useEffect(() => {
    if (editing || !focusRuleId) return;
    const row = Array.from(document.querySelectorAll<HTMLElement>("[data-hook-id]")).find((node) => node.dataset.hookId === focusRuleId);
    row?.scrollIntoView?.({ block: "nearest" });
    row?.querySelector<HTMLButtonElement>("[data-hook-edit]")?.focus({ preventScroll: true });
    setFocusRuleId(undefined);
  }, [editing, focusRuleId]);
  function startEditing(rule: PipelineRule, isNew: boolean) {
    editorOpener.current = document.activeElement as HTMLElement;
    setEditorError("");
    setNotice("");
    setEditing({ rule, isNew });
  }
  function cancelEditing() {
    setEditing(undefined);
    requestAnimationFrame(() => editorOpener.current?.focus());
  }

  useEffect(() => {
    let cancelled = false;
    contextVersion.current += 1;
    setEditing(undefined);
    setReview(undefined);
    setNotice("");
    setProjectRules(undefined);
    setRepository(undefined);
    setLocalBranches([]);
    setRemoteBranches([]);
    setSaving(false);
    setError("");
    void (async () => {
      try {
        const [nextApp, nextGlobalRules] = await Promise.all([api.getPipelineAppSettings(), api.listGlobalPipelineRules()]);
        if (cancelled) return;
        setApp(nextApp);
        setGlobalRules(nextGlobalRules);
        if (!repoId) {
          setRepository(undefined);
          return;
        }
        const [nextRepository, nextRules, branches] = await Promise.all([
          api.getPipelineRepositorySettings(repoId),
          api.listPipelineRules(repoId),
          api.getRepositoryBranches(repoId),
        ]);
        if (cancelled) return;
        setRepository(nextRepository);
        setProjectRules(nextRules);
        const orderedBranches = [...branches.branches].sort(compareBranchActivity);
        setLocalBranches(orderedBranches.filter((branch) => branch.kind === "local").map((branch) => branch.name));
        setRemoteBranches(orderedBranches.flatMap((branch) => {
          const split = branch.kind === "remote" ? splitRemoteBranch(branch.fullName) : undefined;
          return split ? [split] : [];
        }));
      } catch (reason) {
        if (!cancelled) setError(message(reason, t("pl.loadFailed")));
      }
    })();
    return () => { cancelled = true; };
  }, [api, repoId]);

  const saveApp = useCallback(async (changes: Partial<PipelineAppSettingsResponse>) => {
    if (!app) return;
    setError("");
    try {
      setApp(await api.setPipelineAppSettings({ ...app, ...changes }));
      if (repoId) setRepository(await api.getPipelineRepositorySettings(repoId));
    } catch (reason) {
      setError(message(reason, t("pl.saveFailed")));
    }
  }, [api, app, repoId, t]);

  async function saveRepository(changes: { executionMode?: Mode | null; inPlaceDirtyPolicy?: Policy | null }) {
    if (!repoId || !repository) return;
    setError("");
    try {
      setRepository(await api.setPipelineRepositorySettings(repoId, {
        executionMode: repository.executionMode,
        inPlaceDirtyPolicy: repository.inPlaceDirtyPolicy,
        ...changes,
      }));
    } catch (reason) {
      setError(message(reason, t("pl.saveFailed")));
    }
  }

  async function saveRules(next: PipelineRule[], fromEditor = false) {
    if (scope === "project" && !repoId) return false;
    const version = contextVersion.current;
    setSaving(true);
    setError("");
    setEditorError("");
    try {
      const saved = scope === "global" ? await api.replaceGlobalPipelineRules(next) : await api.replacePipelineRules(repoId!, next);
      if (version !== contextVersion.current) return false;
      setRules(saved);
      return true;
    } catch (reason) {
      if (version !== contextVersion.current) return false;
      (fromEditor ? setEditorError : setError)(message(reason, t("pl.saveFailed")));
      return false;
    } finally {
      if (version === contextVersion.current) setSaving(false);
    }
  }

  async function saveEdited(rule: PipelineRule) {
    if (!rules || !editing) return;
    const next = editing.isNew ? [...rules, rule] : rules.map((existing) => existing.ruleId === rule.ruleId ? rule : existing);
    if (await saveRules(next, true)) {
      setEditing(undefined);
      setFocusRuleId(rule.ruleId);
      setNotice(t("ux.saved"));
    }
  }

  async function exportToRepository() {
    if (!repoId) return;
    const version = contextVersion.current;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const written = await api.writePipelineRulesFile(repoId);
      if (version !== contextVersion.current) return;
      setNotice(t("pl.share.exported", { path: written.path }));
    } catch (reason) {
      if (version === contextVersion.current) setError(message(reason, t("pl.share.exportFailed")));
    } finally {
      if (version === contextVersion.current) setSaving(false);
    }
  }

  async function reviewImport() {
    if (!repoId) return;
    const version = contextVersion.current;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const result = await api.importPipelineRules(repoId, { apply: false });
      if (version === contextVersion.current) setReview(result.imported);
    } catch (reason) {
      if (version === contextVersion.current) setError(message(reason, t("pl.share.importFailed")));
    } finally {
      if (version === contextVersion.current) setSaving(false);
    }
  }

  async function confirmImport() {
    if (!repoId || !review) return;
    const version = contextVersion.current;
    setSaving(true);
    setError("");
    try {
      const result = await api.importPipelineRules(repoId, { apply: true, document: { schemaVersion: 1, rules: review } });
      if (version !== contextVersion.current) return;
      setRules(result.rules);
      setNotice(t("pl.share.imported", { count: result.imported.length }));
      setReview(undefined);
    } catch (reason) {
      if (version === contextVersion.current) setError(message(reason, t("pl.share.importFailed")));
    } finally {
      if (version === contextVersion.current) setSaving(false);
    }
  }

  const effectiveMode = repository?.effectiveExecutionMode ?? app?.executionMode;
  return <section className="settingsSection" id="settings-section-automations" aria-labelledby="settings-automations-title">
    <h3 id="settings-automations-title" tabIndex={-1}>{t("settings.section.automations")}</h3>
    <div className="settingsCard">
      <HelpDisclosure>{t("pl.settings.description")}</HelpDisclosure>
      {error && <p className="formError" role="alert"><ErrorMessage error={error} /></p>}
      {app && <>
        <fieldset className="pipelineModes">
          <legend><MetaList items={[t("pl.mode.title"), t("pl.mode.appDefault")]} /></legend>
          {(["temporaryWorktree", "switchInPlace"] as const).map((mode) => <label key={mode} className="settingsCheck">
            <input type="radio" name="pipeline-app-mode" checked={app.executionMode === mode} onChange={() => void saveApp({ executionMode: mode })} />
            <span>{mode === "temporaryWorktree" ? t("pl.mode.worktree") : t("pl.mode.inPlace")}</span>
            <small className="cloneHelp">{mode === "temporaryWorktree" ? t("pl.mode.worktreeHelp") : t("pl.mode.inPlaceHelp")}</small>
          </label>)}
        </fieldset>
        {repository && <label className="settingsFieldStack">{t("pl.mode.thisRepository")}
          <SearchableSelect value={repository.executionMode ?? ""} onChange={(event) => void saveRepository({ executionMode: (event.target.value || null) as Mode | null })}>
            <option value="">{t("pl.mode.useDefault")}</option>
            <option value="temporaryWorktree">{t("pl.mode.worktree")}</option>
            <option value="switchInPlace">{t("pl.mode.inPlace")}</option>
          </SearchableSelect>
        </label>}
        {effectiveMode === "switchInPlace" && <label className="settingsFieldStack">{t("pl.dirty.title")}
          <SearchableSelect value={repository ? repository.inPlaceDirtyPolicy ?? "" : app.inPlaceDirtyPolicy} onChange={(event) => {
            const value = event.target.value as Policy | "";
            if (repository) void saveRepository({ inPlaceDirtyPolicy: value || null });
            else if (value) void saveApp({ inPlaceDirtyPolicy: value });
          }}>
            {repository && <option value="">{t("pl.mode.useDefault")}</option>}
            <option value="shelve">{t("pl.dirty.shelve")}</option>
            <option value="refuse">{t("pl.dirty.refuse")}</option>
          </SearchableSelect>
        </label>}
      </>}
    </div>
    <div className="settingsCard">
      <label className="settingsFieldStack">{t("pl.scope.label")}
        <SearchableSelect value={scope} disabled={saving || Boolean(editing) || Boolean(review)} onChange={(event) => { setScope(event.target.value as "global" | "project"); setNotice(""); setError(""); }}>
          <option value="global">{t("pl.scope.global")}</option>
          <option value="project" disabled={!repoId}>{t("pl.scope.project")}</option>
        </SearchableSelect>
      </label>
      <p className="settingsHint">{t(scope === "global" ? "pl.scope.globalHelp" : "pl.scope.projectHelp")}</p>
      <div className="settingsRow">
        <div className="settingsRowText"><span>{t("pl.rules.title")}</span></div>
        <div className="pipelineRuleActions">
          {scope === "project" && <><button className="quietButton compact" type="button" disabled={!rules || saving || Boolean(editing) || Boolean(review)} onClick={() => void exportToRepository()}>{t("pl.share.export")}</button>
          <button className="quietButton compact" type="button" disabled={!rules || saving || Boolean(editing) || Boolean(review)} onClick={() => void reviewImport()}>{t("pl.share.import")}</button></>}
          <button className="secondaryButton" type="button" disabled={!rules || Boolean(repoId && !projectRules) || saving || Boolean(editing) || Boolean(review)} onClick={() => startEditing(newPipelineRule(nextRuleId([...(globalRules ?? []), ...(projectRules ?? [])], scope === "global" ? "global" : "r")), true)}>{t("pl.rules.add")}</button>
        </div>
      </div>
      {notice && <p className="settingsHint" role="status">{notice}</p>}
      {review && <section className="pipelineImportReview" aria-label={t("pl.share.reviewTitle")}>
        <h4>{t("pl.share.reviewTitle")}</h4>
        <p className="cloneHelp">{t("pl.share.reviewHelp")}</p>
        {review.length === 0 ? <p className="cloneHelp">{t("pl.share.reviewEmpty")}</p> : <ul className="pipelineRuleList">
          {review.map((rule) => <li key={rule.ruleId}>
            <span aria-hidden="true">+</span>
            <div><strong>{rule.name}</strong><p className="cloneHelp monoText">{t("pl.rules.summary", { pattern: `${t(`pl.event.${rule.trigger.kind}`)}: ${rule.trigger.branchPattern}`, targets: [...rule.targets.map((target) => target.branch), ...(rule.commands ?? []).map((command) => `${command.program} ${JSON.stringify(command.args)} (${command.timeoutSeconds}s)`)].join(", ") })}</p></div>
            <span />
          </li>)}
        </ul>}
        <div className="settingsActions">
          <button className="quietButton" type="button" disabled={saving} onClick={() => setReview(undefined)}>{t("pl.editor.cancel")}</button>
          <button className="primaryButton" type="button" disabled={saving || review.length === 0} onClick={() => void confirmImport()}>{t("pl.share.confirm", { count: review.length })}</button>
        </div>
      </section>}
      {!repoId && scope === "project" && <p className="settingsHint">{t("pl.rules.needRepository")}</p>}
      {rules && rules.length === 0 && !editing && <p className="settingsHint">{t("pl.rules.empty")}</p>}
      {rules && <ul className="pipelineRuleList">
        {rules.map((rule, index) => <li key={rule.ruleId} data-hook-id={rule.ruleId}>
          <label className="settingsCheck"><input type="checkbox" aria-label={`${t("pl.rules.enabled")}: ${rule.name}`} checked={rule.enabled} disabled={saving} onChange={(event) => void saveRules(rules.map((other) => other.ruleId === rule.ruleId ? { ...other, enabled: event.target.checked } : other))} /></label>
          <div>
            <strong>{rule.name}</strong>
            <p className="cloneHelp monoText">{t("pl.rules.summary", { pattern: `${t(`pl.event.${rule.trigger.kind}`)}: ${rule.trigger.branchPattern}`, targets: [...rule.targets.map((target) => target.branch), ...(rule.commands ?? []).map((command) => `${command.program} ${JSON.stringify(command.args)} (${command.timeoutSeconds}s)`)].join(", ") })}</p>
            {hasProtectedTarget(rule) && <p className="cloneHelp">{t("pl.rules.askAlways")}</p>}
          </div>
          <div className="pipelineRuleActions">
            <button className="quietButton compact" type="button" disabled={saving || index === 0} aria-label={`${t("pl.rules.moveUp")}: ${rule.name}`} onClick={() => void saveRules(moveItem(rules, index, index - 1))}><UiIcon name="arrowUp" /></button>
            <button className="quietButton compact" type="button" disabled={saving || index === rules.length - 1} aria-label={`${t("pl.rules.moveDown")}: ${rule.name}`} onClick={() => void saveRules(moveItem(rules, index, index + 1))}><UiIcon name="arrowDown" /></button>
            <button className="quietButton compact" type="button" disabled={saving || Boolean(editing) || Boolean(review)} data-hook-edit onClick={() => startEditing(rule, false)}>{t("pl.rules.edit")}</button>
            <button className="quietButton compact" type="button" disabled={saving} onClick={() => void saveRules(rules.filter((other) => other.ruleId !== rule.ruleId))}>{t("pl.rules.delete")}</button>
          </div>
        </li>)}
      </ul>}
      {editing && rules && <PipelineRuleEditor
        key={editing.rule.ruleId}
        rule={editing.rule}
        otherRules={rules.filter((other) => other.ruleId !== editing.rule.ruleId)}
        localBranches={localBranches}
        remoteBranches={remoteBranches}
        saving={saving}
        error={editorError}
        onSave={(rule) => void saveEdited(rule)}
        onCancel={cancelEditing}
      />}
    </div>
  </section>;
}
