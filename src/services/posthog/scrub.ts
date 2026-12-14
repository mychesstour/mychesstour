import type { CaptureResult } from "posthog-js";
import { scrubReferrer, scrubUrl } from "@/lib/http/scrub-url";

const URL_PROPERTIES = [
  "$current_url",
  "$initial_current_url",
  "$pathname",
  "$initial_pathname",
  "$prev_pageview_pathname",
  "$prev_pageview_url",
];

const REFERRER_PROPERTIES = ["$referrer", "$initial_referrer"];

function scrubProperties(
  properties: Record<string, unknown> | undefined,
  siteOrigin: string,
) {
  if (!properties) return;
  for (const key of URL_PROPERTIES) {
    const value = properties[key];
    if (typeof value === "string") properties[key] = scrubUrl(value);
  }
  for (const key of REFERRER_PROPERTIES) {
    const value = properties[key];
    if (typeof value === "string") {
      properties[key] = scrubReferrer(value, siteOrigin);
    }
  }
}

export function createBeforeSend(
  environment: string,
  siteOrigin: string,
): (event: CaptureResult | null) => CaptureResult | null {
  return (event) => {
    if (!event) return event;
    scrubProperties(event.properties, siteOrigin);
    scrubProperties(event.$set, siteOrigin);
    scrubProperties(event.$set_once, siteOrigin);
    event.properties.environment = environment;
    return event;
  };
}
