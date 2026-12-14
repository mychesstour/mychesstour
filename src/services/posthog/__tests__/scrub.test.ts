import { describe, expect, it } from "vitest";
import type { CaptureResult } from "posthog-js";
import { createBeforeSend } from "../scrub";

const SITE = "https://www.mychesstour.com";

describe("createBeforeSend", () => {
  const beforeSend = createBeforeSend("staging", SITE);

  function event(overrides: Partial<CaptureResult> = {}): CaptureResult {
    return {
      uuid: "u",
      event: "$pageview",
      properties: {},
      ...overrides,
    };
  }

  it("scrubs URL and referrer properties and tags the environment", () => {
    const result = beforeSend(
      event({
        properties: {
          $current_url: `${SITE}/invitations/abc`,
          $pathname: "/invitations/abc",
          $referrer: "https://mail.google.com/mail/u/0/#inbox/xyz",
          $prev_pageview_pathname: "/auth/login",
          $browser: "Chrome",
        },
      }),
    );

    expect(result?.properties).toEqual({
      $current_url: `${SITE}/invitations/:token`,
      $pathname: "/invitations/:token",
      $referrer: "https://mail.google.com/",
      $prev_pageview_pathname: "/auth/login",
      $browser: "Chrome",
      environment: "staging",
    });
  });

  it("scrubs the person-property copies as well", () => {
    const result = beforeSend(
      event({
        $set_once: {
          $initial_current_url: `${SITE}/auth/update-password#access_token=x`,
          $initial_referrer: "https://gate.chip-in.asia/p/123/",
        },
        $set: { $current_url: `${SITE}/?code=abc` },
      }),
    );

    expect(result?.$set_once).toEqual({
      $initial_current_url: `${SITE}/auth/update-password`,
      $initial_referrer: "https://gate.chip-in.asia/",
    });
    expect(result?.$set).toEqual({ $current_url: `${SITE}/` });
  });

  it("passes a dropped event through", () => {
    expect(beforeSend(null)).toBeNull();
  });
});
