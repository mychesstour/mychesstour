import { afterEach, describe, expect, it, vi } from "vitest";

async function loadOptions(environment: string) {
  vi.stubEnv("NEXT_PUBLIC_SENTRY_ENVIRONMENT", environment);
  vi.resetModules();
  const { sentryBaseOptions } = await import("../options");
  return sentryBaseOptions;
}

describe("sentryBaseOptions", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("collects no user info, cookies, bodies, query strings or database data", async () => {
    const options = await loadOptions("staging");

    expect(options.dataCollection).toEqual({
      userInfo: false,
      cookies: false,
      httpHeaders: { request: { allow: ["user-agent"] }, response: false },
      httpBodies: [],
      urlQueryParams: false,
      databaseQueryData: false,
    });
  });

  it("traces a fifth of production page loads and requests", async () => {
    const options = await loadOptions("production");

    expect(options.environment).toBe("production");
    expect(options.tracesSampleRate).toBe(0.2);
  });

  it.each(["staging", "preview", "development"])(
    "traces everything on %s",
    async (environment) => {
      expect((await loadOptions(environment)).tracesSampleRate).toBe(1);
    },
  );
});
