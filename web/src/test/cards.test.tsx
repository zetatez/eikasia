import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { PendingApproval, PendingInput } from "../api/web";
import { ApprovalCard } from "../transcript/ApprovalCard";
import { InputCard } from "../transcript/InputCard";
import { RuntimeTestProvider, makeRuntime } from "./helpers";

function toolApproval(overrides: Partial<PendingApproval> = {}): PendingApproval {
  return {
    approval_id: "a1",
    tool: "exec_command",
    summary: "Run cargo test",
    reasons: ["Runs a build command"],
    arguments: { command: "cargo test" },
    allow_always: true,
    ...overrides,
  };
}

describe("ApprovalCard", () => {
  it("approves a tool call and clears the pending card", async () => {
    const rpc = vi.fn(async () => ({ accepted: true }));
    const dispatch = vi.fn();
    const refreshApprovals = vi.fn(async () => undefined);
    const runtime = makeRuntime({ rpc, dispatch, refreshApprovals });
    render(
      <RuntimeTestProvider runtime={runtime}>
        <ApprovalCard approval={toolApproval()} sessionId="s1" />
      </RuntimeTestProvider>,
    );

    expect(screen.getByText("Tool approval")).toBeInTheDocument();
    expect(screen.getByText("Run cargo test")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("approval.respond", expect.objectContaining({
      session_id: "s1",
      approval_id: "a1",
      decision: "approve",
      scope: "once",
    })));
    expect(dispatch).toHaveBeenCalledWith({
      type: "approvals/remove",
      sessionId: "s1",
      approvalId: "a1",
    });
    expect(refreshApprovals).toHaveBeenCalledWith("s1");
    expect(runtime.toast).toHaveBeenCalledWith("success", "Approved");
  });

  it("supports always-allow scopes and denial with a reason", async () => {
    const rpc = vi.fn(async () => ({ accepted: true }));
    const runtime = makeRuntime({ rpc });
    render(
      <RuntimeTestProvider runtime={runtime}>
        <ApprovalCard approval={toolApproval()} sessionId="s1" />
      </RuntimeTestProvider>,
    );

    fireEvent.change(screen.getByRole("combobox"), { target: { value: "project" } });
    fireEvent.click(screen.getByRole("button", { name: "Always allow" }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("approval.respond", expect.objectContaining({
      decision: "always",
      scope: "project",
    })));

    rpc.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    rpc.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Add reason" }));
    fireEvent.change(screen.getByPlaceholderText("Why this tool call is denied"), {
      target: { value: "not needed" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Deny" }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("approval.respond", expect.objectContaining({
      decision: "deny",
      reason: "not needed",
    })));
  });

  it("applies only the selected hunks of a staged patch", async () => {
    const rpc = vi.fn(async () => ({ accepted: true, applied: true }));
    const dispatch = vi.fn();
    const runtime = makeRuntime({ rpc, dispatch });
    const approval: PendingApproval = {
      approval_id: "p1",
      patch_id: "p1",
      kind: "patch",
      tool: "write",
      summary: "Change two files",
      path: "src/main.rs",
      hunks: [
        { index: 0, header: "@@ -1 +1 @@", lines: ["-old", "+new"], path: "a.rs" },
        { index: 1, header: "@@ -2 +2 @@", lines: ["-old2", "+new2"], path: "b.rs" },
      ],
    };
    render(
      <RuntimeTestProvider runtime={runtime}>
        <ApprovalCard approval={approval} sessionId="s1" />
      </RuntimeTestProvider>,
    );

    expect(screen.getByText("Patch approval")).toBeInTheDocument();
    const boxes = screen.getAllByRole("checkbox");
    expect(boxes).toHaveLength(2);
    fireEvent.click(boxes[1]);
    const apply = screen.getByRole("button", { name: "Apply 1/2 hunks" });
    fireEvent.click(apply);
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("patch.apply", {
      session_id: "s1",
      patch_id: "p1",
      hunks: [0],
    }));
    expect(dispatch).toHaveBeenCalledWith({
      type: "approvals/remove",
      sessionId: "s1",
      approvalId: "p1",
    });
  });

  it("revises a staged patch after loading its current text", async () => {
    const rpc = vi.fn(async (method: string) => {
      if (method === "patch.get") return { session_id: "s1", patch_id: "p1", path: "a.rs", text: "original" };
      if (method === "patch.revise") return { accepted: true };
      return {};
    });
    const runtime = makeRuntime({ rpc });
    render(
      <RuntimeTestProvider runtime={runtime}>
        <ApprovalCard
          approval={{
            approval_id: "p1",
            patch_id: "p1",
            kind: "patch",
            tool: "write",
            summary: "Change",
            diff: "--- a\n+++ b\n",
          }}
          sessionId="s1"
        />
      </RuntimeTestProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Revise…" }));
    const textarea = await screen.findByDisplayValue("original");
    fireEvent.change(textarea, { target: { value: "revised text" } });
    fireEvent.click(screen.getByRole("button", { name: "Save revised patch" }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("patch.revise", {
      session_id: "s1",
      patch_id: "p1",
      text: "revised text",
    }));
  });
});

describe("InputCard", () => {
  it("answers questions with selected options and custom text", async () => {
    const rpc = vi.fn(async () => ({ accepted: true }));
    const dispatch = vi.fn();
    const runtime = makeRuntime({ rpc, dispatch });
    const input: PendingInput = {
      input_id: "i1",
      questions: [
        {
          id: "q1",
          header: "Deploy",
          question: "Proceed?",
          options: [
            { label: "Yes", description: "Deploy now" },
            { label: "No", description: "Cancel" },
          ],
        },
        { id: "q2", question: "Environment", options: [] },
      ],
    };
    render(
      <RuntimeTestProvider runtime={runtime}>
        <InputCard input={input} sessionId="s1" />
      </RuntimeTestProvider>,
    );

    const submit = screen.getByRole("button", { name: "Submit answer" });
    expect(submit).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: /Yes/ }));
    fireEvent.change(screen.getByPlaceholderText("Type your answer…"), {
      target: { value: "staging" },
    });
    expect(submit).not.toBeDisabled();
    fireEvent.click(submit);
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("input.respond", {
      session_id: "s1",
      input_id: "i1",
      answers: { q1: ["Yes"], q2: ["staging"] },
    }));
    expect(dispatch).toHaveBeenCalledWith({ type: "inputs/remove", sessionId: "s1", inputId: "i1" });
    expect(runtime.toast).toHaveBeenCalledWith("success", "Answer sent");
  });

  it("removes a stale question and shows an error when the daemon rejects it", async () => {
    const rpc = vi.fn(async () => ({ accepted: false }));
    const dispatch = vi.fn();
    const runtime = makeRuntime({ rpc, dispatch });
    render(
      <RuntimeTestProvider runtime={runtime}>
        <InputCard
          input={{
            input_id: "i1",
            questions: [{ id: "q1", question: "Continue?", options: [{ label: "Yes" }] }],
          }}
          sessionId="s1"
        />
      </RuntimeTestProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: /Yes/ }));
    fireEvent.click(screen.getByRole("button", { name: "Submit answer" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("no longer pending");
    expect(dispatch).toHaveBeenCalledWith({ type: "inputs/remove", sessionId: "s1", inputId: "i1" });
  });
});
