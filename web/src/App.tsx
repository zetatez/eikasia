import { useEffect } from "react";
import { LoginPage } from "./auth/LoginPage";
import { RuntimeProvider, useRuntimeSelector } from "./state/runtime";
import { Workbench } from "./Workbench";

function AppGate() {
  const auth = useRuntimeSelector((state) => state.auth);
  useEffect(() => {
    document.title = auth === "authenticated" ? "eikasia" : "eikasia · sign in";
  }, [auth]);

  if (auth === "probing") {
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
  if (auth === "unauthenticated") {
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
