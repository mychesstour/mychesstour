import { describe, expect, it, vi } from "vitest";

const { init } = vi.hoisted(() => ({ init: vi.fn() }));

vi.mock("@sentry/nextjs", () => ({
  init,
  captureConsoleIntegration: () => ({ name: "CaptureConsole" }),
}));
vi.mock("../flush-after-response", () => ({
  flushAfterResponseIntegration: () => ({ name: "FlushAfterResponse" }),
}));

import { titleConsoleEvent } from "../console-events";
import { initServerSentry } from "../server";

describe("initServerSentry", () => {
  it("titles console-captured events by their message", () => {
    initServerSentry();

    expect(init).toHaveBeenCalledWith(
      expect.objectContaining({ beforeSend: titleConsoleEvent }),
    );
  });

  it("sends no trace headers to the services the Worker calls", () => {
    initServerSentry();

    expect(init).toHaveBeenCalledWith(
      expect.objectContaining({ tracePropagationTargets: [] }),
    );
  });

  it("scrubs URLs and flushes after the response", () => {
    initServerSentry();

    const names = init.mock.calls[0][0].integrations.map(
      ({ name }: { name: string }) => name,
    );
    expect(names).toEqual([
      "CaptureConsole",
      "FlushAfterResponse",
      "ScrubUrls",
    ]);
  });
});
