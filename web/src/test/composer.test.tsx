import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Session } from "../../../clients/ts/src/index.ts";
import { Composer } from "../composer/Composer";
import { initialAppState } from "../state/store";
import { RuntimeTestProvider, makeRuntime } from "./helpers";

function session(): Session {
  return {
    id: "s1",
    name: "Thread",
    cwd: "/repo",
    status: "idle",
    model: "test-model",
    plan_model: null,
    parent_id: null,
    forked_from_seq: null,
    worktree: null,
    origin: "user",
    mode: "build",
    interrupt: "always",
    agent: null,
    archived: false,
    project_id: null,
    role: "worker",
    name_source: "manual",
    auto_name_turns: 0,
    created_at: 1,
    updated_at: 1,
  } as Session;
}

describe("Composer image attachments", () => {
  it("skips oversized files without mis-pairing the remaining upload and sends blob ids", async () => {
    const base = initialAppState();
    const state = {
      ...base,
      config: {
        version: "0.9",
        layouts: { enabled: ["grid"], default: "grid" },
        images: { max_prompt_images: 2, max_image_bytes: 100 },
        features: {},
      },
    };
    const uploadImage = vi.fn(async (_file: File | Blob, _name?: string) => ({
      blob: "b1",
      mime: "image/png",
      bytes: 12,
      name: "small.png",
    }));
    const sendPrompt = vi.fn(async () => ({
      session: session(),
      turn_id: "t1",
      queued: false,
    }));
    const toast = vi.fn();
    const runtime = makeRuntime({
      state,
      uploadImage,
      sendPrompt,
      toast,
      rpc: vi.fn(async (method: string) => {
        if (method === "draft.get") return { text: "" };
        if (method === "draft.set") return { text: "" };
        return {};
      }) as never,
    });
    const { container } = render(
      <RuntimeTestProvider runtime={runtime}>
        <Composer session={session()} />
      </RuntimeTestProvider>,
    );

    const big = new File(["x".repeat(200)], "big.png", { type: "image/png" });
    const small = new File(["x".repeat(12)], "small.png", { type: "image/png" });
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();
    fireEvent.change(input!, { target: { files: [big, small] } });

    await waitFor(() => expect(uploadImage).toHaveBeenCalledTimes(1));
    expect((uploadImage.mock.calls[0][0] as File).name).toBe("small.png");
    expect(screen.getByText(/big\.png.*limit/i)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Message input"), { target: { value: "look at this" } });
    const send = screen.getByRole("button", { name: "Send" });
    await waitFor(() => expect(send).not.toBeDisabled());
    fireEvent.click(send);
    await waitFor(() => expect(sendPrompt).toHaveBeenCalledWith("s1", "look at this", ["blob:b1"]));
    expect(screen.queryByText("small.png")).toBeNull();
  });

  it("runs slash commands without submitting a prompt", async () => {
    const base = initialAppState();
    const state = { ...base, config: { version: "0.9", layouts: { enabled: ["grid"], default: "grid" }, images: { max_prompt_images: 2, max_image_bytes: 1000 }, features: {} } };
    const sendPrompt = vi.fn();
    const openPanel = vi.fn();
    const runtime = makeRuntime({
      state,
      sendPrompt,
      openPanel,
      rpc: vi.fn(async () => ({ text: "" })) as never,
    });
    render(
      <RuntimeTestProvider runtime={runtime}>
        <Composer session={session()} />
      </RuntimeTestProvider>,
    );
    const box = screen.getByLabelText("Message input");
    fireEvent.change(box, { target: { value: "/help" } });
    // Slash menu opens with all commands; Enter on the exact slash executes it.
    expect(screen.getByRole("listbox", { name: "Slash command suggestions" })).toBeInTheDocument();
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(openPanel).toHaveBeenCalledWith("help"));
    expect(sendPrompt).not.toHaveBeenCalled();
  });
});
