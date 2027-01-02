import { useEffect, useMemo, useRef, useState } from "react";
import type { Event as SessionEvent, Session } from "../../../clients/ts/src/index.ts";
import { useCommandRunner } from "../commandRunner";
import { contributionCommandDefs } from "../plugins/contributions";
import { Panel } from "../components/Panel";
import { TranscriptIcon } from "../transcript/icons";
import { errorMessage, shallowEqual, useRuntimeActions, useRuntimeSelector } from "../state/runtime";
import { applyColorscheme, INHERIT_THEME } from "../theme";
import {
  agentItems,
  commandItems,
  coordinatorItems,
  defaultCommandCatalog,
  diffItems,
  diffPreviewTail,
  editorItems,
  currentEffort,
  effortLevelsForModel,
  effortItems,
  effortSelectionFor,
  filteredItemsScored,
  gitHelpItems,
  interruptItems,
  isHeaderItem,
  messageActionItems,
  mcpItems,
  modeItems,
  modelItems,
  PICKER_HINTS,
  PICKER_TITLES,
  pickerKindForMode,
  pickerShowsPreview,
  pickerTakesMarks,
  pickedHunkPatch,
  projectGroups,
  projectItems,
  previewHead,
  previewTail,
  revertConfirmItems,
  rewindScopeItems,
  sessionPreview,
  sessionRows,
  skillItems,
  subagentItems,
  subagentPreview,
  subagentRows,
  taskItems,
  themeItems,
  timelineEventsFromTranscript,
  timelineItems,
  todoItems,
  truncate,
  type PickerAgent,
  type PickerItem,
  type PickerMcpServer,
  type PickerMode,
  type PickerModelInfo,
  type PickerProjectCounts,
  type PickerSession,
  type PickerSubagent,
  type PickerTask,
  type PickerTaskLease,
  type PickerTodo,
} from "./pickerModel";

interface PreviewState {
  key: string | null;
  text: string | null;
  error: string | null;
  loading: boolean;
}

const EMPTY_PREVIEW: PreviewState = { key: null, text: null, error: null, loading: false };

interface OpenOptions {
  dataKind?: string;
  query?: string;
  scope?: string | null;
  staged?: boolean;
  plugin?: { plugin: string; id: string; title: string };
  seq?: number | null;
  selected?: number;
}

const DATA_MODES: Record<string, string> = {
  files: "files",
  images: "images",
  grep: "grep",
  git: "git",
};

function normalizeMode(context: Record<string, unknown>): { mode: PickerMode; dataKind: string } {
  const rawMode = typeof context.mode === "string" ? context.mode : "";
  const rawKind = typeof context.kind === "string" ? context.kind : "";
  if (rawMode === "data" || rawMode === "") {
    if (rawKind === "commands") return { mode: "data", dataKind: "commands" };
    if (rawKind === "skills") return { mode: "data", dataKind: "skills" };
    if (rawKind in DATA_MODES) return { mode: "data", dataKind: DATA_MODES[rawKind] };
    if (rawKind) return { mode: rawKind as PickerMode, dataKind: "files" };
    return { mode: "data", dataKind: "files" };
  }
  if (rawMode === "files" || rawMode === "images" || rawMode === "grep" || rawMode === "git") {
    return { mode: "data", dataKind: rawMode };
  }
  return { mode: rawMode as PickerMode, dataKind: rawKind || "files" };
}

function sourceMode(context: Record<string, unknown>, mode: PickerMode): PickerMode {
  return mode === "data" && typeof context.kind === "string" && context.kind === "git" ? "data" : mode;
}

function splitModelVariant(selection: string): { base: string; variant: string | null } {
  const at = selection.lastIndexOf("#");
  if (at < 0) return { base: selection, variant: null };
  const variant = selection.slice(at + 1);
  if (!variant) return { base: selection, variant: null };
  return { base: selection.slice(0, at), variant };
}

function modeLabel(mode: string): string {
  return mode.charAt(0).toUpperCase() + mode.slice(1);
}

function selectableAfter(selectable: boolean[], target: number, direction: number): number {
  const len = selectable.length;
  if (len === 0) return 0;
  const step = direction < 0 ? -1 : 1;
  let pos = ((target % len) + len) % len;
  for (let i = 0; i < len; i++) {
    if (selectable[pos]) return pos;
    pos = (((pos + step) % len) + len) % len;
  }
  return pos;
}

function taskStatus(tasks: PickerTask[], leases: PickerTaskLease[]): string {
  if (tasks.length === 0) return "tasks: the project has no tasks yet";
  const running = tasks.filter((task) => task.state === "running").length;
  const queued = tasks.filter((task) => task.state === "queued").length;
  return `tasks: ${tasks.length} total · ${running} running · ${queued} queued · ${leases.length} path(s) leased`;
}

function mcpStatus(servers: PickerMcpServer[]): string {
  if (servers.length === 0) return "no MCP servers configured (see [mcp.servers])";
  return servers
    .map((server) =>
      !server.enabled
        ? `${server.name}: disabled`
        : server.error
          ? `${server.name}: error — ${truncate(server.error, 60)}`
          : `${server.name}: ${server.tools} tool(s)`,
    )
    .join(" · ");
}

function todoStatus(items: PickerTodo[]): string {
  if (items.length === 0) return "no tasks";
  const done = items.filter((item) => item.status === "completed").length;
  const active =
    items.find((item) => item.status === "in_progress") ?? items.find((item) => item.status === "pending");
  return active
    ? `todos ${done}/${items.length} · in progress: ${active.content}`
    : `todos ${done}/${items.length} · all done`;
}

export function PickerPanel({ context }: { context: Record<string, unknown> }) {
  const state = useRuntimeSelector(
    (s) => ({
      activeCwd: s.activeCwd,
      config: s.config,
      customCommands: s.customCommands,
      pluginCommands: s.pluginCommands,
      pluginContributions: s.pluginContributions,
      projectCounts: s.projectCounts,
      projects: s.projects,
      sessions: s.sessions,
      transcripts: s.transcripts,
      workspaces: s.workspaces,
    }),
    shallowEqual,
  );
  const {
    dispatch,
    prefs,
    setColorscheme,
    setEditor,
    rpc,
    closePanel,
    openText,
    openSession,
    addPane,
    focusPane,
    reloadTranscript,
    refreshSessions,
    setStatus,
    setError,
    toast,
    notifyError,
    applyPluginUiActionResult,
  } = useRuntimeActions();
  const { runSlash, catalog } = useCommandRunner();

  const stateRef = useRef(state);
  stateRef.current = state;
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const contextRef = useRef(context);
  contextRef.current = context;

  const normalized = normalizeMode(context);
  const [mode, setMode] = useState<PickerMode>(normalized.mode);
  const [dataKind, setDataKind] = useState(normalized.dataKind);
  const [query, setQuery] = useState(typeof context.query === "string" ? context.query : "");
  const [items, setItems] = useState<PickerItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState(0);
  const [marks, setMarks] = useState<string[]>([]);
  const [preview, setPreview] = useState<PreviewState>(EMPTY_PREVIEW);
  const [pendingRewind, setPendingRewind] = useState<number | null>(null);
  const [pendingMessageSeq, setPendingMessageSeq] = useState<number | null>(
    typeof context.seq === "number" ? context.seq : null,
  );
  const [pluginProvider, setPluginProvider] = useState<{ plugin: string; id: string; title: string } | null>(null);
  const [scope, setScope] = useState<string | null>(null);
  const [diffStaged, setDiffStaged] = useState(context.staged === true);
  const [mcpServers, setMcpServers] = useState<PickerMcpServer[]>([]);
  const [mcpConnecting, setMcpConnecting] = useState<Set<string>>(new Set());
  const [modelCatalog, setModelCatalog] = useState<PickerModelInfo[]>([]);

  const kind = pickerKindForMode(mode, dataKind);
  const modeRef = useRef<PickerMode>(mode);
  modeRef.current = mode;
  const kindRef = useRef(kind);
  kindRef.current = kind;
  const dataKindRef = useRef(dataKind);
  dataKindRef.current = dataKind;
  const queryRef = useRef(query);
  queryRef.current = query;
  const pluginRef = useRef(pluginProvider);
  pluginRef.current = pluginProvider;
  const pendingRewindRef = useRef(pendingRewind);
  pendingRewindRef.current = pendingRewind;
  const pendingMessageSeqRef = useRef(pendingMessageSeq);
  pendingMessageSeqRef.current = pendingMessageSeq;
  const previewRef = useRef(preview);
  previewRef.current = preview;
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const diffStagedRef = useRef(diffStaged);
  diffStagedRef.current = diffStaged;
  const mcpServersRef = useRef(mcpServers);
  mcpServersRef.current = mcpServers;
  const modelsRef = useRef(modelCatalog);
  modelsRef.current = modelCatalog;
  const mcpConfirmedRef = useRef<Record<string, boolean>>({});
  const generationRef = useRef(0);
  const previewReqRef = useRef(0);
  const queryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mcpTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const boardsRef = useRef<Record<string, { tasks: PickerTask[]; leases: PickerTaskLease[] }>>({});
  const themeBackupRef = useRef<{ colorscheme: string | null } | null>(null);
  const themePreviewFrameRef = useRef<number | ReturnType<typeof setTimeout> | null>(null);
  const pendingThemeRef = useRef<{ target: string | null } | null>(null);
  const visibleRef = useRef<{
    items: PickerItem[];
    values: string[];
    sessions: PickerSession[];
    agents: PickerSubagent[];
  }>({ items: [], values: [], sessions: [], agents: [] });
  const inputRef = useRef<HTMLInputElement | null>(null);

  const focusedSession = (): PickerSession | null => {
    const current = stateRef.current;
    const ctxId = typeof contextRef.current.sessionId === "string" ? contextRef.current.sessionId : null;
    const workspace = current.workspaces[current.activeCwd];
    const id =
      ctxId && current.sessions.some((item) => item.id === ctxId)
        ? ctxId
        : workspace?.focused && current.sessions.some((item) => item.id === workspace.focused)
          ? workspace.focused
          : null;
    if (!id) return null;
    return (current.sessions.find((item) => item.id === id) as unknown as PickerSession) ?? null;
  };
  const focusedSessionRef = useRef(focusedSession);
  focusedSessionRef.current = focusedSession;
  const lastFocused = () => focusedSessionRef.current();

  useEffect(() => {
    const timer = setTimeout(() => inputRef.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, []);

  const clearQueryTimer = () => {
    if (queryTimerRef.current) {
      clearTimeout(queryTimerRef.current);
      queryTimerRef.current = null;
    }
  };

  const cancelThemePreview = () => {
    if (themePreviewFrameRef.current !== null) {
      if (typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(themePreviewFrameRef.current as number);
      } else {
        clearTimeout(themePreviewFrameRef.current as ReturnType<typeof setTimeout>);
      }
      themePreviewFrameRef.current = null;
    }
    pendingThemeRef.current = null;
  };

  const restoreThemeBackup = () => {
    cancelThemePreview();
    const backup = themeBackupRef.current;
    if (!backup) return;
    themeBackupRef.current = null;
    applyColorscheme(stateRef.current.config, backup.colorscheme);
  };

  const visibleFor = (
    nextMode: PickerMode,
    nextKind: ReturnType<typeof pickerKindForMode>,
    nextQuery: string,
    nextMarks: string[],
    nextScope: string | null,
  ) => {
    const current = stateRef.current;
    if (nextMode === "sessions") {
      const workspace = current.workspaces[current.activeCwd];
      const rows = sessionRows({
        sessions: current.sessions as unknown as PickerSession[],
        projects: current.projects,
        workspaceSessions: workspace?.sessions ?? [],
        marks: new Set(nextMarks),
        scope: nextScope,
        query: nextQuery,
        focusedId: workspace?.focused ?? null,
      });
      return {
        items: rows.items,
        values: rows.rowSessions.map((session) => session.id),
        sessions: rows.rowSessions,
        agents: [] as PickerSubagent[],
      };
    }
    if (nextMode === "subagent-activity") {
      const focused = lastFocused();
      const transcript = focused ? current.transcripts[focused.id] : undefined;
      const rows = subagentRows((transcript?.subagents ?? {}) as unknown as Record<string, PickerSubagent>, nextQuery);
      return {
        items: rows.items,
        values: rows.agents.map((agent) => agent.id),
        sessions: [] as PickerSession[],
        agents: rows.agents,
      };
    }
    const { rows, scores } = filteredItemsScored(nextKind, itemsRef.current, nextQuery, {
      sessions: current.sessions as unknown as PickerSession[],
      projects: current.projects,
    });
    return {
      items: rows.map((index) => itemsRef.current[index]),
      values: rows.map((index) => itemsRef.current[index].value),
      sessions: [] as PickerSession[],
      agents: [] as PickerSubagent[],
      scores: rows.map((index) => scores[index] ?? 0),
    };
  };
  const itemsRef = useRef(items);
  itemsRef.current = items;

  const refreshVisibleRef = () => {
    visibleRef.current = visibleFor(
      modeRef.current,
      kindRef.current,
      queryRef.current,
      marksRef.current,
      scopeRef.current,
    );
  };
  const marksRef = useRef(marks);
  marksRef.current = marks;

  const previewThemeSelection = (nextSelected?: number) => {
    if (kindRef.current !== "themes") return;
    const backup = themeBackupRef.current;
    if (!backup) return;
    const visible = visibleFor("themes", "themes", queryRef.current, [], null).items;
    const sel = nextSelected ?? selectedRef.current;
    const item = visible.length ? visible[Math.min(Math.max(sel, 0), visible.length - 1)] : null;
    pendingThemeRef.current = { target: item ? item.value : backup.colorscheme };
    if (themePreviewFrameRef.current !== null) return;
    const flush = () => {
      themePreviewFrameRef.current = null;
      const pending = pendingThemeRef.current;
      pendingThemeRef.current = null;
      if (!pending) return;
      if (kindRef.current !== "themes" || !themeBackupRef.current) return;
      applyColorscheme(stateRef.current.config, pending.target);
    };
    themePreviewFrameRef.current =
      typeof requestAnimationFrame === "function"
        ? requestAnimationFrame(flush)
        : setTimeout(flush, 0);
  };
  const selectedRef = useRef(selected);
  selectedRef.current = selected;

  const scheduleQueryFlush = () => {
    clearQueryTimer();
    queryTimerRef.current = setTimeout(() => {
      queryTimerRef.current = null;
      flushQuery();
    }, 120);
  };

  const flushQuery = () => {
    const current = queryRef.current.trim();
    const gen = generationRef.current;
    if (modeRef.current === "data" && dataKindRef.current === "grep") {
      if (!current) {
        setItems([]);
        setSelected(0);
        setLoading(false);
        setStatus("grep: type to search");
        return;
      }
      const focused = lastFocused();
      if (!focused) {
        setStatus("attach a session first");
        return;
      }
      setLoading(true);
      setSelected(0);
      setStatus("grep: searching…");
      void rpc<{ items: PickerItem[] }>("picker.query", {
        kind: "grep",
        session_id: focused.id,
        query: current,
        limit: 2000,
      })
        .then((result) => {
          if (generationRef.current !== gen || queryRef.current.trim() !== current) return;
          if (modeRef.current !== "data" || dataKindRef.current !== "grep") return;
          const rows = result.items ?? [];
          setItems(rows);
          setSelected(0);
          setLoading(false);
          setStatus(rows.length === 0 ? "grep: no matches" : `grep: ${rows.length} match(es)`);
        })
        .catch((err) => {
          if (generationRef.current !== gen) return;
          setLoading(false);
          setError(errorMessage(err));
        });
      return;
    }
    if (modeRef.current === "plugin") {
      const provider = pluginRef.current;
      if (!provider) return;
      setLoading(true);
      setSelected(0);
      setStatus(`${provider.title}: loading…`);
      void rpc<{ items: Array<{ id: string; title: string; subtitle?: string }> }>("plugin.ui.pick", {
        plugin: provider.plugin,
        id: provider.id,
        query: current,
      })
        .then((result) => {
          if (generationRef.current !== gen || modeRef.current !== "plugin") return;
          const active = pluginRef.current;
          if (
            !active ||
            active.plugin !== provider.plugin ||
            active.id !== provider.id ||
            queryRef.current.trim() !== current
          ) {
            return;
          }
          const rows = (result.items ?? []).map((item) => ({
            value: item.id,
            label: item.title || item.id,
            detail: item.subtitle || undefined,
          }));
          setItems(rows);
          setSelected(0);
          setLoading(false);
          setStatus(`${rows.length} item(s)`);
        })
        .catch((err) => {
          if (generationRef.current !== gen) return;
          setLoading(false);
          setError(errorMessage(err));
        });
    }
  };

  const noteQueryChange = (nextKind: ReturnType<typeof pickerKindForMode>, nextQuery: string) => {
    if (nextKind !== "grep" && nextKind !== "plugin") return;
    if (nextKind === "grep") {
      setItems([]);
      setSelected(0);
      setLoading(nextQuery.trim().length > 0);
    } else {
      setItems([]);
      setSelected(0);
      setLoading(true);
    }
    scheduleQueryFlush();
  };

  const runOpen = (nextMode: PickerMode, options: OpenOptions = {}) => {
    const gen = ++generationRef.current;
    clearQueryTimer();
    previewReqRef.current += 1;
    restoreThemeBackup();
    setError(null);
    setPreview(EMPTY_PREVIEW);
    setQuery(options.query ?? "");
    queryRef.current = options.query ?? "";
    setSelected(options.selected ?? 0);
    setMarks([]);
    setLoading(false);
    setItems([]);
    setScope(options.scope ?? null);
    setDiffStaged(options.staged === true);
    setPluginProvider(null);
    if (options.seq !== undefined) {
      if (nextMode === "revert-confirm" || nextMode === "message-actions") {
        setPendingMessageSeq(options.seq);
        pendingMessageSeqRef.current = options.seq;
        dispatch({
          type: "ui/patch",
          patch: { pendingMessageSeq: options.seq, pendingRewind: null },
        });
      } else {
        setPendingRewind(options.seq);
        pendingRewindRef.current = options.seq;
        dispatch({
          type: "ui/patch",
          patch: { pendingRewind: options.seq, pendingMessageSeq: null },
        });
      }
    }
    setMode(nextMode);
    setDataKind(options.dataKind ?? "files");
    modeRef.current = nextMode;
    dataKindRef.current = options.dataKind ?? "files";
    kindRef.current = pickerKindForMode(nextMode, options.dataKind ?? "files");
    const nextKind = kindRef.current;
    const focused = lastFocused();

    const closeWith = (message: string) => {
      setStatus(message);
      closePanel();
    };

    switch (nextKind) {
      case "grep": {
        if (!focused) {
          closeWith("attach a session first");
          return;
        }
        const prefill = (options.query ?? "").trim();
        if (prefill) {
          setQuery(prefill);
          queryRef.current = prefill;
          setLoading(true);
          setStatus("grep: searching…");
          scheduleQueryFlush();
        } else {
          setStatus("grep: type to search");
        }
        return;
      }
      case "files":
      case "images":
      case "git": {
        if (!focused) {
          closeWith("attach a session first");
          return;
        }
        setLoading(true);
        setStatus(`${nextKind}: loading…`);
        void rpc<{ items: PickerItem[] }>("picker.query", {
          kind: nextKind,
          session_id: focused.id,
          query: null,
          limit: 2000,
        })
          .then((result) => {
            if (generationRef.current !== gen) return;
            if (kindRef.current !== nextKind) return;
            const rows = result.items ?? [];
            setItems(rows);
            setSelected(0);
            setLoading(false);
            setStatus(rows.length === 0 ? `no ${nextKind} matched` : `${rows.length} ${nextKind} row(s)`);
          })
          .catch((err) => {
            if (generationRef.current !== gen) return;
            setLoading(false);
            setError(errorMessage(err));
          });
        return;
      }
      case "commands": {
        const rows = commandItems(
          catalog.length
              ? catalog
            : defaultCommandCatalog(
                stateRef.current.customCommands,
                stateRef.current.pluginCommands,
                true,
                contributionCommandDefs(stateRef.current.pluginContributions),
              ),
        );
        setItems(rows);
        const first = rows.findIndex((item) => !isHeaderItem(item));
        setSelected(first >= 0 ? first : 0);
        selectedRef.current = first >= 0 ? first : 0;
        return;
      }
      case "models":
      case "plan-models": {
        setLoading(true);
        setStatus(nextKind === "models" ? "model: loading provider catalogs…" : "plan model: loading provider catalogs…");
        void rpc<{
          models: PickerModelInfo[];
          warnings?: string[];
          stale?: boolean;
        }>("model.list", { refresh: false })
          .then((result) => {
            if (generationRef.current !== gen) return;
            if (kindRef.current !== nextKind) return;
            applyModelResult(nextKind, result);
          })
          .catch((err) => {
            if (generationRef.current !== gen) return;
            setLoading(false);
            setError(errorMessage(err));
          });
        return;
      }
      case "agents": {
        if (!focused) {
          closeWith("attach a session first");
          return;
        }
        setLoading(true);
        setStatus("agents: loading…");
        void rpc<{ agents: PickerAgent[] }>("agent.list", { session_id: focused.id })
          .then((result) => {
            if (generationRef.current !== gen || kindRef.current !== "agents") return;
            const agents = result.agents ?? [];
            const rows = agentItems(agents);
            setItems(rows);
            const current = rows.findIndex((item) => item.value === (focused.agent ?? "@default"));
            setSelected(current >= 0 ? current : 0);
            selectedRef.current = current >= 0 ? current : 0;
            setLoading(false);
            setStatus(`${agents.length} agent(s) · default clears the override`);
          })
          .catch((err) => {
            if (generationRef.current !== gen) return;
            setLoading(false);
            setError(errorMessage(err));
          });
        return;
      }
      case "subagents": {
        const current = subagentConcurrency();
        const rows = subagentItems(current);
        setItems(rows);
        const match = rows.findIndex((item) => item.value === String(current));
        setSelected(match >= 0 ? match : 0);
        setStatus(`subagents: ${current} concurrent (runtime)`);
        return;
      }
      case "subagent-activity": {
        if (!focused) {
          closeWith("attach a session first");
          return;
        }
        const subagents = (stateRef.current.transcripts[focused.id]?.subagents ?? {}) as unknown as Record<
          string,
          PickerSubagent
        >;
        const list = Object.values(subagents);
        const running = list.filter((agent) => agent.status === "running").length;
        setStatus(`subagents: ${running} running / ${list.length} total · Enter opens a child pane`);
        return;
      }
      case "modes": {
        if (!focused) {
          closeWith("attach a session first");
          return;
        }
        const current = focused.mode ?? "build";
        const rows = modeItems(current);
        setItems(rows);
        const match = rows.findIndex((item) => item.value === current);
        setSelected(match >= 0 ? match : 0);
        const suffix = current === "chat" ? " (chat only)" : current === "plan" ? " (read-only)" : "";
        setStatus(`mode: ${modeLabel(current)}${suffix}`);
        return;
      }
      case "effort": {
        const selection = effortSelection();
        const current = currentEffort(selection);
        const rows = effortItems(effortLevelsForModel(modelCatalog, selection));
        setItems(rows);
        const match = rows.findIndex((item) => item.value.toLowerCase() === current.toLowerCase());
        const fallback = rows.findIndex((item) => item.value === "medium");
        setSelected(match >= 0 ? match : fallback >= 0 ? fallback : 0);
        setStatus(`effort: ${current}`);
        if (modelCatalog.length === 0) {
          void rpc<{ models?: PickerModelInfo[] }>("model.list", { refresh: false })
            .then((result) => {
              if (generationRef.current !== gen || kindRef.current !== "effort") return;
              const models = result?.models ?? [];
              if (models.length > 0) setModelCatalog(models);
              const nextRows = effortItems(effortLevelsForModel(models, selection));
              setItems(nextRows);
              const nextMatch = nextRows.findIndex(
                (item) => item.value.toLowerCase() === current.toLowerCase(),
              );
              const nextFallback = nextRows.findIndex((item) => item.value === "medium");
              setSelected(nextMatch >= 0 ? nextMatch : nextFallback >= 0 ? nextFallback : 0);
            })
            .catch(() => {});
        }
        return;
      }
      case "interrupt": {
        const current = focused?.interrupt ?? "focused";
        const rows = interruptItems(current);
        setItems(rows);
        const match = rows.findIndex((item) => item.value === current);
        setSelected(match >= 0 ? match : 0);
        setStatus(`interrupt: ${current}`);
        return;
      }
      case "editor": {
        const plain = prefsRef.current.editor === "plain";
        const rows = editorItems(plain);
        setItems(rows);
        const match = rows.findIndex((item) => item.value === (plain ? "plain" : "vim"));
        setSelected(match >= 0 ? match : 0);
        setStatus(`editor: ${plain ? "plain" : "vim"}`);
        return;
      }
      case "timeline": {
        if (!focused) {
          closeWith("attach a session first");
          return;
        }
        const since = Date.now() - 3 * 24 * 60 * 60 * 1000;
        const transcript = stateRef.current.transcripts[focused.id];
        const recent = timelineEventsFromTranscript(transcript?.events ?? []).filter((event) => event.ts >= since);
        setItems(timelineItems(recent));
        setStatus("timeline: loading last 3 days…");
        void fetchInputHistory(focused.id, since).then((events) => {
          if (generationRef.current !== gen || kindRef.current !== "timeline") return;
          const active = lastFocused();
          if (!active || active.id !== focused.id) return;
          const rows = eventsToTimelineRows(events, stateRef.current.transcripts[focused.id]?.events);
          const timeline = timelineItems(rows);
          setItems(timeline);
          setStatus(`timeline: ${timeline.length} user message(s) · last 3 days`);
        });
        return;
      }
      case "rewind": {
        if (!focused) {
          closeWith("attach a session first");
          return;
        }
        const events = stateRef.current.transcripts[focused.id]?.events ?? [];
        const rows = timelineItems(timelineEventsFromTranscript(events));
        setItems(rows);
        setStatus(`rewind: ${rows.length} checkpoint(s)`);
        return;
      }
      case "revert": {
        if (!focused) {
          closeWith("attach a session first");
          return;
        }
        const events = stateRef.current.transcripts[focused.id]?.events ?? [];
        const rows = timelineItems(timelineEventsFromTranscript(events), { seqPrefix: true });
        if (rows.length === 0) {
          closeWith("revert: no user message to pick from");
          return;
        }
        setItems(rows);
        setStatus(`revert: search ${rows.length} user message(s)`);
        return;
      }
      case "fork": {
        if (!focused) {
          closeWith("attach a session first");
          return;
        }
        const events = stateRef.current.transcripts[focused.id]?.events ?? [];
        const rows = timelineItems(timelineEventsFromTranscript(events), { seqPrefix: true });
        if (rows.length === 0) {
          closeWith("fork: no user message to pick from");
          return;
        }
        const all = {
          value: "@all",
          label: "entire conversation",
          detail: "copy every message as it is now",
        };
        rows.push(all);
        setItems(rows);
        setStatus(`fork before a message · ${rows.length - 1} user message(s)`);
        return;
      }
      case "revert-confirm": {
        const seq = pendingMessageSeqRef.current;
        setItems(revertConfirmItems(seq));
        setStatus(
          seq !== null
            ? `revert e${seq}? this removes the turn and rolls back its files`
            : "revert: no user message selected",
        );
        return;
      }
      case "message-actions": {
        const seq = pendingMessageSeqRef.current;
        if (seq === null) {
          closeWith("no user message selected");
          return;
        }
        const rows = messageActionItems();
        setItems(rows);
        const revertIndex = rows.findIndex((item) => item.value === "revert");
        setSelected(revertIndex >= 0 ? revertIndex : 0);
        setStatus(`e${seq}: revert, rewind, fork or copy here`);
        return;
      }
      case "rewind-scope": {
        setItems(rewindScopeItems());
        setStatus("rewind: choose what to restore");
        return;
      }
      case "skills": {
        if (!focused) {
          setItems([]);
          setStatus("0 skill(s)");
          return;
        }
        void rpc<{ items: PickerItem[] }>("picker.query", {
          kind: "skills",
          session_id: focused.id,
          query: null,
          limit: 2000,
        })
          .then((result) => {
            if (generationRef.current !== gen || kindRef.current !== "skills") return;
            const rows = result.items ?? [];
            setItems(rows);
            setSelected(0);
            setStatus(`${rows.length} skill(s)`);
          })
          .catch((err) => {
            if (generationRef.current !== gen) return;
            setError(errorMessage(err));
          });
        return;
      }
      case "mcp": {
        setLoading(true);
        setStatus("mcp: loading…");
        void rpc<{ servers: PickerMcpServer[] }>("mcp.list", null)
          .then((result) => {
            if (generationRef.current !== gen || kindRef.current !== "mcp") return;
            applyMcpList(result.servers ?? [], null);
          })
          .catch((err) => {
            if (generationRef.current !== gen) return;
            setLoading(false);
            setError(errorMessage(err));
          });
        return;
      }
      case "diff": {
        if (!focused) {
          closeWith("attach a session first");
          return;
        }
        setLoading(true);
        setStatus("diff: loading…");
        void rpc<{ diff: string; files: number; truncated?: boolean; notes?: string[] }>("session.diff", {
          session_id: focused.id,
          staged: options.staged === true,
        })
          .then((result) => {
            if (generationRef.current !== gen || kindRef.current !== "diff") return;
            setItems(diffItems(result.diff ?? "", result.notes ?? [], options.staged === true));
            setMarks([]);
            setLoading(false);
            let message = options.staged === true ? `diff (staged): ${result.files} file(s)` : `diff: ${result.files} file(s)`;
            if (result.truncated) message += " · truncated";
            if ((result.notes ?? []).length > 0) message += " · notes at the end";
            setStatus(message);
          })
          .catch((err) => {
            if (generationRef.current !== gen) return;
            setLoading(false);
            setError(errorMessage(err));
          });
        return;
      }
      case "todos": {
        if (!focused) {
          closeWith("attach a session first");
          return;
        }
        setLoading(true);
        setStatus("todos: loading…");
        void rpc<{ items: PickerTodo[] }>("session.todos", { session_id: focused.id })
          .then((result) => {
            if (generationRef.current !== gen || kindRef.current !== "todos") return;
            const rows = result.items ?? [];
            setItems(todoItems(rows));
            setSelected(0);
            setLoading(false);
            setStatus(todoStatus(rows));
          })
          .catch((err) => {
            if (generationRef.current !== gen) return;
            setLoading(false);
            setError(errorMessage(err));
          });
        return;
      }
      case "tasks": {
        const projectId = (focused as (PickerSession & { project_id?: string | null }) | null)?.project_id ?? null;
        if (!projectId) {
          closeWith("tasks: this session belongs to no project");
          return;
        }
        setLoading(true);
        setStatus("tasks: loading…");
        void rpc<{ project_id: string; tasks: PickerTask[]; leases: PickerTaskLease[] }>("task.list", {
          project_id: projectId,
        })
          .then((result) => {
            if (generationRef.current !== gen || kindRef.current !== "tasks") return;
            const tasks = result.tasks ?? [];
            const leases = result.leases ?? [];
            setItems(taskItems(tasks, leases));
            setSelected(0);
            setLoading(false);
            setStatus(taskStatus(tasks, leases));
            boardsRef.current[projectId] = { tasks, leases };
          })
          .catch((err) => {
            if (generationRef.current !== gen) return;
            setLoading(false);
            setError(errorMessage(err));
          });
        return;
      }
      case "coordinators": {
        const projects = stateRef.current.projects;
        if (projects.length === 0) {
          closeWith("coordinators: no projects yet");
          return;
        }
        setItems(coordinatorItems(projects, stateRef.current.sessions as unknown as PickerSession[], boardsRef.current));
        setSelected(0);
        setLoading(false);
        setStatus("coordinators · type to search · Enter opens · Esc closes");
        for (const project of projects) {
          if (!project.coordinator_id) continue;
          void rpc<{ project_id: string; tasks: PickerTask[]; leases: PickerTaskLease[] }>("task.list", {
            project_id: project.id,
          })
            .then((result) => {
              if (generationRef.current !== gen) return;
              boardsRef.current[project.id] = {
                tasks: result.tasks ?? [],
                leases: result.leases ?? [],
              };
              if (kindRef.current === "coordinators") {
                const current = coordinatorItems(
                  stateRef.current.projects,
                  stateRef.current.sessions as unknown as PickerSession[],
                  boardsRef.current,
                );
                setItems(current);
                setSelected((previous) => Math.min(previous, Math.max(0, current.length - 1)));
              }
            })
            .catch(() => undefined);
        }
        return;
      }
      case "themes": {
        const rows = themeItems(stateRef.current.config);
        setItems(rows);
        const current = prefsRef.current.colorscheme ?? INHERIT_THEME;
        const match = rows.findIndex((item) => item.value === current);
        setSelected(match >= 0 ? match : 0);
        themeBackupRef.current = { colorscheme: prefsRef.current.colorscheme };
        return;
      }
      case "projects": {
        const rows = projectItems(
          stateRef.current.sessions as unknown as PickerSession[],
          stateRef.current.projects,
          stateRef.current.projectCounts as PickerProjectCounts[],
        );
        setItems(rows);
        const count = rows.length;
        setStatus(
          count === 0
            ? "projects: no sessions yet"
            : `projects: ${count} working director${count === 1 ? "y" : "ies"} · newest session first`,
        );
        return;
      }
      case "sessions": {
        const workspace = stateRef.current.workspaces[stateRef.current.activeCwd];
        const rows = sessionRows({
          sessions: stateRef.current.sessions as unknown as PickerSession[],
          projects: stateRef.current.projects,
          workspaceSessions: workspace?.sessions ?? [],
          marks: new Set(),
          scope: options.scope ?? null,
          query: "",
          focusedId: workspace?.focused ?? null,
        });
        if (options.selected !== undefined) {
          const clamped = Math.max(0, Math.min(options.selected, Math.max(0, rows.rowSessions.length - 1)));
          setSelected(clamped);
          selectedRef.current = clamped;
          return;
        }
        const target = focused?.id ?? null;
        const position = target ? rows.rowSessions.findIndex((session) => session.id === target) : -1;
        const fallback = position >= 0 ? position : 0;
        setSelected(fallback);
        selectedRef.current = fallback;
        return;
      }
      case "plugin": {
        const provider = options.plugin ?? {
          plugin: String(contextRef.current.plugin ?? ""),
          id: String(contextRef.current.id ?? ""),
          title: String(contextRef.current.title ?? ""),
        };
        if (!provider.plugin || !provider.id) {
          const title = provider.title.trim() || provider.id || "plugin picker";
          setStatus(`${title}: loading…`);
          closePanel();
          return;
        }
        const title = provider.title.trim() || provider.id;
        const configured = { ...provider, title };
        setPluginProvider(configured);
        pluginRef.current = configured;
        setLoading(true);
        setStatus(`${title}: loading…`);
        scheduleQueryFlush();
        return;
      }
      case "git-help": {
        const panel = typeof contextRef.current.panel === "string" ? contextRef.current.panel : "files";
        setItems(gitHelpItems(panel));
        return;
      }
      default:
        return;
    }
  };

  const applyModelResult = (
    command: "models" | "plan-models",
    result: { models?: PickerModelInfo[]; warnings?: string[]; stale?: boolean },
  ) => {
    const models = result.models ?? [];
    setModelCatalog(models);
    modelsRef.current = models;
    const warnings = result.warnings ?? [];
    const rows = modelItems(models, command === "plan-models" ? "model-plan" : "model", warnings);
    setItems(rows);
    const focused = lastFocused() as (PickerSession & { plan_model?: string | null }) | null;
    const current = command === "plan-models" ? focused?.plan_model : focused?.model;
    let index = 0;
    if (current) {
      const { base, variant } = splitModelVariant(current);
      index = rows.findIndex((item) => item.value === current);
      if (index < 0 && variant === "none") {
        index = rows.findIndex((item) => item.value === base);
      }
      if (index < 0) index = 0;
    }
    setSelected(index);
    setLoading(false);
    let message = `${models.length} model(s)`;
    if (result.stale) message += " · refreshing catalog";
    if (warnings[0]) message += ` · ${warnings[0]}`;
    if (warnings.length > 1) message += ` (+${warnings.length - 1} more)`;
    setStatus(message);
  };

  const subagentConcurrency = (): number => {
    const config = stateRef.current.config as unknown as { max_parallel_subagents?: number } | null;
    return config?.max_parallel_subagents ?? 8;
  };

  const effortSelection = (): string => {
    const focused = lastFocused();
    return focused?.model ?? "-";
  };

  const applyMcpList = (servers: PickerMcpServer[], highlighted: string | null) => {
    setMcpServers(servers);
    mcpServersRef.current = servers;
    mcpConfirmedRef.current = Object.fromEntries(servers.map((server) => [server.name, server.enabled]));
    const connecting = new Set<string>();
    setMcpConnecting(connecting);
    const rows = mcpItems(servers, connecting);
    setItems(rows);
    setLoading(false);
    if (highlighted) {
      const index = rows.findIndex((item) => item.value === highlighted);
      setSelected(index >= 0 ? index : 0);
    }
    setStatus(mcpStatus(servers));
  };

  const fetchInputHistory = async (sessionId: string, since: number): Promise<SessionEvent[]> => {
    const all: SessionEvent[] = [];
    let before: number | undefined;
    for (let page = 0; page < 20; page++) {
      const params: Record<string, unknown> = { session_id: sessionId, since, limit: 500 };
      if (before !== undefined) params.before_seq = before;
      const result = await rpc<{ events: SessionEvent[]; has_more?: boolean }>("session.input_history", params);
      const events = result.events ?? [];
      all.push(...events);
      if (!result.has_more || events.length === 0) break;
      const last = events[events.length - 1]?.seq;
      if (last === undefined || (before !== undefined && last >= before)) break;
      before = last;
    }
    return all.sort((a, b) => a.seq - b.seq);
  };

  const eventsToTimelineRows = (events: SessionEvent[], transcriptEvents: SessionEvent[] | undefined) => {
    const transcriptBySeq = new Map<number, SessionEvent>();
    for (const event of transcriptEvents ?? []) {
      if (event.kind === "user_message") transcriptBySeq.set(event.seq, event);
    }
    return events
      .filter((event) => event.kind === "user_message")
      .map((event) => {
        const payload = event.payload as Record<string, any>;
        const full = transcriptBySeq.get(event.seq)?.payload as Record<string, any> | undefined;
        const text = typeof payload?.text === "string" ? payload.text : typeof full?.text === "string" ? full.text : "";
        const images = Array.isArray(full?.images) ? full.images : Array.isArray(payload?.images) ? payload.images : [];
        return { seq: event.seq, ts: event.ts, text, images };
      });
  };

  const closePicker = () => {
    generationRef.current += 1;
    clearQueryTimer();
    for (const timer of mcpTimersRef.current.values()) clearTimeout(timer);
    mcpTimersRef.current.clear();
  };

  const handleClose = () => {
    if (kindRef.current === "themes") {
      cancelTheme();
      return;
    }
    closePicker();
    setPendingRewind(null);
    pendingRewindRef.current = null;
    setPendingMessageSeq(null);
    pendingMessageSeqRef.current = null;
    closePanel();
  };

  const cancelTheme = () => {
    cancelThemePreview();
    const backup = themeBackupRef.current;
    themeBackupRef.current = null;
    if (backup) {
      applyColorscheme(stateRef.current.config, backup.colorscheme);
    }
    closePicker();
    setPendingRewind(null);
    pendingRewindRef.current = null;
    setPendingMessageSeq(null);
    pendingMessageSeqRef.current = null;
    closePanel();
  };

  const applyTheme = (value: string) => {
    cancelThemePreview();
    themeBackupRef.current = null;
    const persisted = value === INHERIT_THEME ? null : value;
    setColorscheme(persisted);
    applyColorscheme(stateRef.current.config, persisted);
    closePicker();
    closePanel();
  };

  const insertPrompt = (text: string, statusOverride?: string) => {
    const focused = lastFocused();
    if (!focused) {
      setStatus("attach a session first");
      return;
    }
    dispatch({ type: "composer/insert", sessionId: focused.id, text });
    setStatus(statusOverride ?? `inserted ${text}`);
  };

  const openOrFocusSessionId = (id: string) => {
    const workspace = stateRef.current.workspaces[stateRef.current.activeCwd];
    const open = workspace?.sessions.includes(id) ?? false;
    if (open) {
      focusPane(id);
      setStatus("session is already open");
      return;
    }
    const listed = stateRef.current.sessions.some((session) => session.id === id);
    if (listed) {
      setStatus("opening new pane…");
      void addPane(id).catch((err) => notifyError(err, "open session"));
      return;
    }
    setStatus("opening new pane…");
    void rpc<{ session: Session }>("session.get", { session_id: id })
      .then(async (result) => {
        if (result?.session) dispatch({ type: "session/upsert", session: result.session });
        await refreshSessions();
        await addPane(id);
      })
      .catch((err) => notifyError(err, "open session"));
  };

  const openSessionsInPanes = (ids: string[]) => {
    const workspace = stateRef.current.workspaces[stateRef.current.activeCwd];
    const open = new Set(workspace?.sessions ?? []);
    const queue = [...new Set(ids)].filter((id) => !open.has(id));
    if (queue.length === 0) {
      setStatus("picked sessions are already open");
      return;
    }
    setStatus(`opening ${queue.length} pane(s)…`);
    void (async () => {
      for (const id of queue) await addPane(id);
    })().catch((err) => notifyError(err, "open sessions"));
  };

  const setReasoning = (effort: string): boolean => {
    const focused = lastFocused();
    if (!focused) {
      setStatus("effort: no session");
      return false;
    }
    const selection = effortSelection();
    if (!selection || selection === "-") {
      setStatus("effort: no model");
      return false;
    }
    const levels = effortLevelsForModel(modelsRef.current, selection);
    const level = levels.find((value) => value.toLowerCase() === effort.toLowerCase());
    if (!level) {
      setError(
        `unknown effort ${JSON.stringify(effort)} · supported by this model: ${levels.join(", ")}`,
      );
      return false;
    }
    const { base } = splitModelVariant(selection);
    const model = effortSelectionFor(base, level);
    const current = stateRef.current.sessions.find((session) => session.id === focused.id);
    if (current) dispatch({ type: "session/upsert", session: { ...current, model } });
    void rpc<{ session: Session }>("session.model", { session_id: focused.id, model })
      .then((result) => {
        if (result?.session) dispatch({ type: "session/upsert", session: result.session });
      })
      .catch((err) => notifyError(err, "effort"));
    return true;
  };

  const setInterrupt = (policy: string) => {
    const focused = lastFocused();
    if (!focused) {
      setStatus("interrupt: no session");
      return;
    }
    const current = stateRef.current.sessions.find((session) => session.id === focused.id);
    if (current) {
      dispatch({
        type: "session/upsert",
        session: { ...current, interrupt: policy as Session["interrupt"] },
      });
    }
    void rpc<{ session: Session }>("session.interrupt", { session_id: focused.id, policy })
      .then((result) => {
        if (result?.session) dispatch({ type: "session/upsert", session: result.session });
      })
      .catch((err) => notifyError(err, "interrupt"));
    setStatus(
      policy === "always"
        ? "interrupt: always"
        : policy === "never"
          ? "interrupt: never (no questions or approvals; runs until blocked)"
          : "interrupt: focused (background panes wait)",
    );
  };

  const setEditorFlavour = (value: string) => {
    const plain = value === "plain";
    setEditor(plain ? "plain" : "vim");
    setStatus(
      plain
        ? "editor: plain — Enter sends, Shift/Alt-Enter adds a line"
        : "editor: vim — Esc leaves insert mode",
    );
  };

  const setSubagentConcurrency = (value: number) => {
    if (![2, 4, 8, 16, 32, 64, 128, 256].includes(value)) {
      setError("subagent concurrency must be 2, 4, 8, 16, 32, 64, 128, or 256");
      return;
    }
    setStatus(`setting subagents to ${value}…`);
    void rpc<{ max_parallel_subagents: number }>("config.subagents", { max_parallel_subagents: value })
      .then((result) => {
        setStatus(`subagents → ${result.max_parallel_subagents ?? value} (runtime)`);
      })
      .catch((err) => notifyError(err, "subagents"));
  };

  const commandMode = (value: string) => {
    const focused = lastFocused();
    if (!focused) {
      setStatus("no session");
      return;
    }
    if (!["chat", "plan", "build", "auto", "full"].includes(value)) {
      setError("usage: /perm chat | plan | build | auto | full");
      return;
    }
    setStatus(`mode → ${modeLabel(value)}`);
    void rpc<{ session: Session }>("session.mode", {
      session_id: focused.id,
      mode: value,
      temporary: false,
    })
      .then((result) => {
        if (result?.session) dispatch({ type: "session/upsert", session: result.session });
      })
      .catch((err) => notifyError(err, "mode"));
  };

  const forkFocused = (atSeq: number | null) => {
    const focused = lastFocused();
    if (!focused) {
      setStatus("no session to fork");
      return;
    }
    setStatus(atSeq !== null ? `forking before e${atSeq}…` : "forking…");
    void rpc<{ session: Session }>("session.fork", {
      session_id: focused.id,
      at_seq: atSeq,
      name: null,
    })
      .then(async (result) => {
        const created = result?.session;
        if (!created) return;
        dispatch({ type: "session/upsert", session: created });
        await refreshSessions();
        await openSession(created.id, { focus: true });
        toast("success", `Forked into ${created.name}`);
      })
      .catch((err) => notifyError(err, "fork"));
  };

  const runRewind = (seq: number, scopeValue: string) => {
    const focused = lastFocused();
    if (!focused) {
      setStatus("attach a session first");
      return;
    }
    const scopeLabel =
      scopeValue === "chat" ? "conversation" : scopeValue === "files" ? "files" : "conversation and files";
    const rpcScope = scopeValue === "chat" ? "conversation" : scopeValue === "files" ? "files" : "both";
    void rpc<{
      at_seq: number;
      changed?: number;
      files_restored?: number;
      files_removed?: number;
      warnings?: string[];
    }>("session.rewind_to", { session_id: focused.id, at_seq: seq, scope: rpcScope })
      .then(async (result) => {
        let note = `rewound to e${result.at_seq}`;
        if (rpcScope !== "files") note += ` · ${result.changed ?? 0} event(s) hidden`;
        if (rpcScope !== "conversation" && ((result.files_restored ?? 0) > 0 || (result.files_removed ?? 0) > 0)) {
          note += ` · ${result.files_restored ?? 0} file(s) restored, ${result.files_removed ?? 0} removed`;
        }
        if (result.warnings?.[0]) note += ` · ${result.warnings[0]}`;
        setStatus(`${note} · history updated`);
        toast("success", note);
        for (const warning of result.warnings ?? []) toast("warning", warning);
        await reloadTranscript(focused.id);
        await refreshSessions();
      })
      .catch((err) => notifyError(err, "rewind"));
    setStatus(`rewinding to e${seq} · ${scopeLabel}`);
  };

  const runRevert = (seq: number) => {
    const focused = lastFocused();
    if (!focused) return;
    setStatus(`reverting e${seq}…`);
    void rpc<{
      at_seq: number;
      message?: string;
      already_gone?: boolean;
      events_removed?: number;
      files_reverted?: number;
      files_skipped?: number;
      warnings?: string[];
    }>("session.revert", { session_id: focused.id, at_seq: seq, allow_commit_window: false })
      .then(async (result) => {
        if (result.message) {
          dispatch({ type: "composer/insert", sessionId: focused.id, text: result.message, replace: true });
        }
        let note = result.already_gone
          ? `e${result.at_seq} was already gone`
          : `reverted e${result.at_seq} · ${result.events_removed ?? 0} event(s) removed`;
        if (!result.already_gone) {
          if ((result.files_reverted ?? 0) > 0) note += ` · ${result.files_reverted} file(s) restored`;
          if ((result.files_skipped ?? 0) > 0) note += ` · ${result.files_skipped} file(s) left as-is`;
        }
        toast("success", note);
        for (const warning of result.warnings ?? []) toast("warning", warning);
        await reloadTranscript(focused.id);
        await refreshSessions();
      })
      .catch((err) => notifyError(err, "revert"));
  };

  const applyHunkPatch = (patch: string, unstage: boolean) => {
    const focused = lastFocused();
    if (!focused) {
      setStatus("diff: no workspace to apply the patch in");
      return;
    }
    void rpc("session.apply_patch", { session_id: focused.id, patch, unstage })
      .then(() => refreshSessions())
      .catch((err) => notifyError(err, "diff"));
  };

  const movePicker = (delta: number) => {
    const current = visibleRef.current.items;
    const len = current.length;
    if (len === 0) {
      setSelected(0);
      selectedRef.current = 0;
      previewThemeSelection(0);
      return;
    }
    const selectable = current.map((item) => !(kindRef.current === "commands" && isHeaderItem(item)));
    const currentSel = Math.min(selectedRef.current, len - 1);
    let target: number;
    if (Math.abs(delta) === 1) {
      const raw = (((currentSel + Math.sign(delta)) % len) + len) % len;
      target = selectableAfter(selectable, raw, Math.sign(delta));
    } else {
      const clamped = Math.min(Math.max(currentSel + delta, 0), len - 1);
      target = selectableAfter(selectable, clamped, Math.sign(delta));
    }
    setSelected(target);
    selectedRef.current = target;
    previewThemeSelection(target);
  };

  const toggleMark = (kindNow: ReturnType<typeof pickerKindForMode>) => {
    if (kindNow === "diff") {
      toggleDiffPick();
      return;
    }
    const rows = visibleRef.current;
    const index = Math.min(selectedRef.current, Math.max(0, rows.items.length - 1));
    const value = rows.values[index];
    if (!value) return;
    const existing = marksRef.current;
    const next = existing.includes(value) ? existing.filter((mark) => mark !== value) : [...existing, value];
    setMarks(next);
    marksRef.current = next;
    if (next.length === 0) {
      setStatus("no rows picked · Tab toggles · Enter acts on the cursor row");
    } else if (kindNow === "sessions") {
      setStatus(`${next.length} session(s) picked · Enter opens panes · Tab toggles`);
    } else {
      setStatus(`${next.length} row(s) picked · Enter inserts them · Tab toggles`);
    }
  };

  const toggleDiffPick = () => {
    const rows = visibleRef.current;
    const index = Math.min(selectedRef.current, Math.max(0, rows.items.length - 1));
    const item = rows.items[index];
    if (!item) return;
    const hunk = item.value.startsWith("<hunk>") || item.value.startsWith("<hunk-staged>");
    if (!hunk) {
      setStatus("diff: Space picks a hunk row, not a whole file");
      return;
    }
    const value = item.value;
    const next = marksRef.current.includes(value)
      ? marksRef.current.filter((mark) => mark !== value)
      : [...marksRef.current, value];
    setMarks(next);
    marksRef.current = next;
    setStatus(
      next.length === 0
        ? "diff: no hunk picked"
        : `diff: ${next.length} hunk(s) picked · Enter applies · Esc closes`,
    );
  };

  const toggleMcp = () => {
    const rows = visibleRef.current;
    const index = Math.min(selectedRef.current, Math.max(0, rows.items.length - 1));
    const name = rows.items[index]?.value;
    if (!name) return;
    const servers = mcpServersRef.current;
    const server = servers.find((item) => item.name === name);
    if (!server) return;
    const enabled = !server.enabled;
    const nextServers = servers.map((item) => (item.name === name ? { ...item, enabled } : item));
    mcpServersRef.current = nextServers;
    setMcpServers(nextServers);
    const connecting = new Set(mcpConnecting);
    if (enabled) connecting.add(name);
    else connecting.delete(name);
    setMcpConnecting(connecting);
    setItems(mcpItems(nextServers, connecting));
    setStatus(`mcp: ${name} ${enabled ? "enabling…" : "disabling…"}`);
    const existing = mcpTimersRef.current.get(name);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      mcpTimersRef.current.delete(name);
      const confirmedBefore = mcpConfirmedRef.current[name] ?? !enabled;
      void rpc("mcp.set_enabled", { name, enabled })
        .then(() => {
          mcpConfirmedRef.current[name] = enabled;
          setStatus(`mcp: ${name} ${enabled ? "enabled" : "disabled"}`);
          void rpc<{ servers: PickerMcpServer[] }>("mcp.list", null).then((result) => {
            if (kindRef.current !== "mcp") return;
            const highlighted = visibleRef.current.values[selectedRef.current] ?? null;
            setMcpServers(result.servers ?? []);
            mcpServersRef.current = result.servers ?? [];
            mcpConfirmedRef.current = Object.fromEntries(
              (result.servers ?? []).map((item) => [item.name, item.enabled]),
            );
            const cleared = new Set<string>();
            setMcpConnecting(cleared);
            const updated = mcpItems(result.servers ?? [], cleared);
            setItems(updated);
            if (highlighted) {
              const at = updated.findIndex((item) => item.value === highlighted);
              setSelected(at >= 0 ? at : 0);
            }
          }).catch(() => undefined);
        })
        .catch((err) => {
          const rolled = mcpServersRef.current.map((item) =>
            item.name === name ? { ...item, enabled: confirmedBefore } : item,
          );
          mcpServersRef.current = rolled;
          setMcpServers(rolled);
          const nextConnecting = new Set(mcpConnecting);
          nextConnecting.delete(name);
          setMcpConnecting(nextConnecting);
          setItems(mcpItems(rolled, nextConnecting));
          setStatus(`mcp: ${name} toggle failed: ${errorMessage(err)}`);
        });
    }, 200);
    mcpTimersRef.current.set(name, timer);
  };

  const jumpToUserSeq = (seq: number, sessionId: string) => {
    const transcript = stateRef.current.transcripts[sessionId];
    const exists = (transcript?.events ?? []).some(
      (event) => event.kind === "user_message" && event.seq === seq,
    );
    if (!exists && !transcript?.hasMore) {
      setStatus(`e${seq} is not loaded in this pane`);
      return;
    }
    dispatch({ type: "ui/historyJump", sessionId, seq });
    setStatus(exists ? `jumped to e${seq}` : `loading e${seq}…`);
  };

  const enterAt = (rowIndex?: number) => {
    const kindNow = kindRef.current;
    const rows = visibleRef.current;
    const sel = Math.min(rowIndex ?? selectedRef.current, Math.max(0, rows.items.length - 1));
    const item = rows.items[sel];
    if (item && kindNow === "commands" && isHeaderItem(item)) return;
    const value = item && !isHeaderItem(item) ? item.value : null;
    switch (kindNow) {
      case "coordinators": {
        if (!value) return;
        closePicker();
        closePanel();
        const project = stateRef.current.projects.find((entry) => entry.id === value);
        if (!project) return;
        if (project.coordinator_id) {
          openOrFocusSessionId(project.coordinator_id);
          return;
        }
        setStatus(`${project.name}: creating a coordinator…`);
        void rpc<{ session: Session }>("project.coordinator", { project_id: project.id })
          .then(async (result) => {
            const created = result?.session;
            if (!created) return;
            dispatch({ type: "session/upsert", session: created });
            await refreshSessions();
            openOrFocusSessionId(created.id);
          })
          .catch((err) => notifyError(err, "coordinator"));
        return;
      }
      case "plugin": {
        const provider = pluginRef.current;
        closePicker();
        closePanel();
        if (!provider || !value) return;
        setStatus("plugin picker: selection sent");
        void rpc<import("../state/runtime").PluginUiActionResult>("plugin.ui.action", {
          plugin: provider.plugin,
          id: provider.id,
          action: "picked",
          values: { item: value },
        })
          .then((result) => applyPluginUiActionResult(provider.plugin, provider.id, "picked", result))
          .catch((err) => notifyError(err, "plugin picker"));
        return;
      }
      case "sessions": {
        const marksNow = marksRef.current;
        const sessionId = rows.sessions[sel]?.id ?? value;
        closePicker();
        closePanel();
        if (marksNow.length === 0) {
          if (sessionId) openOrFocusSessionId(sessionId);
        } else {
          openSessionsInPanes(marksNow);
        }
        return;
      }
      case "projects": {
        if (!value) return;
        const cwd = value;
        const group = projectGroups(
          stateRef.current.sessions as unknown as PickerSession[],
          stateRef.current.projects,
        ).find((entry) => entry.cwd === cwd);
        const count = group?.sessions.length ?? 0;
        runOpen("sessions", { scope: cwd, selected: 0 });
        setSelected(0);
        selectedRef.current = 0;
        setStatus(`project · ${cwd} · ${count} session${count === 1 ? "" : "s"}`);
        return;
      }
      case "files":
      case "grep": {
        const marksNow = marksRef.current;
        const values = marksNow.length === 0 ? (value ? [value] : []) : marksNow;
        if (values.length === 0) return;
        closePicker();
        closePanel();
        const focused = lastFocused();
        if (focused) {
          for (const entry of values) {
            void rpc("picker.record", { session_id: focused.id, kind: kindNow, value: entry }).catch(() => undefined);
          }
        }
        const text = values.map((entry) => `@${entry}`).join(" ");
        if (focused) {
          dispatch({ type: "composer/insert", sessionId: focused.id, text });
          setStatus(values.length > 1 ? `inserted ${values.length} files` : `inserted ${text}`);
        } else {
          setStatus("attach a session first");
        }
        return;
      }
      case "images": {
        const marksNow = marksRef.current;
        const values = marksNow.length === 0 ? (value ? [value] : []) : marksNow;
        if (values.length === 0) return;
        closePicker();
        closePanel();
        const focused = lastFocused();
        if (!focused) {
          setStatus("attach a session first");
          return;
        }
        const unique = [...new Set(values)];
        const placeholders = unique.map((_, index) => `[image ${index + 1}]`).join(" ");
        dispatch({ type: "composer/insert", sessionId: focused.id, text: placeholders, images: unique });
        setStatus(`attached ${unique.length} image(s) for the next prompt`);
        return;
      }
      case "git": {
        if (!value) return;
        closePicker();
        closePanel();
        insertPrompt(value);
        return;
      }
      case "commands": {
        if (!value) return;
        closePicker();
        closePanel();
        const spec = catalog.find((command) => command.name === value);
        const line = spec ? (spec.args ? `/${spec.name} ` : `/${spec.name}`) : `/${value}`;
        void runSlash(line);
        return;
      }
      case "models":
      case "plan-models": {
        if (!value) return;
        closePicker();
        closePanel();
        const focused = lastFocused();
        if (!focused) return;
        const model = value === "@default" ? null : value;
        const method = kindNow === "plan-models" ? "session.plan_model" : "session.model";
        void rpc<{ session: Session }>(method, { session_id: focused.id, model })
          .then((result) => {
            if (result?.session) dispatch({ type: "session/upsert", session: result.session });
          })
          .catch((err) => notifyError(err, "model"));
        setStatus(kindNow === "plan-models" ? "switching Plan model…" : "switching model…");
        return;
      }
      case "effort": {
        if (!value) return;
        closePicker();
        closePanel();
        if (setReasoning(value)) setStatus(`effort: ${value}`);
        return;
      }
      case "interrupt": {
        if (!value) return;
        closePicker();
        closePanel();
        setInterrupt(value);
        return;
      }
      case "editor": {
        if (!value) return;
        closePicker();
        closePanel();
        setEditorFlavour(value);
        return;
      }
      case "agents": {
        if (!value) return;
        closePicker();
        closePanel();
        const focused = lastFocused();
        if (!focused) return;
        void rpc<{ session: Session }>("session.agent", {
          session_id: focused.id,
          agent: value === "@default" ? null : value,
        })
          .then((result) => {
            if (result?.session) dispatch({ type: "session/upsert", session: result.session });
          })
          .catch((err) => notifyError(err, "agent"));
        setStatus("switching agent…");
        return;
      }
      case "subagents": {
        closePicker();
        closePanel();
        if (!value) return;
        const parsed = Number(value);
        if (!Number.isInteger(parsed)) {
          setError("invalid subagent concurrency value");
          return;
        }
        setSubagentConcurrency(parsed);
        return;
      }
      case "subagent-activity": {
        const child = rows.agents[sel]?.id ?? value;
        closePicker();
        closePanel();
        if (child) openOrFocusSessionId(child);
        return;
      }
      case "modes": {
        if (!value) return;
        closePicker();
        closePanel();
        commandMode(value);
        return;
      }
      case "timeline": {
        if (!value) return;
        const focused = lastFocused();
        closePicker();
        closePanel();
        if (!focused) {
          setStatus("attach a session first");
          return;
        }
        const seq = Number(value);
        if (Number.isInteger(seq)) jumpToUserSeq(seq, focused.id);
        return;
      }
      case "skills": {
        const marksNow = marksRef.current;
        const values = marksNow.length === 0 ? (value ? [value] : []) : marksNow;
        if (values.length === 0) return;
        closePicker();
        closePanel();
        const focused = lastFocused();
        if (!focused) {
          setStatus("attach a session first");
          return;
        }
        const text = values.map((entry) => `@${entry}`).join(" ");
        dispatch({ type: "composer/insert", sessionId: focused.id, text });
        setStatus(values.length === 1 ? `inserted ${text}` : `inserted ${values.length} skills`);
        return;
      }
      case "themes": {
        if (!value) return;
        applyTheme(value);
        return;
      }
      case "rewind": {
        if (!value) return;
        const seq = Number(value);
        if (!Number.isInteger(seq)) {
          setError("invalid checkpoint");
          return;
        }
        setPendingRewind(seq);
        pendingRewindRef.current = seq;
        runOpen("rewind-scope");
        return;
      }
      case "revert": {
        if (!value) return;
        const seq = Number(value);
        if (!Number.isInteger(seq)) {
          setError("invalid user message");
          return;
        }
        setPendingMessageSeq(seq);
        pendingMessageSeqRef.current = seq;
        runOpen("revert-confirm");
        return;
      }
      case "fork": {
        if (!value) return;
        closePicker();
        closePanel();
        if (value === "@all") {
          forkFocused(null);
          return;
        }
        const seq = Number(value);
        if (!Number.isInteger(seq)) {
          setError("invalid fork point");
          return;
        }
        forkFocused(seq);
        return;
      }
      case "message-actions": {
        const atSeq = pendingMessageSeqRef.current;
        setPendingMessageSeq(null);
        pendingMessageSeqRef.current = null;
        closePicker();
        closePanel();
        if (atSeq === null || !value) return;
        const focused = lastFocused();
        if (!focused) return;
        if (value === "revert") {
          runRevert(atSeq);
        } else if (value === "fork") {
          forkFocused(atSeq);
        } else if (value === "rewind") {
          void rpc<{
            at_seq?: number;
            changed?: number;
            files_restored?: number;
            files_removed?: number;
            warnings?: string[];
          }>("session.rewind_to", {
            session_id: focused.id,
            at_seq: atSeq,
            scope: "both",
          })
            .then(async (result) => {
              let note = `rewound to e${result?.at_seq ?? atSeq}`;
              note += ` · ${result?.changed ?? 0} event(s) hidden`;
              if ((result?.files_restored ?? 0) > 0 || (result?.files_removed ?? 0) > 0) {
                note += ` · ${result?.files_restored ?? 0} file(s) restored, ${result?.files_removed ?? 0} removed`;
              }
              if (result?.warnings?.[0]) note += ` · ${result.warnings[0]}`;
              setStatus(`${note} · history updated`);
              toast("success", note);
              for (const warning of result?.warnings ?? []) toast("warning", warning);
              await reloadTranscript(focused.id);
              await refreshSessions();
            })
            .catch((err) => notifyError(err, "rewind"));
          setStatus(`rewinding to e${atSeq} · conversation and files`);
        } else if (value === "copy") {
          const transcript = stateRef.current.transcripts[focused.id];
          const event = (transcript?.events ?? []).find(
            (entry) => entry.seq === atSeq && entry.kind === "user_message",
          );
          const text = typeof (event?.payload as Record<string, unknown> | undefined)?.text === "string"
            ? String((event?.payload as Record<string, unknown>).text)
            : "";
          if (!text.trim()) {
            setStatus("nothing to copy");
          } else {
            void navigator.clipboard?.writeText(text).catch(() => undefined);
            setStatus("copied to clipboard");
          }
        } else {
          setError(`unknown message action ${JSON.stringify(value)}`);
        }
        return;
      }
      case "rewind-scope": {
        const atSeq = pendingRewindRef.current;
        setPendingRewind(null);
        pendingRewindRef.current = null;
        closePicker();
        closePanel();
        if (atSeq === null) return;
        if (value === null || value === "both" || value === "chat" || value === "files") {
          runRewind(atSeq, value ?? "both");
        } else {
          setError(`unknown rewind scope ${JSON.stringify(value)}`);
        }
        return;
      }
      case "diff": {
        const itemsNow = visibleRef.current.items;
        let marksNow = marksRef.current;
        if (marksNow.length === 0 && value) {
          if (value.startsWith("<hunk>") || value.startsWith("<hunk-staged>")) {
            marksNow = [value];
            setMarks(marksNow);
            marksRef.current = marksNow;
          }
        }
        if (marksNow.length > 0) {
          const patch = pickedHunkPatch(itemsNow, marksNow);
          if (!patch) {
            setStatus("diff: picks must all stage or all unstage; Esc clears them");
            return;
          }
          const count = marksNow.length;
          closePicker();
          closePanel();
          applyHunkPatch(patch.patch, patch.unstage);
          setStatus(`${patch.unstage ? "unstaging" : "staging"} ${count} hunk(s)…`);
          return;
        }
        if (value) {
          const previewText = itemsNow[sel]?.preview ?? "";
          closePicker();
          closePanel();
          openText({ title: `diff · ${value}`, body: previewText });
          setStatus("diff · j/k scroll · Esc close");
        }
        return;
      }
      case "revert-confirm": {
        const atSeq = pendingMessageSeqRef.current;
        setPendingMessageSeq(null);
        pendingMessageSeqRef.current = null;
        closePicker();
        closePanel();
        if (atSeq === null || !value) return;
        if (value !== "revert") {
          setStatus("revert cancelled");
          return;
        }
        runRevert(atSeq);
        return;
      }
      case "mcp":
      case "todos":
      case "tasks":
      case "git-help": {
        closePicker();
        closePanel();
        return;
      }
    }
  };

  const routeTask = (action: "route" | "cancel") => {
    const rows = visibleRef.current;
    const index = Math.min(selectedRef.current, Math.max(0, rows.items.length - 1));
    const taskId = rows.items[index]?.value;
    if (!taskId) return;
    const focused = lastFocused();
    const projectId = (focused as (PickerSession & { project_id?: string | null }) | null)?.project_id;
    if (!projectId) {
      setStatus("tasks: this session belongs to no project");
      return;
    }
    setStatus(action === "route" ? "routing task…" : "cancelling task…");
    const gen = generationRef.current;
    const task = action === "route" ? "task.assign" : "task.cancel";
    void rpc(task, { task_id: taskId })
      .then(() => rpc<{ project_id: string; tasks: PickerTask[]; leases: PickerTaskLease[] }>("task.list", { project_id: projectId }))
      .then((result) => {
        if (generationRef.current !== gen) return;
        const tasks = result.tasks ?? [];
        const leases = result.leases ?? [];
        boardsRef.current[projectId] = { tasks, leases };
        if (kindRef.current === "tasks") {
          setItems(taskItems(tasks, leases));
          setSelected(0);
          setLoading(false);
          setStatus(taskStatus(tasks, leases));
        }
      })
      .catch((err) => notifyError(err, "tasks"));
  };

  useEffect(() => {
    runOpen(normalized.mode, {
      dataKind: normalized.dataKind,
      query: typeof context.query === "string" ? context.query : undefined,
      scope: typeof context.scope === "string" ? context.scope : null,
      staged: context.staged === true,
      seq: typeof context.seq === "number" ? context.seq : undefined,
      plugin:
        typeof context.plugin === "string" && typeof context.id === "string"
          ? {
              plugin: context.plugin,
              id: context.id,
              title: typeof context.title === "string" ? context.title : "",
            }
          : undefined,
    });
    return () => {
      closePicker();
    };
    // The context object changes whenever another picker is opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [context]);

  useEffect(() => {
    return () => {
      restoreThemeBackup();
    };
    // Restore a previewed theme if the overlay is torn down externally.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep previews backed by the daemon lazy and limited to the selected row.
  const focusId = (() => {
    const current = state;
    const ctxId = typeof context.sessionId === "string" ? context.sessionId : null;
    const workspace = current.workspaces[current.activeCwd];
    if (ctxId && current.sessions.some((item) => item.id === ctxId)) return ctxId;
    return workspace?.focused ?? null;
  })();

  const derived = useMemo(() => {
    if (mode === "sessions") {
      const workspace = state.workspaces[state.activeCwd];
      const rows = sessionRows({
        sessions: state.sessions as unknown as PickerSession[],
        projects: state.projects,
        workspaceSessions: workspace?.sessions ?? [],
        marks: new Set(marks),
        scope,
        query,
        focusedId: workspace?.focused ?? null,
      });
      return {
        items: rows.items,
        values: rows.rowSessions.map((session) => session.id),
        sessions: rows.rowSessions,
        agents: [] as PickerSubagent[],
      };
    }
    if (mode === "subagent-activity") {
      const transcript = focusId ? state.transcripts[focusId] : undefined;
      const rows = subagentRows(
        (transcript?.subagents ?? {}) as unknown as Record<string, PickerSubagent>,
        query,
      );
      return {
        items: rows.items,
        values: rows.agents.map((agent) => agent.id),
        sessions: [] as PickerSession[],
        agents: rows.agents,
      };
    }
    const { rows, scores } = filteredItemsScored(kind, items, query, {
      sessions: state.sessions as unknown as PickerSession[],
      projects: state.projects,
    });
    return {
      items: rows.map((index) => items[index]),
      values: rows.map((index) => items[index].value),
      sessions: [] as PickerSession[],
      agents: [] as PickerSubagent[],
      scores: rows.map((index) => scores[index] ?? 0),
    };
  }, [mode, kind, items, query, marks, scope, state.sessions, state.projects, state.workspaces, state.activeCwd, state.transcripts, focusId]);

  visibleRef.current = {
    items: derived.items,
    values: derived.values,
    sessions: derived.sessions,
    agents: derived.agents,
  };
  const visible = derived.items;
  const clampedSelected = visible.length ? Math.min(selected, visible.length - 1) : 0;
  const selectedItem = visible[clampedSelected] ?? null;
  const selectedValue = selectedItem && !isHeaderItem(selectedItem) ? selectedItem.value : null;
  const selectedSession = derived.sessions[clampedSelected] ?? null;
  const selectedAgent = derived.agents[clampedSelected] ?? null;

  useEffect(() => {
    if (visible.length === 0) {
      if (selected !== 0) setSelected(0);
      selectedRef.current = 0;
    } else if (selected > visible.length - 1) {
      const next = visible.length - 1;
      setSelected(next);
      selectedRef.current = next;
    }
  }, [visible.length, selected]);

  const previewKind = kind === "files" || kind === "sessions" || kind === "rewind" ? kind : null;
  const previewValue =
    previewKind === "sessions" ? selectedSession?.id ?? null : previewKind ? selectedValue : null;

  useEffect(() => {
    if (!previewKind || !previewValue) return;
    if (previewRef.current.key === previewValue) return;
    if ((previewKind === "files" || previewKind === "rewind") && !focusId) return;
    const gen = generationRef.current;
    const req = ++previewReqRef.current;
    setPreview({ key: previewValue, text: null, error: null, loading: true });
    previewRef.current = { key: previewValue, text: null, error: null, loading: true };
    const params: Record<string, unknown> = { kind: previewKind, value: previewValue };
    if (previewKind === "files" || previewKind === "rewind") params.session_id = focusId;
    void rpc<{ text?: string }>("picker.preview", params)
      .then((result) => {
        if (previewReqRef.current !== req || generationRef.current !== gen) return;
        setPreview({ key: previewValue, text: result.text ?? "", error: null, loading: false });
      })
      .catch((err) => {
        if (previewReqRef.current !== req || generationRef.current !== gen) return;
        setPreview({ key: previewValue, text: null, error: errorMessage(err), loading: false });
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewKind, previewValue, focusId]);

  useEffect(() => {
    if (previewKind && !previewValue) setPreview(EMPTY_PREVIEW);
  }, [previewKind, previewValue]);

  const previewText = useMemo(() => {
    const currentPreview = preview.key === previewValue ? preview : null;
    if (kind === "subagent-activity") {
      if (!selectedAgent) return "select a sub-agent";
      return previewTail(subagentPreview(selectedAgent), 40);
    }
    if (kind === "sessions") {
      if (!selectedSession) return "";
      if (currentPreview?.text != null) return previewTail(currentPreview.text, 40);
      return sessionPreview(selectedSession, currentPreview ?? undefined);
    }
    if (kind === "files") {
      if (currentPreview?.text != null) return previewHead(currentPreview.text, 200);
      if (currentPreview?.error) return `preview: ${currentPreview.error}`;
      if (currentPreview?.loading) return "loading file…";
      if (selectedItem?.preview) return previewHead(selectedItem.preview, 200);
      return selectedItem?.label ?? "";
    }
    if (kind === "rewind") {
      if (currentPreview?.text != null) return previewHead(currentPreview.text, 200);
      if (currentPreview?.error) return `snapshot preview: ${currentPreview.error}`;
      if (currentPreview?.loading) return "reading snapshots…";
      if (selectedItem?.preview) return previewHead(selectedItem.preview, 200);
      return selectedItem?.label ?? "";
    }
    if (!selectedItem) return "";
    if (kind === "diff") {
      const previewBody = selectedItem.preview ?? "";
      if (selectedItem.value.startsWith("<")) return previewBody;
      return diffPreviewTail(previewBody, 24);
    }
    if (selectedItem.preview) return previewHead(selectedItem.preview, 200);
    if (selectedItem.detail) return `${selectedItem.label}\n\n${selectedItem.detail}`;
    return selectedItem.label;
  }, [kind, selectedItem, selectedSession, selectedAgent, preview, previewValue]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    const key = event.key;
    if (event.ctrlKey || event.metaKey) {
      const lower = key.toLowerCase();
      if (lower === "j" || lower === "n") {
        event.preventDefault();
        movePicker(1);
        return;
      }
      if (lower === "k" || lower === "p") {
        event.preventDefault();
        movePicker(-1);
        return;
      }
      if (lower === "b") {
        event.preventDefault();
        movePicker(-10);
        return;
      }
      if (lower === "f") {
        event.preventDefault();
        movePicker(10);
        return;
      }
      if (lower === "r" && (kindRef.current === "models" || kindRef.current === "plan-models")) {
        event.preventDefault();
        const gen = generationRef.current;
        const nextKind = kindRef.current;
        setLoading(true);
        setStatus("model: refreshing provider catalogs…");
        void rpc<{ models?: PickerModelInfo[]; warnings?: string[]; stale?: boolean }>("model.list", {
          refresh: true,
        })
          .then((result) => {
            if (generationRef.current !== gen || kindRef.current !== nextKind) return;
            applyModelResult(nextKind, result);
          })
          .catch((err) => {
            if (generationRef.current !== gen) return;
            setLoading(false);
            setError(errorMessage(err));
          });
        return;
      }
      if (key === "Enter") {
        event.preventDefault();
        movePicker(1);
        return;
      }
      // Unmatched Ctrl/Meta chords fall through like the TUI's overlay key
      // handler; every plain binding below carries its own modifier guard.
    }
    if (key === "Escape") {
      event.preventDefault();
      handleClose();
      return;
    }
    if (key === "ArrowUp") {
      event.preventDefault();
      movePicker(-1);
      return;
    }
    if (key === "ArrowDown") {
      event.preventDefault();
      movePicker(1);
      return;
    }
    if (key === "Enter") {
      event.preventDefault();
      enterAt();
      return;
    }
    if (key === "Tab") {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      event.preventDefault();
      if (pickerTakesMarks(kindRef.current)) toggleMark(kindRef.current);
      return;
    }
    if (key === " " && kindRef.current === "mcp") {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      event.preventDefault();
      toggleMcp();
      return;
    }
    if (key === " " && kindRef.current === "diff") {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      event.preventDefault();
      toggleDiffPick();
      return;
    }
    if ((key === "r" || key === "x") && kindRef.current === "tasks") {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      event.preventDefault();
      routeTask(key === "r" ? "route" : "cancel");
      return;
    }
  };

  const onInputChange = (value: string) => {
    setQuery(value);
    queryRef.current = value;
    setSelected(0);
    selectedRef.current = 0;
    noteQueryChange(kindRef.current, value);
    previewThemeSelection(0);
  };

  const onPaste = (event: React.ClipboardEvent<HTMLInputElement>) => {
    const text = event.clipboardData?.getData("text") ?? "";
    if (!text) return;
    event.preventDefault();
    const next = queryRef.current + text;
    onInputChange(next);
  };

  const providerTitle = mode === "plugin" ? pluginProvider?.title ?? null : null;
  const title = `${providerTitle ?? PICKER_TITLES[kind]} (${visible.length})`;
  const hint = providerTitle ? "type to search · Enter choose · Esc close" : PICKER_HINTS[kind];
  const showPreview = pickerShowsPreview(kind);
  const emptyText = loading
    ? "loading…"
    : kind === "grep" && query.trim() === ""
      ? "type to search…"
      : "no matches";

  return (
    <Panel title={title} size="wide" onClose={handleClose}>
      <div className="picker-shell picker-simple">
        <div className="picker-list-pane">
          <input
            ref={inputRef}
            className="search-input full"
            value={query}
            onChange={(event) => onInputChange(event.target.value)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            placeholder="Filter…"
            aria-label="Filter picker"
          />
          <p className="muted tiny picker-hint">{hint}</p>
          {visible.length === 0 ? (
            <p className="muted small picker-empty">{emptyText}</p>
          ) : (
            <div
              className="picker-rows"
              role="listbox"
              aria-label={title}
              onWheel={(event) => {
                if (event.deltaY === 0) return;
                event.preventDefault();
                movePicker(event.deltaY > 0 ? 1 : -1);
              }}
            >
              {visible.map((item, index) => {
                const header = kind === "commands" && isHeaderItem(item);
                const marked = marks.includes(item.value);
                const active = index === clampedSelected;
                return (
                  <button
                    key={`${item.value}-${index}`}
                    type="button"
                    role="option"
                    aria-selected={active}
                    disabled={header}
                    className={`choice picker-row picker-simple-row ${active ? "selected" : ""} ${header ? "picker-header" : ""}`}
                    onMouseEnter={() => {
                      if (header) return;
                      setSelected(index);
                      selectedRef.current = index;
                    }}
                    onClick={() => {
                      if (header) return;
                      setSelected(index);
                      selectedRef.current = index;
                      enterAt(index);
                    }}
                  >
                    {marked || (kind === "diff" && marks.includes(item.value)) ? (
                      <span className="picker-row-mark" aria-hidden="true">
                        <TranscriptIcon name="dot" size={12} />
                      </span>
                    ) : null}
                    <span className="picker-row-label">
                      {header ? `▍ ${item.label}` : item.label}
                    </span>
                    {item.detail &&
                    kind !== "timeline" &&
                    kind !== "subagent-activity" &&
                    !header ? (
                      <span className="muted tiny picker-row-detail">{item.detail}</span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          )}
        </div>
        {showPreview ? (
          <div className="picker-preview-pane">
            {previewText ? (
              <pre className="picker-preview">{previewText}</pre>
            ) : (
              <p className="muted small">Select a row to preview it.</p>
            )}
          </div>
        ) : null}
      </div>
    </Panel>
  );
}
