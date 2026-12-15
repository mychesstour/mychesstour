import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { relayTarget, relayToPostHog } from "../relay";

const SITE = "https://www.mychesstour.com";

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function upstreamCall(): { url: URL; init: RequestInit } {
  const [url, init] = fetchMock.mock.calls[0];
  return { url, init };
}

describe("relayTarget", () => {
  it("sends events and flags to the ingestion host, keeping the query", () => {
    expect(
      relayTarget(new URL(`${SITE}/relay/i/v0/e/?compression=gzip-js&ver=1`))
        ?.href,
    ).toBe("https://us.i.posthog.com/i/v0/e/?compression=gzip-js&ver=1");
    expect(relayTarget(new URL(`${SITE}/relay/flags/?v=2`))?.href).toBe(
      "https://us.i.posthog.com/flags/?v=2",
    );
  });

  it("sends static files and remote config to the asset host", () => {
    expect(
      relayTarget(new URL(`${SITE}/relay/static/web-vitals.js?v=1.445.6`))
        ?.href,
    ).toBe("https://us-assets.i.posthog.com/static/web-vitals.js?v=1.445.6");
    expect(
      relayTarget(new URL(`${SITE}/relay/array/phc_key/config.js`))?.href,
    ).toBe("https://us-assets.i.posthog.com/array/phc_key/config.js");
  });

  it("refuses paths outside the relay", () => {
    expect(relayTarget(new URL(`${SITE}/relay`))).toBeNull();
    expect(relayTarget(new URL(`${SITE}/relayed/e/`))).toBeNull();
  });
});

describe("relayToPostHog", () => {
  it("forwards the body, the client IP and only the headers PostHog needs", async () => {
    const request = new Request(`${SITE}/relay/i/v0/e/?compression=gzip-js`, {
      method: "POST",
      body: "payload",
      headers: {
        "content-type": "text/plain",
        "user-agent": "Chrome",
        "posthog-sdk-info": "web/1.445.6",
        "cf-connecting-ip": " 203.0.113.7 ",
        "x-forwarded-for": "10.0.0.1",
        cookie: "sb-access-token=eyJ",
        referer: `${SITE}/en/invitations/secret-token`,
        authorization: "Bearer eyJ",
      },
    });

    const response = await relayToPostHog(request);

    expect(response.status).toBe(200);
    const { url, init } = upstreamCall();
    expect(url.href).toBe(
      "https://us.i.posthog.com/i/v0/e/?compression=gzip-js",
    );
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("manual");
    expect(new TextDecoder().decode(init.body as ArrayBuffer)).toBe("payload");
    expect(Object.fromEntries(new Headers(init.headers))).toEqual({
      "content-type": "text/plain",
      "user-agent": "Chrome",
      "posthog-sdk-info": "web/1.445.6",
      "x-forwarded-for": "203.0.113.7",
    });
  });

  it("sends no body and no forwarded IP when there is none", async () => {
    await relayToPostHog(new Request(`${SITE}/relay/flags/?v=2`));

    const { init } = upstreamCall();
    expect(init.method).toBe("GET");
    expect(init.body).toBeUndefined();
    expect(new Headers(init.headers).has("x-forwarded-for")).toBe(false);
  });

  it("returns PostHog's status and body without its cookies or encoding", async () => {
    fetchMock.mockResolvedValue(
      new Response('{"status":1}', {
        status: 429,
        headers: {
          "content-type": "application/json",
          "content-encoding": "gzip",
          "content-length": "12",
          "retry-after": "30",
          "set-cookie": "ph=1",
        },
      }),
    );

    const response = await relayToPostHog(
      new Request(`${SITE}/relay/e/`, { method: "POST", body: "x" }),
    );

    expect(response.status).toBe(429);
    expect(await response.text()).toBe('{"status":1}');
    expect(Object.fromEntries(response.headers)).toEqual({
      "content-type": "application/json",
      "retry-after": "30",
    });
  });

  it("answers 502 when PostHog can't be reached", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));

    const response = await relayToPostHog(new Request(`${SITE}/relay/e/`));

    expect(response.status).toBe(502);
  });

  it("answers 404 outside the relay path", async () => {
    const response = await relayToPostHog(new Request(`${SITE}/relay`));

    expect(response.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
