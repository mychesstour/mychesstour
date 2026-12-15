import * as Sentry from "@sentry/nextjs";
import { titleConsoleEvent } from "./console-events";
import { flushAfterResponseIntegration } from "./flush-after-response";
import { sentryBaseOptions } from "./options";
import { scrubUrlsIntegration } from "./scrub";

export function initServerSentry() {
  Sentry.init({
    ...sentryBaseOptions,
    tracePropagationTargets: [],
    beforeSend: titleConsoleEvent,
    integrations: [
      Sentry.captureConsoleIntegration({ levels: ["error"] }),
      flushAfterResponseIntegration(),
      scrubUrlsIntegration(),
    ],
  });
}
