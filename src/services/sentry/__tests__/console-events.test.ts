import { describe, expect, it } from "vitest";
import type { Event } from "@sentry/nextjs";
import {
  CONSOLE_ERROR_TYPE,
  consoleMessage,
  messageFingerprint,
  titleConsoleEvent,
} from "../console-events";

function consoleEvent(args: unknown[], value: string): Event {
  return {
    message: value,
    logger: "console",
    extra: { arguments: args },
    exception: {
      values: [
        {
          value,
          stacktrace: { frames: [{ function: "h", in_app: true }] },
          mechanism: {
            type: "auto.core.capture_console",
            handled: true,
            synthetic: true,
          },
        },
      ],
    },
  };
}

describe("titleConsoleEvent", () => {
  it("titles a console.error event by its message", () => {
    const text =
      "Rate limit: no x-nf-client-connection-ip header on a request; per-IP limits are skipped";

    const event = titleConsoleEvent(consoleEvent([text], text));

    expect(event.exception?.values?.[0]).toMatchObject({
      type: CONSOLE_ERROR_TYPE,
      value: text,
      stacktrace: { frames: [{ function: "h" }] },
    });
    expect(event.message).toBe(text);
  });

  it("shows an error object's message instead of [object Object]", () => {
    const event = titleConsoleEvent(
      consoleEvent(
        [
          "Failed to send helper invitation email:",
          { message: "Cloudflare Email Service refused the email (HTTP 500)" },
        ],
        "Failed to send helper invitation email: [object Object]",
      ),
    );

    expect(event.exception?.values?.[0].value).toBe(
      "Failed to send helper invitation email: Cloudflare Email Service refused the email (HTTP 500)",
    );
  });

  it("groups by the message with ids and numbers taken out", () => {
    const first = titleConsoleEvent(
      consoleEvent(
        ["Payout 3f2b1c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d: failed to load"],
        "",
      ),
    );
    const second = titleConsoleEvent(
      consoleEvent(
        ["Payout 9a8b7c6d-5e4f-4a3b-2c1d-0e9f8a7b6c5d: failed to load"],
        "",
      ),
    );

    expect(first.fingerprint).toEqual([
      "console",
      "Payout <id>: failed to load",
    ]);
    expect(second.fingerprint).toEqual(first.fingerprint);
  });

  it("falls back to the captured text when the arguments are missing", () => {
    const event = consoleEvent([], "GET /api/v1/tournaments: error code: 1016");
    delete event.extra;

    expect(titleConsoleEvent(event).exception?.values?.[0]).toMatchObject({
      type: CONSOLE_ERROR_TYPE,
      value: "GET /api/v1/tournaments: error code: 1016",
    });
  });

  it("leaves a real exception's type and title alone", () => {
    const event: Event = {
      extra: { arguments: ["Refund failed", new Error("boom")] },
      exception: {
        values: [
          {
            type: "PostgrestError",
            value: "permission denied",
            mechanism: { type: "auto.core.capture_console", handled: true },
          },
        ],
      },
    };

    const result = titleConsoleEvent(structuredClone(event));

    expect(result).toEqual(event);
  });

  it("leaves other untyped events alone", () => {
    const event: Event = {
      message: "manual",
      exception: {
        values: [{ value: "manual", mechanism: { type: "generic" } }],
      },
    };

    expect(titleConsoleEvent(structuredClone(event))).toEqual(event);
  });

  it("leaves events without an exception alone", () => {
    const event: Event = { message: "hello" };

    expect(titleConsoleEvent(structuredClone(event))).toEqual(event);
  });
});

describe("consoleMessage", () => {
  it("joins strings, numbers and booleans with spaces", () => {
    expect(consoleMessage(["Failed", 2, "of", 3, true])).toBe(
      "Failed 2 of 3 true",
    );
  });

  it("fills printf placeholders as the console does", () => {
    expect(
      consoleMessage([
        "FIDE lookup unavailable for user %s (fide_id %d):",
        "abc",
        1503014,
        "timeout",
      ]),
    ).toBe("FIDE lookup unavailable for user abc (fide_id 1503014): timeout");
  });

  it("unescapes %% only when there are more arguments", () => {
    expect(consoleMessage(["100%% done", { message: "detail" }])).toBe(
      "100% done detail",
    );
    expect(consoleMessage(["100%% done"])).toBe("100%% done");
  });

  it("keeps placeholders that have no argument left", () => {
    expect(consoleMessage(["%s and %s", "one"])).toBe("one and %s");
  });

  it("drops %c styles and objects without a message", () => {
    expect(
      consoleMessage(["%cwarning", "color: red", { code: "23505" }, null]),
    ).toBe("warning null");
  });

  it("returns an empty string for no arguments", () => {
    expect(consoleMessage([])).toBe("");
  });
});

describe("messageFingerprint", () => {
  it("replaces emails, uuids and numbers", () => {
    expect(
      messageFingerprint(
        "Failed to send 2/5 emails to a.b+c@example.com.my for 3F2B1C4D-5E6F-4A7B-8C9D-0E1F2A3B4C5D",
      ),
    ).toBe("Failed to send <n>/<n> emails to <email> for <id>");
  });
});
