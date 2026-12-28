import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { emptyTranscript, initialAppState } from "../state/store";
import { appendStreaming, getStreaming, resetAllStreaming, resetStreaming } from "../state/streaming";
import { Transcript } from "../transcript/Transcript";
import { RuntimeTestProvider, makeRuntime } from "./helpers";

afterEach(() => {
  resetAllStreaming();
});

describe("streaming token store", () => {
  it("accumulates text and reasoning independently and resets", () => {
    appendStreaming("s1", "Hel", undefined);
    appendStreaming("s1", "lo", undefined);
    appendStreaming("s1", undefined, "think");
    expect(getStreaming("s1")).toEqual({ text: "Hello", reasoning: "think" });
    resetStreaming("s1");
    expect(getStreaming("s1")).toEqual({ text: "", reasoning: "" });
  });

  it("transcript renders live tokens outside the global transcript state", () => {
    const base = initialAppState();
    const transcript = emptyTranscript(null);
    const runtime = makeRuntime({
      state: {
        ...base,
        sessions: [],
        transcripts: { s1: { ...transcript, loaded: true } },
      },
    });
    render(
      <RuntimeTestProvider runtime={runtime}>
        <Transcript sessionId="s1" />
      </RuntimeTestProvider>,
    );
    act(() => {
      appendStreaming("s1", "streamed answer", undefined);
    });
    expect(screen.getByText("streamed answer")).toBeInTheDocument();
    act(() => {
      resetStreaming("s1");
    });
    expect(screen.queryByText("streamed answer")).not.toBeInTheDocument();
  });
});
