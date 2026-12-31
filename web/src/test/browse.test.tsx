import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { BrowsePanel } from "../features/BrowsePanel";
import { initialAppState } from "../state/store";
import { RuntimeTestProvider, makeRuntime } from "./helpers";

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

const root = "/repo";
const child = "/repo/src";

function browseResult(path: string, showHidden: boolean) {
  if (path.endsWith(".md")) throw new Error("cannot open README.md: not a directory");
  if (path === "/repo/src") {
    return {
      path: child,
      parent: "/repo",
      entries: [{ name: "main.ts", path: "/repo/src/main.ts", kind: "file", git: false }],
      truncated: false,
      places: [
        { label: "Home", path: "/home/me" },
        { label: "Root", path: "/" },
        { label: "Current", path: child },
      ],
    };
  }
  if (path === "/") {
    return {
      path: "/",
      parent: null,
      entries: [
        { name: "home", path: "/home", kind: "dir", git: false },
        { name: "repo", path: root, kind: "dir", git: false },
      ],
      truncated: false,
      places: [
        { label: "Home", path: "/home/me" },
        { label: "Root", path: "/" },
        { label: "Current", path: "/" },
      ],
    };
  }
  if (path === "/home/me") {
    return {
      path: "/home/me",
      parent: "/home",
      entries: [{ name: "notes", path: "/home/me/notes", kind: "dir", git: false }],
      truncated: false,
      places: [
        { label: "Home", path: "/home/me" },
        { label: "Root", path: "/" },
        { label: "Current", path: "/home/me" },
      ],
    };
  }
  return {
    path: root,
    parent: "/",
    entries: [
      { name: "src", path: child, kind: "dir", git: true },
      { name: "README.md", path: "/repo/README.md", kind: "file", git: false },
      ...(showHidden ? [{ name: ".env", path: "/repo/.env", kind: "file", git: false }] : []),
    ],
    truncated: false,
    places: [
      { label: "Home", path: "/home/me" },
      { label: "Root", path: "/" },
      { label: "Current", path: root },
    ],
  };
}

function renderPanel(overrides: Record<string, unknown> = {}) {
  const rpc = vi.fn(async (method: string, params: Record<string, unknown>) => {
    if (method === "fs.browse") return browseResult((params.path as string) ?? root, Boolean(params.show_hidden));
    return {};
  });
  const createSession = vi.fn(
    async () => ({ id: "s9", name: "fresh", cwd: root, status: "idle" }) as never,
  );
  const closePanel = vi.fn();
  const toast = vi.fn();
  const runtime = makeRuntime({
    state: { ...initialAppState(), activeCwd: root },
    rpc: rpc as never,
    createSession,
    closePanel,
    toast,
    ...overrides,
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      jsonResponse({
        version: "0.9",
        layouts: { enabled: ["grid"], default: "grid" },
        images: { max_prompt_images: 4, max_image_bytes: 1000 },
        features: {},
      }),
    ),
  );
  render(
    <RuntimeTestProvider runtime={runtime}>
      <BrowsePanel context={{ purpose: "new" }} />
    </RuntimeTestProvider>,
  );
  return { rpc, createSession, closePanel, toast };
}

describe("New thread browse dialog", () => {
  it("renders header, breadcrumbs, shortcuts, selected folder and list rows", async () => {
    renderPanel();
    const dialog = screen.getByRole("dialog", { name: "New thread" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(screen.getByText("Choose the folder this thread starts in")).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByRole("option").length).toBeGreaterThan(0));
    expect(screen.getByRole("navigation", { name: "Current location" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Home" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Root" })).toBeInTheDocument();
    // The server's Current place duplicates the browsed directory; it is hidden
    // while the breadcrumb and Selected folder panel already name that path.
    expect(screen.queryByRole("button", { name: "Current folder" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Workspace" })).toBeNull();
    expect(screen.getByRole("button", { name: "Up" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Go" })).toBeInTheDocument();
    const selectedFolder = screen.getByLabelText("Selected folder");
    expect(selectedFolder).toHaveTextContent("Selected folder");
    expect(selectedFolder).toHaveTextContent("/repo");
    const dirRow = screen.getByRole("option", { name: /src/ });
    expect(dirRow).toBeEnabled();
    expect(dirRow).toHaveAttribute("aria-selected", "true");
    const file = screen.getByRole("option", { name: /README\.md/ });
    expect(file).toBeDisabled();
    expect(file).toHaveAttribute("title", "/repo/README.md (not a folder)");
    expect(screen.getByRole("button", { name: "Create thread" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Close panel" })).toBeInTheDocument();
    expect(screen.queryByText(/New thread in/)).toBeNull();
  });

  it("toggles Show hidden and refreshes the listing", async () => {
    const { rpc } = renderPanel();
    await waitFor(() => expect(screen.getByRole("option", { name: /README\.md/ })).toBeInTheDocument());
    const toggle = screen.getByRole("switch", { name: "Show hidden" });
    expect(screen.queryByRole("option", { name: /\.env/ })).toBeNull();
    fireEvent.click(toggle);
    await waitFor(() => expect(screen.getByRole("option", { name: /\.env/ })).toBeInTheDocument());
    expect(rpc).toHaveBeenCalledWith("fs.browse", expect.objectContaining({ show_hidden: true }));
  });

  it("navigates via shortcuts, Up, breadcrumbs, arrow keys and Enter", async () => {
    const { rpc } = renderPanel();
    await waitFor(() => expect(screen.getByRole("option", { name: /src/ })).toBeInTheDocument());
    // Arrow keys only move across directory rows; README.md is skipped.
    const list = screen.getByRole("listbox", { name: "Directory contents" });
    fireEvent.keyDown(list, { key: "ArrowDown" });
    expect(screen.getByRole("option", { name: /src/ })).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(list, { key: "ArrowDown" });
    expect(screen.getByRole("option", { name: /src/ })).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(list, { key: "Enter" });
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("fs.browse", expect.objectContaining({ path: child })));
    await waitFor(() =>
      expect(screen.getByLabelText("Selected folder")).toHaveTextContent(child),
    );

    fireEvent.click(screen.getByRole("button", { name: "Up" }));
    await waitFor(() =>
      expect(screen.getByLabelText("Selected folder")).toHaveTextContent("/repo"),
    );

    // Breadcrumbs navigate to an ancestor segment.
    const crumbs = screen.getByRole("navigation", { name: "Current location" });
    fireEvent.click(crumbs.querySelector("button.browse-crumb")!);
    await waitFor(() => expect(rpc).toHaveBeenLastCalledWith("fs.browse", expect.objectContaining({ path: "/" })));

    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("fs.browse", expect.objectContaining({ path: "/home/me" })));

    const workspace = screen.getByRole("button", { name: "Workspace" });
    expect(workspace).toHaveAttribute("title", root);
    fireEvent.click(workspace);
    await waitFor(() => expect(rpc).toHaveBeenLastCalledWith("fs.browse", expect.objectContaining({ path: root })));
  });

  it("submits the typed path with Go and on form Enter, and shows an invalid path error", async () => {
    const { rpc } = renderPanel();
    await waitFor(() => expect(screen.getByRole("option", { name: /src/ })).toBeInTheDocument());
    const input = screen.getByLabelText("Current path");
    fireEvent.change(input, { target: { value: child } });
    fireEvent.click(screen.getByRole("button", { name: "Go" }));
    await waitFor(() =>
      expect(screen.getByLabelText("Selected folder")).toHaveTextContent(child),
    );
    expect(rpc).toHaveBeenCalledWith("fs.browse", expect.objectContaining({ path: child }));

    fireEvent.change(input, { target: { value: "/repo/README.md" } });
    fireEvent.submit(input.closest("form")!);
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("cannot open README.md: not a directory"));
    expect(rpc).toHaveBeenCalledWith("fs.browse", expect.objectContaining({ path: "/repo/README.md" }));
    expect(screen.getByRole("button", { name: "Create thread" })).toBeDisabled();
    // The typed path stays in the field so it can be corrected.
    expect(screen.getByLabelText("Current path")).toHaveValue("/repo/README.md");
  });

  it("disables conflicting actions while the directory listing loads", async () => {
    let resolveBrowse: (value: unknown) => void = () => undefined;
    const rpc = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveBrowse = resolve;
        }),
    );
    renderPanel({ rpc });
    await waitFor(() => expect(resolveBrowse).not.toBe(undefined));
    expect(screen.getByRole("button", { name: "Create thread" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Go" })).toBeDisabled();
    expect(screen.getByRole("switch", { name: "Show hidden" })).toBeEnabled();
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    resolveBrowse(browseResult(root, false));
    await waitFor(() => expect(screen.getByRole("button", { name: "Create thread" })).toBeEnabled());
    expect(screen.getByRole("button", { name: "Go" })).toBeEnabled();
    expect(screen.getByRole("option", { name: /src/ })).toBeEnabled();
  });

  it("creates a thread with selected cwd and thread name, then closes", async () => {
    const { createSession, closePanel, toast } = renderPanel();
    await waitFor(() => expect(screen.getByRole("option", { name: /src/ })).toBeInTheDocument());
    fireEvent.change(screen.getByPlaceholderText(/Optional/), { target: { value: "  My thread  " } });
    fireEvent.click(screen.getByRole("button", { name: "Create thread" }));
    await waitFor(() =>
      expect(createSession).toHaveBeenCalledWith({ cwd: root, name: "My thread" }),
    );
    await waitFor(() => expect(closePanel).toHaveBeenCalled());
    expect(toast).toHaveBeenCalledWith("success", expect.stringContaining("fresh"));
  });

  it("submits from the thread name field on Enter and omits a blank name", async () => {
    const { createSession } = renderPanel();
    await waitFor(() => expect(screen.getByRole("option", { name: /src/ })).toBeInTheDocument());
    const nameField = screen.getByPlaceholderText(/Optional/);
    fireEvent.change(nameField, { target: { value: "   " } });
    fireEvent.keyDown(nameField, { key: "Enter" });
    await waitFor(() =>
      expect(createSession).toHaveBeenCalledWith({ cwd: root, name: undefined }),
    );
  });

  it("disables the dialog while creating and reports create errors", async () => {
    let rejectCreate: (err: Error) => void = () => undefined;
    const createSession = vi.fn(
      () =>
        new Promise((_resolve, reject) => {
          rejectCreate = reject;
        }),
    );
    const { closePanel } = renderPanel({ createSession });
    await waitFor(() => expect(screen.getByRole("option", { name: /src/ })).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Create thread" }));
    expect(await screen.findByRole("button", { name: "Working…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    rejectCreate(new Error("create failed"));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("create failed"));
    expect(closePanel).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Create thread" })).toBeEnabled();
  });

  it("closes via Escape and Cancel and restores focus to the trigger", async () => {
    const trigger = document.createElement("button");
    trigger.textContent = "Open";
    document.body.appendChild(trigger);
    trigger.focus();
    const closePanel = vi.fn();
    const rpc = vi.fn(async (method: string, params: Record<string, unknown>) => {
      if (method === "fs.browse") return browseResult((params.path as string) ?? root, Boolean(params.show_hidden));
      return {};
    });
    const runtime = makeRuntime({
      state: { ...initialAppState(), activeCwd: root },
      rpc: rpc as never,
      closePanel,
    });
    const first = render(
      <RuntimeTestProvider runtime={runtime}>
        <BrowsePanel context={{ purpose: "new" }} />
      </RuntimeTestProvider>,
    );
    await waitFor(() => expect(screen.getByRole("option", { name: /src/ })).toBeInTheDocument());
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(closePanel).toHaveBeenCalledTimes(1);
    first.unmount();
    expect(document.activeElement).toBe(trigger);

    closePanel.mockClear();
    const second = render(
      <RuntimeTestProvider runtime={runtime}>
        <BrowsePanel context={{ purpose: "new" }} />
      </RuntimeTestProvider>,
    );
    await waitFor(() => expect(screen.getByRole("option", { name: /src/ })).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(closePanel).toHaveBeenCalledTimes(1);
    second.unmount();
    trigger.remove();
  });
});
