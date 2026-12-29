import { useMemo, type ReactNode } from "react";
import {
  RuntimeActionsContext,
  RuntimeContext,
  RuntimeStoreContext,
  createRuntimeStore,
  type RuntimeActions,
  type RuntimeValue,
} from "../state/runtime";
import { initialAppState, type AppState } from "../state/store";
import { vi } from "vitest";

type RuntimeOverrides = Omit<Partial<RuntimeValue>, "rpc"> & {
  rpc?: RuntimeValue["rpc"] | ReturnType<typeof vi.fn>;
};

export function makeRuntime(overrides: RuntimeOverrides = {}): RuntimeValue {
  const { rpc: rpcOverride, ...rest } = overrides;
  const state: AppState = rest.state ?? initialAppState();
  return {
    state,
    dispatch: vi.fn(),
    prefs: {
      theme: "system",
      colorscheme: null,
      fontSize: 13,
      defaultLayout: null,
      math: true,
      editor: "vim",
      railOpen: false,
      railWidth: null,
    },
    setTheme: vi.fn(),
    setColorscheme: vi.fn(),
    setFontSize: vi.fn(),
    setDefaultLayout: vi.fn(),
    setMath: vi.fn(),
    setEditor: vi.fn(),
    setRailOpen: vi.fn(),
    setRailWidth: vi.fn(),
    call: vi.fn(async () => null),
    notifyError: vi.fn(),
    toast: vi.fn(),
    login: vi.fn(async () => undefined),
    logout: vi.fn(async () => undefined),
    refreshSessions: vi.fn(async () => null),
    refreshApprovals: vi.fn(async () => undefined),
    ensureTranscript: vi.fn(async () => undefined),
    reloadTranscript: vi.fn(async () => undefined),
    loadOlder: vi.fn(async () => undefined),
    openSession: vi.fn(async () => undefined),
    createSession: vi.fn(async () => null),
    addPane: vi.fn(async () => undefined),
    removePane: vi.fn(),
    focusPane: vi.fn(),
    rotatePane: vi.fn(),
    setLayout: vi.fn(),
    cycleLayout: vi.fn(),
    sendPrompt: vi.fn(async () => ({ session: undefined as never, turn_id: "t", queued: false })),
    cancelTurn: vi.fn(async () => undefined),
    recallQueued: vi.fn(async () => null),
    uploadImage: vi.fn(async () => ({ blob: "b", mime: "image/png", bytes: 1 })),
    openPanel: vi.fn(),
    closePanel: vi.fn(),
    setStatus: vi.fn(),
    setError: vi.fn(),
    refreshCommands: vi.fn(async () => undefined),
    refreshPluginHealth: vi.fn(async () => ({ total: 0, failed: 0, degraded: 0 })),
    openText: vi.fn(),
    openPluginSurface: vi.fn(),
    showPluginPanel: vi.fn(),
    applyPluginUiActionResult: vi.fn(async () => undefined),
    applyPluginCommandResult: vi.fn(async () => undefined),
    ...rest,
    rpc: (rpcOverride ?? vi.fn(async () => ({}))) as RuntimeValue["rpc"],
  };
}

export function RuntimeTestProvider({
  runtime,
  children,
}: {
  runtime: RuntimeValue;
  children: ReactNode;
}) {
  const { state, ...actions } = runtime;
  const store = useMemo(() => createRuntimeStore(state), [state]);
  return (
    <RuntimeContext.Provider value={runtime}>
      <RuntimeStoreContext.Provider value={store}>
        <RuntimeActionsContext.Provider value={actions as RuntimeActions}>
          {children}
        </RuntimeActionsContext.Provider>
      </RuntimeStoreContext.Provider>
    </RuntimeContext.Provider>
  );
}
