import { useEffect, useState } from "react";
import type { PendingInput } from "../api/web";
import { useRuntimeActions } from "../state/runtime";
import { TranscriptIcon } from "./icons";

interface AnswerState {
  selected: string;
  custom: string;
}

export function InputCard({ input, sessionId }: { input: PendingInput; sessionId: string }) {
  const { rpc, dispatch, toast, notifyError } = useRuntimeActions();
  const [answers, setAnswers] = useState<Record<string, AnswerState>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setAnswers({});
    setBusy(false);
    setError(null);
  }, [input.input_id]);

  const valuesFor = (questionId: string): string[] => {
    const answer = answers[questionId];
    if (!answer) return [];
    const values: string[] = [];
    if (answer.selected) values.push(answer.selected);
    const custom = answer.custom.trim();
    if (custom && !values.includes(custom)) values.push(custom);
    return values;
  };

  const allAnswered = input.questions.every((question) => valuesFor(question.id).length > 0);

  const submit = async () => {
    if (!allAnswered || busy) return;
    setBusy(true);
    setError(null);
    try {
      const payload: Record<string, string[]> = {};
      for (const question of input.questions) {
        payload[question.id] = valuesFor(question.id);
      }
      const result = await rpc<{ accepted: boolean }>("input.respond", {
        session_id: sessionId,
        input_id: input.input_id,
        answers: payload,
      });
      if (!result.accepted) {
        setError("This question is no longer pending or an answer is invalid.");
        dispatch({ type: "inputs/remove", sessionId, inputId: input.input_id });
        return;
      }
      toast("success", "Answer sent");
      dispatch({ type: "inputs/remove", sessionId, inputId: input.input_id });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      notifyError(err, "answer question");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="input-card" aria-label="Question awaiting answer">
      <header className="approval-head">
        <div className="row gap-sm wrap align-center">
          <span className="approval-icon question" aria-hidden="true"><TranscriptIcon name="question" /></span>
          <strong>Question from eikasia</strong>
          <span className="badge badge-accent">{input.questions.length} {input.questions.length === 1 ? "question" : "questions"}</span>
        </div>
      </header>
      {input.questions.map((question) => {
        const answer = answers[question.id] ?? { selected: "", custom: "" };
        const update = (patch: Partial<AnswerState>) =>
          setAnswers((previous) => ({
            ...previous,
            [question.id]: { ...answer, ...patch },
          }));
        return (
          <fieldset key={question.id} className="question-block">
            {question.header ? <legend className="question-header">{question.header}</legend> : null}
            <p className="question-text">{question.question}</p>
            {question.options && question.options.length > 0 ? (
              <div className="choice-list compact">
                {question.options.map((option) => {
                  const selected = answer.selected === option.label;
                  return (
                    <button
                      key={option.label}
                      type="button"
                      className={`choice ${selected ? "selected" : ""}`}
                      aria-pressed={selected}
                      disabled={busy}
                      onClick={() => update({ selected: selected ? "" : option.label })}
                    >
                      <div className="row gap-sm align-center wrap">
                        <span className={`radio-dot ${selected ? "selected" : ""}`} aria-hidden="true" />
                        <strong>{option.label}</strong>
                      </div>
                      {option.description ? (
                        <span className="muted small">{option.description}</span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ) : null}
            <label className="field compact-field">
              <span>{question.options?.length ? "Other / custom answer" : "Your answer"}</span>
              <input
                value={answer.custom}
                disabled={busy}
                placeholder={question.options?.length ? "Type a different answer…" : "Type your answer…"}
                onChange={(event) => update({ custom: event.target.value })}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && allAnswered && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    void submit();
                  }
                }}
              />
            </label>
          </fieldset>
        );
      })}
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      <footer className="approval-actions">
        <button
          type="button"
          className="primary"
          disabled={!allAnswered || busy}
          onClick={() => void submit()}
        >
          {busy ? "Sending…" : "Submit answer"}
        </button>
        {!allAnswered ? (
          <span className="muted small">Answer every question to continue.</span>
        ) : null}
      </footer>
    </section>
  );
}
