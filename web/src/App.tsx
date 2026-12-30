import { Suspense, lazy, useEffect } from "react";
import { LoginPage } from "./auth/LoginPage";
import { RuntimeProvider, useRuntimeSelector } from "./state/runtime";

// Keep the authenticated workbench (composer, transcript, sidebar, command
// runner) out of the login screen's initial bundle.
const Workbench = lazy(() =>
  import("./Workbench").then((module) => ({ default: module.Workbench })),
);

function Splash({ label }: { label: string }) {
  return (
    <main className="splash-screen" role="status" aria-live="polite">
      <div className="splash-card">
        <div className="brand-mark" aria-hidden="true">e</div>
        <p className="muted">{label}</p>
        <span className="spinner" aria-hidden="true" />
      </div>
    </main>
  );
}

function AppGate() {
  const auth = useRuntimeSelector((state) => state.auth);
  useEffect(() => {
    document.title = auth === "authenticated" ? "eikasia" : "eikasia · sign in";
  }, [auth]);

  if (auth === "probing") {
    return <Splash label="Connecting to eikasiad…" />;
  }
  if (auth === "unauthenticated") {
    return <LoginPage />;
  }
  return (
    <Suspense fallback={<Splash label="Loading workspace…" />}>
      <Workbench />
    </Suspense>
  );
}

export function App() {
  return (
    <RuntimeProvider>
      <AppGate />
    </RuntimeProvider>
  );
}
