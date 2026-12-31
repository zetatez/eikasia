import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { confirmAction } from "../components/confirm";
import { Panel, EmptyState, LoadingRow } from "../components/Panel";
import { errorMessage, useRuntimeActions, useRuntimeSelector, shallowEqual } from "../state/runtime";
import { ErrorNote, useActiveSession } from "./common";

interface GitFile {
  path: string;
  status: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  renamed_from?: string | null;
  added: number;
  removed: number;
}
interface GitState {
  repo: boolean;
  branch: string | null;
  head: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  detached: boolean;
  in_rebase: boolean;
  cwd: string;
  files: GitFile[];
}
interface GitDiff { path: string; staged: boolean; diff: string; truncated: boolean; binary: boolean; }
interface GitCommit { sha: string; subject: string; author: string; date: string; refs: string; }
interface GitLog { commits: GitCommit[]; has_more: boolean; }
interface GitBranch { name: string; head: boolean; remote: boolean; upstream: string | null; }
interface GitShow { sha: string; subject: string; author: string; date: string; diff: string; truncated: boolean; binary: boolean; }
interface GitResult { ok: boolean; message: string; }

type Group = "staged" | "unstaged" | "untracked";
type FocusRegion = "files" | "diff" | "commits" | "branches";
interface FileRow {
  key: string; path: string; group: Group; staged: boolean; unstaged: boolean;
  untracked: boolean; status: string; added: number; removed: number; renamedFrom?: string | null;
}
interface FileSection { id: Group; label: string; rows: FileRow[]; }

const REGION_ORDER: FocusRegion[] = ["files", "diff", "commits", "branches"];

function statusGlyph(row: FileRow): string {
  if (row.group === "untracked") return "?";
  const letter = row.group === "staged" ? row.status[0] : row.status[1];
  return letter && letter !== " " ? letter : "•";
}

function GitDiffView({ diff, label }: { diff: string; label: string }) {
  let oldNo = 0;
  let newNo = 0;
  return (
    <pre className="git-diff" aria-label={label} tabIndex={0}>
      {diff.split("\n").map((line, index) => {
        let tone = "diff-context";
        if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff ")) tone = "diff-meta";
        else if (line.startsWith("@@")) {
          const m = /@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
          if (m) { oldNo = Number(m[1]); newNo = Number(m[2]); }
          tone = "diff-hunk";
        } else if (line.startsWith("+")) { tone = "diff-add"; newNo += 1; }
        else if (line.startsWith("-")) { tone = "diff-del"; oldNo += 1; }
        else if (line.startsWith(" ")) { oldNo += 1; newNo += 1; }
        const oldCell = tone === "diff-del" ? oldNo : tone === "diff-context" ? oldNo - 1 : "";
        const newCell = tone === "diff-add" ? newNo : tone === "diff-context" ? newNo - 1 : "";
        return (
          <span key={index} className={`git-diff-line diff-${tone}`}>
            <span className="git-diff-num" aria-hidden="true">{oldCell || ""}</span>
            <span className="git-diff-num" aria-hidden="true">{newCell || ""}</span>
            <span className="git-diff-text">{line || " "}</span>
          </span>
        );
      })}
    </pre>
  );
}

export function GitPanel({ context }: { context: Record<string, unknown> }) {
  const { rpc, closePanel, toast, notifyError } = useRuntimeActions();
  const active = useActiveSession();
  const sessionId = (typeof context.sessionId === "string" ? context.sessionId : null) ?? active.sessionId;
  const session = useRuntimeSelector(
    (s) => s.sessions.find((item) => item.id === sessionId) ?? null,
  );

  const [stateData, setStateData] = useState<GitState | null>(null);
  const [log, setLog] = useState<GitLog | null>(null);
  const [branches, setBranches] = useState<GitBranch[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [viewStaged, setViewStaged] = useState(false);
  const [previewMode, setPreviewMode] = useState<"file" | "commit">("file");
  const [selectedCommit, setSelectedCommit] = useState<string | null>(null);
  const [diff, setDiff] = useState<GitDiff | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [showInfo, setShowInfo] = useState(false);
  const [commitMessage, setCommitMessage] = useState("");
  const [amend, setAmend] = useState(false);
  const [newBranch, setNewBranch] = useState("");
  const [region, setRegion] = useState<FocusRegion>("files");
  const [helpOpen, setHelpOpen] = useState(false);

  const panelRef = useRef<HTMLElement | null>(null);

  const refresh = useCallback(() => setTick((v) => v + 1), []);

  // Load repository state, log and branches together; guards unmount/session switch.
  useEffect(() => {
    if (!sessionId) return;
    let alive = true;
    setLoading(true);
    setError(null);
    Promise.all([
      rpc<GitState>("git.state", { session_id: sessionId }),
      rpc<GitLog>("git.log", { session_id: sessionId, limit: 30 }),
      rpc<GitBranch[]>("git.branches", { session_id: sessionId }).catch(() => [] as GitBranch[]),
    ])
      .then(([state, logResult, branchList]) => {
        if (!alive) return;
        setStateData(state);
        setLog(logResult);
        setBranches(Array.isArray(branchList) ? branchList : []);
        setSelectedKey((prev) => {
          const keys = state.files.flatMap((f) => [
            f.staged ? `staged:${f.path}` : null,
            f.untracked ? `untracked:${f.path}` : f.unstaged ? `unstaged:${f.path}` : null,
          ]).filter(Boolean) as string[];
          if (prev && keys.includes(prev)) return prev;
          return keys[0] ?? null;
        });
      })
      .catch((err) => {
        if (alive) setError(errorMessage(err));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => { alive = false; };
  }, [sessionId, tick, rpc]);

  const sections: FileSection[] = useMemo(() => {
    const files = stateData?.files ?? [];
    const staged: FileRow[] = [];
    const unstaged: FileRow[] = [];
    const untracked: FileRow[] = [];
    for (const file of files) {
      if (file.staged) {
        staged.push({
          key: `staged:${file.path}`, path: file.path, group: "staged", staged: true, unstaged: false,
          untracked: false, status: file.status, added: file.added, removed: file.removed, renamedFrom: file.renamed_from,
        });
      }
      if (file.untracked) {
        untracked.push({
          key: `untracked:${file.path}`, path: file.path, group: "untracked", staged: false, unstaged: true,
          untracked: true, status: file.status, added: file.added, removed: file.removed,
        });
      } else if (file.unstaged) {
        unstaged.push({
          key: `unstaged:${file.path}`, path: file.path, group: "unstaged", staged: false, unstaged: true,
          untracked: false, status: file.status, added: file.added, removed: file.removed, renamedFrom: file.renamed_from,
        });
      }
    }
    return [
      { id: "staged", label: "Staged", rows: staged },
      { id: "unstaged", label: "Unstaged", rows: unstaged },
      { id: "untracked", label: "Untracked", rows: untracked },
    ];
  }, [stateData]);

  const allRows = useMemo(() => sections.flatMap((s) => s.rows), [sections]);
  const selectedRow = useMemo(
    () => allRows.find((row) => row.key === selectedKey) ?? null,
    [allRows, selectedKey],
  );

  // Fetch the diff for the selected file row (or chosen commit).
  useEffect(() => {
    if (!sessionId) return;
    if (previewMode === "commit") {
      if (!selectedCommit) { setDiff(null); return; }
      let alive = true;
      setDiffLoading(true);
      rpc<GitShow>("git.show", { session_id: sessionId, sha: selectedCommit })
        .then((show) => {
          if (!alive) return;
          setDiff({
            path: show.subject || show.sha,
            staged: true,
            diff: show.diff,
            truncated: show.truncated,
            binary: show.binary,
          });
        })
        .catch((err) => { if (alive) setActionError(errorMessage(err)); })
        .finally(() => { if (alive) setDiffLoading(false); });
      return () => { alive = false; };
    }
    if (!selectedRow) { setDiff(null); return; }
    let alive = true;
    setDiffLoading(true);
    setActionError(null);
    const staged = selectedRow.group === "staged" || viewStaged;
    rpc<GitDiff>("git.diff", { session_id: sessionId, path: selectedRow.path, staged })
      .then((result) => { if (alive) setDiff(result); })
      .catch((err) => { if (alive) setActionError(errorMessage(err)); })
      .finally(() => { if (alive) setDiffLoading(false); });
    return () => { alive = false; };
  }, [sessionId, selectedRow, viewStaged, previewMode, selectedCommit, tick, rpc]);

  // Keyboard-first navigation (j/k, Space, u, c, r, ?, Tab, Esc, Enter).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) {
        if (event.key === "Escape" && target.tagName !== "TEXTAREA") (target as HTMLElement).blur();
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (helpOpen) { if (event.key === "Escape" || event.key === "?") { event.preventDefault(); setHelpOpen(false); } return; }
      const key = event.key;
      if (key === "j" || key === "ArrowDown") {
        event.preventDefault();
        if (region === "files") {
          const idx = allRows.findIndex((r) => r.key === selectedKey);
          if (idx + 1 < allRows.length) { setPreviewMode("file"); setSelectedKey(allRows[idx + 1].key); }
        } else if (region === "commits" && log) {
          const idx = log.commits.findIndex((c) => c.sha === selectedCommit);
          if (idx + 1 < log.commits.length) { setPreviewMode("commit"); setSelectedCommit(log.commits[idx + 1].sha); }
        } else if (region === "branches") {
          const idx = branches.findIndex((b) => b.name === branches.find((x) => x.head)?.name);
          void idx;
        }
      } else if (key === "k" || key === "ArrowUp") {
        event.preventDefault();
        if (region === "files") {
          const idx = allRows.findIndex((r) => r.key === selectedKey);
          if (idx > 0) { setPreviewMode("file"); setSelectedKey(allRows[idx - 1].key); }
        } else if (region === "commits" && log) {
          const idx = log.commits.findIndex((c) => c.sha === selectedCommit);
          if (idx > 0) { setPreviewMode("commit"); setSelectedCommit(log.commits[idx - 1].sha); }
        }
      } else if (key === "Tab") {
        event.preventDefault();
        const idx = REGION_ORDER.indexOf(region);
        setRegion(REGION_ORDER[(idx + 1) % REGION_ORDER.length]);
      } else if (key === " " || key === "Enter") {
        if (event.target instanceof HTMLButtonElement) return;
        event.preventDefault();
        if (region === "files") {
          if (selectedRow) {
            if (selectedRow.group === "staged") void unstage(selectedRow);
            else void stage(selectedRow);
          }
        } else if (region === "commits" && log) {
          const sha = selectedCommit ?? log.commits[0]?.sha ?? null;
          if (sha) { setPreviewMode("commit"); setSelectedCommit(sha); }
        } else if (region === "branches") {
          const branch = branches.find((b) => !b.remote && !b.head);
          if (branch) void checkout(branch.name);
        }
      } else if (key === "u") {
        event.preventDefault();
        if (selectedRow) void unstage(selectedRow);
      } else if (key === "c") {
        event.preventDefault();
        const area = panelRef.current?.querySelector<HTMLTextAreaElement>(".git-commit-input");
        area?.focus();
      } else if (key === "r") {
        event.preventDefault();
        refresh();
        setStatusMessage("Refreshed");
      } else if (key === "?") {
        event.preventDefault();
        setHelpOpen((v) => !v);
      } else if (key === "Escape") {
        event.preventDefault();
        if (helpOpen) setHelpOpen(false);
        else if (document.fullscreenElement) void document.exitFullscreen();
        else closePanel();
      } else if (key === "1") { setRegion("files"); }
      else if (key === "2") { setRegion("commits"); }
      else if (key === "3") { setRegion("branches"); }
      else if (key === "s" && (event.shiftKey)) { event.preventDefault(); setViewStaged((v) => !v); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [region, selectedKey, selectedRow, selectedCommit, log, branches, allRows, helpOpen, closePanel], );

  const runAction = async (label: string, action: () => Promise<GitResult | void>, refreshAfter = true) => {
    setBusy(label);
    setActionError(null);
    try {
      const result = await action();
      if (result && typeof result === "object" && "message" in result) {
        setStatusMessage(result.message);
        toast("success", result.message);
      }
      if (refreshAfter) refresh();
    } catch (err) {
      setActionError(errorMessage(err));
      notifyError(err, label);
    } finally {
      setBusy(null);
    }
  };

  const stage = (row: FileRow) => runAction(`stage ${row.path}`, async () => {
    if (!sessionId) return;
    return rpc<GitResult>("git.stage", { session_id: sessionId, path: row.path });
  });

  const unstage = (row: FileRow) => runAction(`unstage ${row.path}`, async () => {
    if (!sessionId) return;
    return rpc<GitResult>("git.unstage", { session_id: sessionId, path: row.path });
  });

  const discard = async (row: FileRow) => {
    if (!sessionId) return;
    const ok = await confirmAction({
      title: "Discard changes",
      message: `Discard all changes in ${row.path}? This cannot be undone.`,
      confirmLabel: "Discard",
      danger: true,
    });
    if (!ok) return;
    await runAction(`discard ${row.path}`, async () =>
      rpc<GitResult>("git.discard", { session_id: sessionId, path: row.path }),
    );
  };

  const commit = () => runAction("commit", async () => {
    if (!sessionId) return;
    if (!commitMessage.trim()) {
      setActionError("Commit message must not be empty");
      return;
    }
    const result = await rpc<GitResult>("git.commit", {
      session_id: sessionId,
      message: commitMessage.trim(),
      amend,
    });
    setCommitMessage("");
    setAmend(false);
    return result;
  });

  const checkout = async (name: string) => {
    if (!sessionId) return;
    const dirty = (stateData?.files.length ?? 0) > 0;
    if (dirty) {
      const ok = await confirmAction({
        title: "Switch branch",
        message: `Switch to ${name}? Uncommitted changes may block or follow the switch.`,
        confirmLabel: "Switch",
      });
      if (!ok) return;
    }
    await runAction(`checkout ${name}`, async () =>
      rpc<GitResult>("git.checkout", { session_id: sessionId, name }),
    );
  };

  const createBranch = () => runAction("create branch", async () => {
    if (!sessionId) return;
    if (!newBranch.trim()) { setActionError("Branch name must not be empty"); return; }
    const result = await rpc<GitResult>("git.branch.create", { session_id: sessionId, name: newBranch.trim() });
    setNewBranch("");
    return result;
  });

  if (!sessionId) {
    return (
      <Panel title="Git" onClose={closePanel}>
        <EmptyState title="No active thread" body="Focus a thread to inspect its repository." />
      </Panel>
    );
  }

  const repo = stateData?.repo ?? false;
  const branch = stateData?.branch ?? (stateData?.detached ? `detached @ ${stateData.head ?? ""}` : null);

  return (
    <Panel
      title="Git"
      subtitle={session?.name}
      size="wide"
      className="git-panel"
      onClose={closePanel}
      footer={
        <div className="row gap-sm wrap align-center">
          <button type="button" className="ghost" onClick={refresh} disabled={loading || busy !== null}>
            Refresh (r)
          </button>
          <button type="button" className="ghost" onClick={() => setHelpOpen((v) => !v)} aria-label="Toggle git key help">
            ? Keys
          </button>
          <label className="checkbox-row">
            <input type="checkbox" checked={amend} onChange={(event) => setAmend(event.target.checked)} />
            <span>Amend</span>
          </label>
          <button type="button" className="primary" onClick={() => void commit()} disabled={busy !== null || !commitMessage.trim() || !repo}>
            {busy === "commit" ? "Committing…" : "Commit"}
          </button>
        </div>
      }
    >
      <ErrorNote message={actionError ?? error} />
      <div className="git-topbar" role="status" aria-live="polite">
        <div className="row gap-sm align-center wrap">
          <span className="badge badge-accent git-branch" title={stateData?.upstream ?? undefined}>
            {branch ?? (repo ? "no branch" : "not a git repository")}
          </span>
          {stateData?.ahead || stateData?.behind ? (
            <span className="git-ahead-behind mono small" aria-label={`${stateData.ahead} ahead, ${stateData.behind} behind`}>
              ↑{stateData.ahead} ↓{stateData.behind}
            </span>
          ) : null}
          {stateData?.in_rebase ? <span className="badge badge-warn">rebase</span> : null}
          {stateData ? (
            <span className="muted small mono git-cwd" title={stateData.cwd}>{stateData.cwd}</span>
          ) : null}
          {statusMessage ? <span className="muted small" aria-live="polite">{statusMessage}</span> : null}
        </div>
        <div className="row gap-sm align-center">
          <button type="button" className="ghost small-button" onClick={() => setShowInfo((v) => !v)} aria-expanded={showInfo}>
            Info
          </button>
        </div>
      </div>
      {showInfo ? (
        <div className="git-info muted small">
          <span>HEAD {stateData?.head ?? "—"}</span>
          <span>Upstream {stateData?.upstream ?? "none"}</span>
          <span>{stateData?.files.length ?? 0} changed file(s)</span>
        </div>
      ) : null}

      {loading && !stateData ? <LoadingRow label="Reading git status…" /> : null}
      {!loading && !repo && !error ? (
        <EmptyState title="Not a git repository" body="The thread working directory is not inside a Git work tree." />
      ) : null}

      {repo ? (
        <div className="git-layout">
          <div className="git-column git-files-column" data-region={region === "files" ? "active" : undefined}>
            <div className="git-section-head">
              <strong>Changes</strong>
              <span className="muted small">{allRows.length}</span>
              <span className="git-spacer" />
              <button type="button" className="ghost tiny" onClick={() => setRegion("files")}>Focus</button>
            </div>
            <div className="git-file-list" role="listbox" aria-label="Changed files" tabIndex={0}>
              {allRows.length === 0 ? (
                <EmptyState title="Working tree clean" body="No staged, unstaged or untracked changes." />
              ) : null}
              {sections.map((section) =>
                section.rows.length === 0 ? null : (
                  <div key={section.id} className="git-group" role="group" aria-label={section.label}>
                    <div className="git-group-label muted tiny">{section.label} ({section.rows.length})</div>
                    {section.rows.map((row) => {
                      const selected = row.key === selectedKey;
                      return (
                        <div
                          key={row.key}
                          role="option"
                          aria-selected={selected}
                          tabIndex={0}
                          className={`git-file-row${selected ? " selected" : ""}${row.group === "staged" ? " staged" : ""}${row.group === "untracked" ? " untracked" : ""}`}
                          onClick={() => { setPreviewMode("file"); setSelectedKey(row.key); setRegion("files"); }}
                          onKeyDown={(event) => {
                            if (event.key === "Enter") { event.preventDefault(); setPreviewMode("file"); setSelectedKey(row.key); }
                            if (event.key === " ") {
                              event.preventDefault();
                              if (row.group === "staged") void unstage(row); else void stage(row);
                            }
                          }}
                        >
                          <span className={`git-status git-status-${statusGlyph(row).toLowerCase()}`} aria-hidden="true">{statusGlyph(row)}</span>
                          <span className="git-file-path mono" title={row.path}>{row.path}</span>
                          {row.added || row.removed ? (
                            <span className="git-file-stats mono tiny">
                              <span className="git-add">+{row.added}</span>
                              <span className="git-del">-{row.removed}</span>
                            </span>
                          ) : null}
                          <span className="git-row-actions">
                            {row.group === "staged" ? (
                              <button type="button" className="ghost tiny" aria-label={`Unstage ${row.path}`} disabled={busy !== null} onClick={(e) => { e.stopPropagation(); void unstage(row); }}>−</button>
                            ) : (
                              <button type="button" className="ghost tiny" aria-label={`Stage ${row.path}`} disabled={busy !== null} onClick={(e) => { e.stopPropagation(); void stage(row); }}>+</button>
                            )}
                            <button type="button" className="ghost tiny danger-text" aria-label={`Discard ${row.path}`} disabled={busy !== null} onClick={(e) => { e.stopPropagation(); void discard(row); }}>↺</button>
                          </span>
                        </div>
                      );
                    })}
                  </div>
                ),
              )}
            </div>

            <div className="git-commit-box">
              <textarea
                className="git-commit-input"
                aria-label="Commit message"
                placeholder="Commit message (press c to focus, Ctrl+Enter to commit)"
                rows={3}
                value={commitMessage}
                onChange={(event) => setCommitMessage(event.target.value)}
                onKeyDown={(event) => {
                  if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                    event.preventDefault();
                    void commit();
                  }
                }}
              />
            </div>
          </div>

          <div className="git-column git-diff-column" data-region={region === "diff" ? "active" : undefined}>
            <div className="git-section-head">
              <strong>{previewMode === "commit" ? "Commit diff" : "Diff"}</strong>
              <span className="git-spacer" />
              <div className="segmented" role="group" aria-label="Diff side">
                <button type="button" className={!viewStaged ? "active" : ""} aria-pressed={!viewStaged} onClick={() => { setPreviewMode("file"); setViewStaged(false); }}>Unstaged</button>
                <button type="button" className={viewStaged ? "active" : ""} aria-pressed={viewStaged} onClick={() => { setPreviewMode("file"); setViewStaged(true); }}>Staged</button>
              </div>
              <button type="button" className="ghost tiny" onClick={() => setRegion("diff")}>Focus</button>
            </div>
            <div className="git-diff-body" tabIndex={0} aria-label="Diff preview">
              {diffLoading ? <LoadingRow label="Loading diff…" /> : null}
              {!diffLoading && !diff ? (
                <EmptyState title="No diff" body={selectedRow ? "This side has no textual changes." : "Select a file to preview its diff."} />
              ) : null}
              {!diffLoading && diff?.binary ? <p className="muted small">Binary or large change; textual diff omitted.</p> : null}
              {!diffLoading && diff ? <GitDiffView diff={diff.diff} label={`Diff for ${diff.path}`} /> : null}
              {diff?.truncated ? <p className="muted small">Diff truncated for size.</p> : null}
            </div>
          </div>

          <div className="git-column git-side-column">
            <div className="git-section-head" data-region={region === "commits" ? "active" : undefined}>
              <strong>Commits</strong>
              <span className="git-spacer" />
              <button type="button" className="ghost tiny" onClick={() => setRegion("commits")}>Focus</button>
            </div>
            <div className="git-commit-list" role="listbox" aria-label="Recent commits" tabIndex={0}>
              {(log?.commits ?? []).length === 0 ? <p className="muted small">No commits yet</p> : null}
              {(log?.commits ?? []).map((item) => (
                <button
                  key={item.sha}
                  type="button"
                  role="option"
                  aria-selected={selectedCommit === item.sha}
                  className={`git-commit-row${selectedCommit === item.sha ? " selected" : ""}`}
                  onClick={() => { setPreviewMode("commit"); setSelectedCommit(item.sha); setRegion("commits"); }}
                >
                  <span className="git-sha mono">{item.sha}</span>
                  <span className="git-subject">{item.subject}</span>
                  <span className="git-meta muted tiny">{item.author} · {item.date}</span>
                </button>
              ))}
              {log?.has_more ? <p className="muted tiny">More commits available</p> : null}
            </div>

            <div className="git-section-head" data-region={region === "branches" ? "active" : undefined}>
              <strong>Branches</strong>
              <span className="git-spacer" />
              <button type="button" className="ghost tiny" onClick={() => setRegion("branches")}>Focus</button>
            </div>
            <div className="git-branch-list" role="listbox" aria-label="Branches" tabIndex={0}>
              {branches.length === 0 ? <p className="muted small">No branches yet</p> : null}
              {branches.map((item) => (
                <button
                  key={`${item.remote ? "r" : "l"}:${item.name}`}
                  type="button"
                  role="option"
                  aria-selected={item.head}
                  className={`git-branch-row${item.head ? " selected" : ""}`}
                  disabled={busy !== null}
                  onClick={() => { if (!item.head) void checkout(item.name); }}
                >
                  <span className="mono">{item.head ? "●" : item.remote ? "○" : "○"}</span>
                  <span className="git-branch-name mono">{item.name}</span>
                  {item.remote ? <span className="badge badge-neutral tiny">remote</span> : null}
                  {item.head ? <span className="badge badge-ok tiny">HEAD</span> : null}
                </button>
              ))}
            </div>
            <div className="git-branch-create row gap-sm">
              <input
                className="grow-input"
                aria-label="New branch name"
                placeholder="new branch name"
                value={newBranch}
                onChange={(event) => setNewBranch(event.target.value)}
                onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void createBranch(); } }}
              />
              <button type="button" className="ghost small-button" disabled={busy !== null || !newBranch.trim()} onClick={() => void createBranch()}>
                {busy === "create branch" ? "Creating…" : "Create"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {helpOpen ? (
        <div className="git-help" role="dialog" aria-label="Git key help">
          <h3>Git keys</h3>
          <ul className="muted small">
            <li><kbd>j</kbd>/<kbd>k</kbd> or arrows: move through files and commits</li>
            <li><kbd>Space</kbd>/<kbd>Enter</kbd>: stage, unstage, or preview commit</li>
            <li><kbd>u</kbd>: unstage selected file</li>
            <li><kbd>Tab</kbd>: cycle files / diff / commits / branches</li>
            <li><kbd>Shift</kbd>+<kbd>s</kbd>: toggle staged/unstaged diff</li>
            <li><kbd>c</kbd>: focus commit message · <kbd>Ctrl</kbd>+<kbd>Enter</kbd>: commit</li>
            <li><kbd>r</kbd>: refresh · <kbd>?</kbd>: toggle this help · <kbd>Esc</kbd>: close</li>
          </ul>
        </div>
      ) : null}
    </Panel>
  );
}
