import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { EikasiaError } from "../../../clients/ts/src/index.ts";
import { WebLoginError } from "../api/web";
import { LoginPage } from "../auth/LoginPage";
import { RuntimeTestProvider, makeRuntime } from "./helpers";

describe("LoginPage", () => {
  it("shows the friendly incorrect-password error for invalid_credentials", async () => {
    const login = vi.fn(async () => {
      throw new EikasiaError("invalid web password", 401, "invalid_credentials");
    });
    render(
      <RuntimeTestProvider runtime={makeRuntime({ login })}>
        <LoginPage />
      </RuntimeTestProvider>,
    );
    fireEvent.change(screen.getByLabelText("Web password"), { target: { value: "wrong" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Incorrect password.");
    expect(login).toHaveBeenCalledWith("wrong");
  });

  it("disables sign-in while rate-limited and counts down", async () => {
    const login = vi.fn(async () => {
      throw new WebLoginError("too many", 429, "rate_limited", 3);
    });
    render(
      <RuntimeTestProvider runtime={makeRuntime({ login })}>
        <LoginPage />
      </RuntimeTestProvider>,
    );
    fireEvent.change(screen.getByLabelText("Web password"), { target: { value: "secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Too many attempts"));
    expect(screen.getByRole("button", { name: /Wait \d+s/ })).toBeDisabled();
  });
});
