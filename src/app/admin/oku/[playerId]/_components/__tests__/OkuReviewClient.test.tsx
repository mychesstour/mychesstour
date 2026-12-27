// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import OkuReviewClient from "../OkuReviewClient";
import type { OkuReview } from "../../page";

const { push, refresh, fetchMock } = vi.hoisted(() => ({
  push: vi.fn(),
  refresh: vi.fn(),
  fetchMock: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh }) }));

const review: OkuReview = {
  player_id: "p1",
  name: "Aina Rahman",
  email: "aina@example.com",
  oku_status: "pending",
  oku_review_note: null,
  submitted_at: "2026-12-20T02:00:00Z",
  reviewed_at: null,
  document_path: "players/p1/oku/1.png",
  document_url: null,
};

function answer(status: number, body: object) {
  fetchMock.mockResolvedValue({
    ok: status < 400,
    status,
    json: async () => body,
  });
}

const sent = () => JSON.parse(fetchMock.mock.calls[0][1].body);

function reject(reason: string) {
  fireEvent.click(screen.getByRole("button", { name: "Reject" }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: reason } });
  fireEvent.click(screen.getByRole("button", { name: "Confirm Rejection" }));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("OkuReviewClient", () => {
  it("sends the card on the page with an approval", async () => {
    answer(200, { data: {} });
    render(<OkuReviewClient review={review} />);
    fireEvent.click(screen.getByRole("button", { name: /Approve/ }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/admin/oku"));
    expect(sent()).toEqual({
      action: "approve",
      document_path: "players/p1/oku/1.png",
    });
  });

  it("sends the card on the page with a rejection", async () => {
    answer(200, { data: {} });
    render(<OkuReviewClient review={review} />);
    reject("Blurry scan");
    await waitFor(() => expect(push).toHaveBeenCalledWith("/admin/oku"));
    expect(sent()).toEqual({
      action: "reject",
      review_note: "Blurry scan",
      document_path: "players/p1/oku/1.png",
    });
  });

  it("loads the new card and drops the reason when the card has changed", async () => {
    answer(409, {
      error: { code: "OKU_DOCUMENT_CHANGED", message: "A new card" },
    });
    render(<OkuReviewClient review={review} />);
    reject("Blurry scan");
    expect(await screen.findByText("A new card")).toBeTruthy();
    expect(refresh).toHaveBeenCalledOnce();
    expect(push).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});
