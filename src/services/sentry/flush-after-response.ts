import { after } from "next/server";
import { flush, type Event, type getClient } from "@sentry/nextjs";

type Client = NonNullable<ReturnType<typeof getClient>>;

const FLUSH_TIMEOUT_MS = 2000;

function scheduleFlush() {
  try {
    after(() => flush(FLUSH_TIMEOUT_MS));
  } catch {}
}

export function flushAfterResponseIntegration() {
  return {
    name: "FlushAfterResponse",
    setup(client: Client) {
      client.on("afterCaptureMetric", scheduleFlush);
    },
    processEvent(event: Event): Event {
      scheduleFlush();
      return event;
    },
  };
}
