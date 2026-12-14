import type { Breadcrumb, Event, replayIntegration } from "@sentry/nextjs";
import { scrubUrl } from "@/lib/http/scrub-url";

type ReplayOptions = NonNullable<Parameters<typeof replayIntegration>[0]>;
type RecordingFrame = Parameters<
  NonNullable<ReplayOptions["beforeAddRecordingEvent"]>
>[0];

const URL_DATA_KEYS = ["url", "from", "to", "previous"];

const URL_SPAN_OPS = /^(resource|navigation)\./;

const URL_ATTRIBUTES = [
  "url",
  "http.url",
  "url.full",
  "url.path",
  "http.target",
  "http.request.header.referer",
];

const DROPPED_ATTRIBUTES = [
  "http.query",
  "url.query",
  "http.fragment",
  "url.fragment",
];

const URL_IN_TEXT = /^(\/|https?:\/\/)/;

function scrubUrlData(data: object | undefined) {
  if (!data) return;
  const fields = data as Record<string, unknown>;
  for (const key of URL_DATA_KEYS) {
    const value = fields[key];
    if (typeof value === "string") fields[key] = scrubUrl(value);
  }
}

export function scrubText(text: string): string {
  return text
    .split(" ")
    .map((part) => (URL_IN_TEXT.test(part) ? scrubUrl(part) : part))
    .join(" ");
}

function scrubSpanAttributes(attributes: object | undefined) {
  if (!attributes) return;
  const fields = attributes as Record<string, unknown>;
  for (const key of URL_ATTRIBUTES) {
    const value = fields[key];
    if (typeof value === "string") fields[key] = scrubUrl(value);
  }
  for (const key of DROPPED_ATTRIBUTES) delete fields[key];
}

function scrubSpan(span: { description?: string; data?: object }) {
  if (span.description) span.description = scrubText(span.description);
  scrubSpanAttributes(span.data);
}

function scrubBreadcrumb(breadcrumb: Breadcrumb) {
  scrubUrlData(breadcrumb.data);
}

function scrubRequest(request: NonNullable<Event["request"]>) {
  if (request.url) request.url = scrubUrl(request.url);
  delete request.query_string;
  delete request.cookies;
  delete request.data;
  const headers = request.headers;
  if (!headers) return;
  for (const name of Object.keys(headers)) {
    if (name.toLowerCase() === "referer") {
      headers[name] = scrubUrl(headers[name]);
    }
  }
}

export function scrubEvent<T extends Event>(event: T): T {
  if (event.request) scrubRequest(event.request);
  event.breadcrumbs?.forEach(scrubBreadcrumb);
  if (event.transaction) event.transaction = scrubText(event.transaction);
  event.spans?.forEach(scrubSpan);
  scrubSpanAttributes(event.contexts?.trace?.data);
  const replay: Event & { urls?: unknown } = event;
  if (Array.isArray(replay.urls)) {
    replay.urls = replay.urls.map((url: unknown) =>
      typeof url === "string" ? scrubUrl(url) : url,
    );
  }
  return event;
}

export function scrubUrlsIntegration() {
  return {
    name: "ScrubUrls",
    processEvent: scrubEvent,
  };
}

export function scrubRecordingFrame(frame: RecordingFrame): RecordingFrame {
  if (frame.data.tag === "breadcrumb") {
    scrubUrlData(frame.data.payload.data);
  } else if (frame.data.tag === "performanceSpan") {
    const span = frame.data.payload;
    if (URL_SPAN_OPS.test(span.op))
      span.description = scrubUrl(span.description);
    scrubUrlData(span.data);
  }
  return frame;
}
