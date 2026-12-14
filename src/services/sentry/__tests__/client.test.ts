import { describe, expect, it, vi } from "vitest";

const { replayIntegration } = vi.hoisted(() => ({
  replayIntegration: vi.fn((options: unknown) => ({ name: "Replay", options })),
}));

vi.mock("@sentry/nextjs", () => ({ replayIntegration }));

import { sentryClientOptions } from "../client";
import { scrubRecordingFrame } from "../scrub";

describe("sentryClientOptions", () => {
  it("records a replay only for sessions that hit an error", () => {
    const options = sentryClientOptions();

    expect(options.replaysSessionSampleRate).toBe(0);
    expect(options.replaysOnErrorSampleRate).toBe(1);
    expect(options.dataCollection.userInfo).toBe(false);
  });

  it("masks all text and inputs, blocks media and captures no request details", () => {
    sentryClientOptions();

    expect(replayIntegration).toHaveBeenCalledWith({
      maskAllText: true,
      maskAllInputs: true,
      blockAllMedia: true,
      networkDetailAllowUrls: [],
      beforeAddRecordingEvent: scrubRecordingFrame,
    });
  });

  it("scrubs URLs on every event it sends", () => {
    const names = sentryClientOptions().integrations.map(({ name }) => name);

    expect(names).toEqual(["ScrubUrls", "Replay"]);
  });
});
