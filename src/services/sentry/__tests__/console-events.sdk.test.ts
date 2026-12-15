import { afterAll, describe, expect, it, vi } from "vitest";
import * as Sentry from "@sentry/nextjs";
import type { ErrorEvent } from "@sentry/nextjs";
import { titleConsoleEvent } from "../console-events";

const sent: ErrorEvent[] = [];

Sentry.init({
  dsn: "https://public@o0.ingest.sentry.io/0",
  integrations: [Sentry.captureConsoleIntegration({ levels: ["error"] })],
  defaultIntegrations: false,
  transport: () => ({
    send: async () => ({}),
    flush: async () => true,
  }),
  beforeSend: (event) => {
    sent.push(titleConsoleEvent(event));
    return null;
  },
});

afterAll(() => Sentry.close());

async function captured(...args: unknown[]): Promise<ErrorEvent> {
  sent.length = 0;
  vi.spyOn(process.stderr, "write").mockReturnValue(true);
  console.error(...args);
  vi.restoreAllMocks();
  await Sentry.flush(1000);
  expect(sent).toHaveLength(1);
  return sent[0];
}

describe("titleConsoleEvent with the Sentry SDK", () => {
  it("titles a console.error message by its text", async () => {
    const event = await captured("Failed to send helper invitation email:", {
      message: "refused (HTTP 500)",
    });

    expect(event.exception?.values?.[0]).toMatchObject({
      type: "ConsoleError",
      value: "Failed to send helper invitation email: refused (HTTP 500)",
      mechanism: { type: "auto.core.capture_console" },
    });
    expect(event.fingerprint).toEqual([
      "console",
      "Failed to send helper invitation email: refused (HTTP <n>)",
    ]);
  });

  it("keeps the type of an Error passed to console.error", async () => {
    const event = await captured("Refund failed", new RangeError("boom"));

    expect(event.exception?.values?.[0]).toMatchObject({
      type: "RangeError",
      value: "boom",
    });
    expect(event.fingerprint).toBeUndefined();
  });
});
