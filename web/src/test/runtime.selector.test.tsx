import { act, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  RuntimeActionsContext,
  RuntimeStoreContext,
  createRuntimeStore,
  shallowEqual,
  useRuntimeActions,
  useRuntimeSelector,
  type RuntimeActions,
} from "../state/runtime";
import { initialAppState, type AppState } from "../state/store";

function withState(patch: Partial<AppState>): AppState {
  return { ...initialAppState(), ...patch };
}

describe("runtime selector subscriptions", () => {
  it("re-renders only when the selected slice changes", () => {
    const store = createRuntimeStore(withState({ connection: "open", status: "first" }));
    const renders = vi.fn();
    function Probe() {
      renders();
      const connection = useRuntimeSelector((state) => state.connection);
      return <span data-testid="conn">{connection}</span>;
    }

    render(
      <RuntimeStoreContext.Provider value={store}>
        <Probe />
      </RuntimeStoreContext.Provider>,
    );
    expect(renders).toHaveBeenCalledTimes(1);

    act(() => {
      store.setState(withState({ connection: "open", status: "second" }));
      store.notify();
    });
    expect(renders).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("conn")).toHaveTextContent("open");

    act(() => {
      store.setState(withState({ connection: "closed", status: "second" }));
      store.notify();
    });
    expect(renders).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("conn")).toHaveTextContent("closed");
  });

  it("supports shallowEqual for selectors that build small objects", () => {
    const store = createRuntimeStore(withState({ connection: "open", status: "a" }));
    const renders = vi.fn();
    function Probe() {
      renders();
      const slice = useRuntimeSelector(
        (state) => ({ connection: state.connection, status: state.status }),
        shallowEqual,
      );
      return <span data-testid="slice">{slice.connection}:{slice.status}</span>;
    }
    render(
      <RuntimeStoreContext.Provider value={store}>
        <Probe />
      </RuntimeStoreContext.Provider>,
    );
    expect(renders).toHaveBeenCalledTimes(1);

    act(() => {
      store.setState(withState({ connection: "open", status: "b", auth: "authenticated" }));
      store.notify();
    });
    expect(renders).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("slice")).toHaveTextContent("open:b");

    act(() => {
      store.setState(withState({ connection: "open", status: "b", auth: "unauthenticated" }));
      store.notify();
    });
    expect(renders).toHaveBeenCalledTimes(2);
  });

  it("keeps useRuntimeActions references stable across state updates", () => {
    const store = createRuntimeStore(withState({}));
    const actions = { dispatch: vi.fn(), rpc: vi.fn() } as unknown as RuntimeActions;
    const renders = vi.fn();
    let seen: RuntimeActions | null = null;
    function Probe() {
      renders();
      seen = useRuntimeActions();
      return <span>actions</span>;
    }
    render(
      <RuntimeStoreContext.Provider value={store}>
        <RuntimeActionsContext.Provider value={actions}>
          <Probe />
        </RuntimeActionsContext.Provider>
      </RuntimeStoreContext.Provider>,
    );
    expect(seen).toBe(actions);
    act(() => {
      store.setState(withState({ status: "changed" }));
      store.notify();
    });
    expect(renders).toHaveBeenCalledTimes(1);
    expect(seen).toBe(actions);
  });
});
