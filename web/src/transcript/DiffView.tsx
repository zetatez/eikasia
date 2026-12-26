interface DiffViewProps {
  diff: string;
  className?: string;
}

export function DiffView({ diff, className = "" }: DiffViewProps) {
  const lines = diff.split("\n");
  return (
    <pre className={`diff-view ${className}`} aria-label="Diff">
      {lines.map((line, index) => {
        let tone = "diff-context";
        if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff ")) {
          tone = "diff-meta";
        } else if (line.startsWith("@@")) {
          tone = "diff-hunk";
        } else if (line.startsWith("+")) {
          tone = "diff-add";
        } else if (line.startsWith("-")) {
          tone = "diff-del";
        }
        return (
          <span key={index} className={`diff-line ${tone}`}>
            {line || " "}
            {"\n"}
          </span>
        );
      })}
    </pre>
  );
}

export function HunkPreview({
  lines,
  selected,
  onToggle,
  index,
  header,
  path,
}: {
  lines: string[];
  selected?: boolean;
  onToggle?: () => void;
  index?: number;
  header?: string;
  path?: string | null;
}) {
  return (
    <div className={`hunk-preview ${selected ? "selected" : ""}`}>
      <div className="hunk-head">
        {onToggle ? (
          <label className="checkbox-row">
            <input type="checkbox" checked={selected} onChange={onToggle} />
            <span>Hunk {index !== undefined ? index + 1 : ""}</span>
          </label>
        ) : null}
        {path ? <span className="mono muted small">{path}</span> : null}
        {header ? <span className="mono small">{header}</span> : null}
      </div>
      <pre className="hunk-lines">
        {lines.map((line, lineIndex) => {
          const tone = line.startsWith("+")
            ? "diff-add"
            : line.startsWith("-")
              ? "diff-del"
              : "diff-context";
          return (
            <span key={lineIndex} className={`diff-line ${tone}`}>
              {line || " "}
              {"\n"}
            </span>
          );
        })}
      </pre>
    </div>
  );
}
