import { useEffect, useState, type FormEvent } from "react";
import { EikasiaError } from "../../../clients/ts/src/index.ts";
import { WebLoginError } from "../api/web";
import { errorMessage, useRuntimeActions, useRuntimeSelector, shallowEqual } from "../state/runtime";

export function LoginPage() {
  const state = useRuntimeSelector(
    (s) => ({ probeVersion: s.probeVersion }),
    shallowEqual,
  );
  const { login } = useRuntimeActions();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryAt, setRetryAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!retryAt) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [retryAt]);

  const cooldown = retryAt ? Math.max(0, Math.ceil((retryAt - now) / 1000)) : 0;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!password || busy || cooldown > 0) return;
    setBusy(true);
    setError(null);
    try {
      await login(password);
    } catch (err) {
      if (err instanceof WebLoginError && err.code === "rate_limited") {
        const seconds = err.retryAfter ?? 60;
        setRetryAt(Date.now() + seconds * 1000);
        setError(`Too many attempts. Try again in ${seconds}s.`);
      } else if (err instanceof EikasiaError && err.code === "invalid_credentials") {
        setError("Incorrect password.");
      } else {
        setError(errorMessage(err));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="login-screen">
      <form className="login-card" onSubmit={submit}>
        <div className="brand-mark" aria-hidden="true">e</div>
        <h1>Sign in to eikasia</h1>
        <p className="muted">
          This browser session has owner access to the daemon and its workspaces.
        </p>
        <label className="field">
          <span>Web password</span>
          <input
            type="password"
            name="password"
            autoComplete="current-password"
            autoFocus
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="Enter server.web_password"
            aria-invalid={Boolean(error)}
            aria-describedby={error ? "login-error" : undefined}
          />
        </label>
        {error ? (
          <p id="login-error" className="form-error" role="alert">
            {error}
          </p>
        ) : null}
        <button
          type="submit"
          className="primary wide-button"
          disabled={busy || !password || cooldown > 0}
        >
          {busy ? "Signing in…" : cooldown > 0 ? `Wait ${cooldown}s` : "Sign in"}
        </button>
        <p className="muted small login-foot">
          {state.probeVersion ? `eikasiad ${state.probeVersion}` : "eikasia web"}
        </p>
      </form>
    </main>
  );
}
