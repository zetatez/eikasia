import { useState } from "react";
import { Panel } from "../components/Panel";
import { useRuntime } from "../state/runtime";

export function TextPanel({ context }: { context: Record<string, unknown> }) {
  const { closePanel, toast } = useRuntime();
  const title = typeof context.title === "string" ? context.title : "Output";
  const subtitle = typeof context.subtitle === "string" ? context.subtitle : undefined;
  const body = typeof context.body === "string" ? context.body : "";
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(body);
      setCopied(true);
      toast("success", "Copied to clipboard");
    } catch {
      try {
        const input = document.createElement("textarea");
        input.value = body;
        input.style.position = "fixed";
        input.style.opacity = "0";
        document.body.appendChild(input);
        input.select();
        const ok = document.execCommand("copy");
        input.remove();
        if (!ok) throw new Error("copy failed");
        setCopied(true);
        toast("success", "Copied to clipboard");
      } catch {
        toast("warning", "Clipboard access is unavailable");
      }
    }
  };

  return (
    <Panel
      title={title}
      subtitle={subtitle}
      size="wide"
      onClose={closePanel}
      footer={
        <button type="button" className="ghost small-button" onClick={() => void copy()}>
          {copied ? "Copied" : "Copy"}
        </button>
      }
    >
      <pre className="tool-pre" style={{ whiteSpace: "pre-wrap", maxHeight: "60vh", overflow: "auto" }}>{body}</pre>
    </Panel>
  );
}