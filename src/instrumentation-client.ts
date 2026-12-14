import * as Sentry from "@sentry/nextjs";
import posthog from "posthog-js";
import { sentryClientOptions } from "@/services/sentry/client";
import { posthogKey, posthogOptions } from "@/services/posthog/options";

Sentry.init(sentryClientOptions());

if (posthogKey) {
  posthog.init(posthogKey, posthogOptions(window.location.origin));
}

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
