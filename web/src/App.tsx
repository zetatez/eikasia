import { useEffect } from "react";
import { LoginPage } from "./auth/LoginPage";
import { RuntimeProvider, useRuntime } from "./state/runtime";
import { Workbench } from "./Workbench";

function AppGate() {
  const { state } = useRuntime();
  useEffect(() => {
    document.title = state.auth === "authenticated" ? "eikasia" : "eikasia · sign in";
  }, [state.auth]);

  if (state.auth === "probing") {
    return (
      <main className="splash-screen" role="status" aria-live="polite">
        <div className="splash-card">
          <div className="brand-mark" aria-hidden="true">e</div>
          <p className="muted">Connecting to eikasiad…</p>
          <span className="spinner" aria-hidden="true" />
        </div>
      </main>
    );
  }
  if (state.auth === "unauthenticated") {
    return <LoginPage />;
  }
  return <Workbench />;
}

export function App() {
  return (
    <RuntimeProvider>
      <AppGate />
    </RuntimeProvider>
  );
}
