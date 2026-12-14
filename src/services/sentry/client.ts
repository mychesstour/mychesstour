import * as Sentry from "@sentry/nextjs";
import { sentryBaseOptions } from "./options";
import { scrubRecordingFrame, scrubUrlsIntegration } from "./scrub";

export function sentryClientOptions() {
  return {
    ...sentryBaseOptions,
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: 1,
    integrations: [
      scrubUrlsIntegration(),
      Sentry.replayIntegration({
        maskAllText: true,
        maskAllInputs: true,
        blockAllMedia: true,
        networkDetailAllowUrls: [],
        beforeAddRecordingEvent: scrubRecordingFrame,
      }),
    ],
  };
}
