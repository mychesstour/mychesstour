import { describe, expect, it } from "vitest";
import type { Event } from "@sentry/nextjs";
import {
  scrubEvent,
  scrubRecordingFrame,
  scrubUrlsIntegration,
} from "../scrub";

const SITE = "https://staging.mychesstour.com";

type Frame = Parameters<typeof scrubRecordingFrame>[0];

describe("scrubEvent", () => {
  it("scrubs the request URL and drops the query string, cookies and body", () => {
    const event: Event = {
      request: {
        url: `${SITE}/en/invitations/9f8e7d6c5b4a?next=%2Fmy`,
        query_string: "next=%2Fmy",
        cookies: { "sb-access-token": "eyJ" },
        data: { email: "a@b.my" },
        headers: {
          Referer: `${SITE}/auth/update-password?code=abc`,
          "User-Agent": "Chrome",
        },
      },
    };

    expect(scrubEvent(event).request).toEqual({
      url: `${SITE}/en/invitations/:token`,
      headers: {
        Referer: `${SITE}/auth/update-password`,
        "User-Agent": "Chrome",
      },
    });
  });

  it("scrubs navigation and fetch breadcrumbs", () => {
    const event: Event = {
      breadcrumbs: [
        {
          category: "navigation",
          data: { from: "/en/claim/abc", to: "/en/my?tab=entries&q=ahmad" },
        },
        {
          category: "fetch",
          data: {
            url: "/api/v1/helper-invitations/abc/accept",
            status_code: 200,
          },
        },
        { category: "console", message: "kept as is" },
      ],
    };

    expect(scrubEvent(event).breadcrumbs).toEqual([
      {
        category: "navigation",
        data: { from: "/en/claim/:token", to: "/en/my?tab=entries" },
      },
      {
        category: "fetch",
        data: {
          url: "/api/v1/helper-invitations/:token/accept",
          status_code: 200,
        },
      },
      { category: "console", message: "kept as is" },
    ]);
  });

  it("scrubs the page URLs a replay event lists", () => {
    const event = {
      type: "replay_event",
      urls: [`${SITE}/en/invitations/abc`, `${SITE}/en?status=open&q=x`],
    } as Event;

    expect((scrubEvent(event) as { urls: string[] }).urls).toEqual([
      `${SITE}/en/invitations/:token`,
      `${SITE}/en?status=open`,
    ]);
  });

  it("leaves an event without URLs alone", () => {
    const event: Event = { message: "Refund settle failed" };
    expect(scrubEvent(event)).toEqual({ message: "Refund settle failed" });
  });

  it("is what the integration runs on every event", () => {
    expect(scrubUrlsIntegration().processEvent).toBe(scrubEvent);
  });
});

describe("scrubRecordingFrame", () => {
  it("scrubs a recorded navigation breadcrumb", () => {
    const frame = {
      type: 5,
      timestamp: 1,
      data: {
        tag: "breadcrumb",
        payload: {
          type: "default",
          category: "navigation",
          timestamp: 1,
          data: { from: "/en/claim/abc", to: "/en/my" },
        },
      },
    } as Frame;

    expect(scrubRecordingFrame(frame)).toMatchObject({
      data: { payload: { data: { from: "/en/claim/:token", to: "/en/my" } } },
    });
  });

  it("scrubs the URL a recorded request or page load is named after", () => {
    const frame = {
      type: 5,
      timestamp: 1,
      data: {
        tag: "performanceSpan",
        payload: {
          op: "resource.fetch",
          description: `${SITE}/api/v1/invitations/abc?x=1`,
          startTimestamp: 1,
          endTimestamp: 2,
          data: { statusCode: 200 },
        },
      },
    } as Frame;

    expect(scrubRecordingFrame(frame)).toMatchObject({
      data: {
        payload: { description: `${SITE}/api/v1/invitations/:token` },
      },
    });
  });

  it("scrubs the previous page of a recorded history change", () => {
    const frame = {
      type: 5,
      timestamp: 1,
      data: {
        tag: "performanceSpan",
        payload: {
          op: "navigation.push",
          description: "/en/my",
          startTimestamp: 1,
          endTimestamp: 1,
          data: { previous: "/en/helper-invitations/abc" },
        },
      },
    } as Frame;

    expect(scrubRecordingFrame(frame)).toMatchObject({
      data: {
        payload: {
          description: "/en/my",
          data: { previous: "/en/helper-invitations/:token" },
        },
      },
    });
  });

  it("leaves a span that is not named after a URL alone", () => {
    const frame = {
      type: 5,
      timestamp: 1,
      data: {
        tag: "performanceSpan",
        payload: {
          op: "largest-contentful-paint",
          description: "largest-contentful-paint",
          startTimestamp: 1,
          endTimestamp: 1,
          data: { value: 1200, size: 10, rating: "good" },
        },
      },
    } as Frame;

    expect(scrubRecordingFrame(frame)).toBe(frame);
    expect(frame.data.payload).toMatchObject({
      description: "largest-contentful-paint",
    });
  });
});
