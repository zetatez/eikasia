import { useEffect, useMemo, useRef, useState } from "react";
import { Panel } from "../components/Panel";
import { useRuntimeActions } from "../state/runtime";

export function TextPanel({ context }: { context: Record<string, unknown> }) {
  const { dispatch } = useRuntimeActions();
  const title = typeof context.title === "string" ? context.title : "Output";
  const subtitle = typeof context.subtitle === "string" ? context.subtitle : undefined;
  const body = typeof context.body === "string" ? context.body : "";
  const lines = useMemo(() => body.split("\n"), [body]);
  const last = Math.max(0, lines.length - 1);
  const [scroll, setScroll] = useState(0);
  const bodyRef = useRef<HTMLPreElement | null>(null);

  const close = () => {
    dispatch({ type: "ui/panel", panel: null, context: {}, pluginPanel: null });
    dispatch({ type: "status/set", status: "closed" });
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(body);
    } catch {
      try {
        const input = document.createElement("textarea");
        input.value = body;
        input.style.position = "fixed";
        input.style.opacity = "0";
        document.body.appendChild(input);
        input.select();
        document.execCommand("copy");
        input.remove();
      } catch {
        // Clipboard access is best-effort.
      }
    }
  };

  useEffect(() => {
    const move = (delta: number) =>
      setScroll((current) => Math.max(0, Math.min(last, current + delta)));
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey) {
        const key = event.key.toLowerCase();
        if (key === "j" || key === "n") {
          event.preventDefault();
          move(1);
          return;
        }
        if (key === "k" || key === "p") {
          event.preventDefault();
          move(-1);
          return;
        }
        return;
      }
      if (event.altKey) return;
      switch (event.key) {
        case "Escape":
        case "q":
        case "Q":
          event.preventDefault();
          close();
          break;
        case "j":
        case "ArrowDown":
          event.preventDefault();
          move(1);
          break;
        case "k":
        case "ArrowUp":
          event.preventDefault();
          move(-1);
          break;
        case "PageDown":
        case " ":
          event.preventDefault();
          move(12);
          break;
        case "PageUp":
          event.preventDefault();
          move(-12);
          break;
        case "g":
        case "Home":
          event.preventDefault();
          setScroll(0);
          break;
        case "G":
        case "End":
          event.preventDefault();
          setScroll(last);
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [last]);

  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = scroll * 18;
  }, [scroll, body]);

  return (
    <Panel
      title={title}
      subtitle={subtitle}
      size="wide"
      onClose={close}
      footer={
        <button type="button" className="ghost small-button" onClick={() => void copy()}>
          Copy
        </button>
      }
    >
      <pre
        ref={bodyRef}
        className="tool-pre"
        style={{ whiteSpace: "pre-wrap", maxHeight: "60vh", overflow: "auto" }}
      >
        {body}
      </pre>
    </Panel>
  );
}