import * as Sentry from "@sentry/nextjs";
import { flushAfterResponseIntegration } from "./flush-after-response";
import { sentryBaseOptions } from "./options";
import { scrubUrlsIntegration } from "./scrub";

export function initServerSentry() {
  Sentry.init({
    ...sentryBaseOptions,
    tracePropagationTargets: [],
    integrations: [
      Sentry.captureConsoleIntegration({ levels: ["error"] }),
      flushAfterResponseIntegration(),
      scrubUrlsIntegration(),
    ],
  });
}
