import { describe, expect, it } from "vitest";
import type { Event } from "@sentry/nextjs";
import {
  scrubEvent,
  scrubRecordingFrame,
  scrubText,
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

  it("scrubs a transaction's name, spans and trace data", () => {
    const event: Event = {
      type: "transaction",
      transaction: "GET /api/v1/invitations/9f8e7d6c5b4a",
      contexts: {
        trace: {
          trace_id: "t",
          span_id: "s",
          data: {
            "http.target": "/api/v1/invitations/9f8e7d6c5b4a?x=1",
            "http.query": "x=1",
            "http.method": "GET",
          },
        },
      },
      spans: [
        {
          span_id: "a",
          trace_id: "t",
          start_timestamp: 1,
          status: "ok",
          description:
            "GET https://abc.supabase.co/rest/v1/users?select=id&email=eq.a%40b.my",
          data: {
            "url.full":
              "https://abc.supabase.co/rest/v1/users?select=id&email=eq.a%40b.my",
            "url.query": "select=id&email=eq.a%40b.my",
            "http.response.status_code": 200,
          },
        },
        {
          span_id: "b",
          trace_id: "t",
          start_timestamp: 1,
          status: "ok",
          description: "select_registrations",
          data: {},
        },
      ],
    };

    const scrubbed = scrubEvent(event);

    expect(scrubbed.transaction).toBe("GET /api/v1/invitations/:token");
    expect(scrubbed.contexts?.trace?.data).toEqual({
      "http.target": "/api/v1/invitations/:token",
      "http.method": "GET",
    });
    expect(scrubbed.spans?.[0]).toMatchObject({
      description: "GET https://abc.supabase.co/rest/v1/users",
      data: {
        "url.full": "https://abc.supabase.co/rest/v1/users",
        "http.response.status_code": 200,
      },
    });
    expect(scrubbed.spans?.[0].data).not.toHaveProperty("url.query");
    expect(scrubbed.spans?.[1].description).toBe("select_registrations");
  });

  it("leaves a parameterized route name alone", () => {
    const event: Event = { transaction: "/:locale/tournaments/:slug" };
    expect(scrubEvent(event).transaction).toBe("/:locale/tournaments/:slug");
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

describe("scrubText", () => {
  it("scrubs each URL in a span name and leaves the rest", () => {
    expect(scrubText("POST /en/claim/abc?next=%2Fmy")).toBe(
      "POST /en/claim/:token",
    );
    expect(scrubText("middleware GET")).toBe("middleware GET");
  });
});
