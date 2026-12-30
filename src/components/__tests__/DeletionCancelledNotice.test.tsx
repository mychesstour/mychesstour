// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { DeletionCancelledNotice } from "../DeletionCancelledNotice";

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

afterEach(cleanup);

describe("DeletionCancelledNotice", () => {
  it("says that the deletion was cancelled, and helpers have to be invited again", () => {
    render(<DeletionCancelledNotice />);
    expect(screen.getByRole("status").textContent).toMatch(
      /Your account deletion request has been cancelled\..*invite them again/,
    );
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it.each([
    ["the server is told", () => Promise.resolve({ ok: true })],
    ["the network is down", () => Promise.reject(new Error("offline"))],
  ])("goes away once closed, when %s", (_when, answer) => {
    mockFetch.mockImplementationOnce(answer);
    render(<DeletionCancelledNotice />);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("status")).toBeNull();
    expect(mockFetch).toHaveBeenCalledWith("/api/v1/me/deletion-notice", {
      method: "DELETE",
      keepalive: true,
    });
  });
});
