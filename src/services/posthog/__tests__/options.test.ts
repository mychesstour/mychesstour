import { afterEach, describe, expect, it, vi } from "vitest";
import type { CaptureResult } from "posthog-js";
import { posthogOptions } from "../options";

const SITE = "https://www.mychesstour.com";

describe("posthogOptions", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("runs without cookies or browser storage", () => {
    expect(posthogOptions(SITE).cookieless_mode).toBe("always");
  });

  it("keeps session replay and exception capture off", () => {
    const options = posthogOptions(SITE);
    expect(options.disable_session_recording).toBe(true);
    expect(options.capture_exceptions).toBe(false);
    expect(options.mask_all_text).toBe(true);
  });

  it("sends events through the site's own relay", () => {
    const options = posthogOptions(SITE);
    expect(options.api_host).toBe(`${SITE}/relay`);
    expect(options.ui_host).toBe("https://us.posthog.com");
  });

  it("tags events with the deploy environment", () => {
    vi.stubEnv("NEXT_PUBLIC_ENVIRONMENT", "staging");
    const beforeSend = posthogOptions(SITE).before_send as (
      event: CaptureResult,
    ) => CaptureResult;

    const result = beforeSend({
      uuid: "u",
      event: "$pageview",
      properties: { $current_url: `${SITE}/invitations/abc` },
    });

    expect(result.properties).toEqual({
      $current_url: `${SITE}/invitations/:token`,
      environment: "staging",
    });
  });
});
