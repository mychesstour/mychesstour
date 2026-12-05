import { afterEach, describe, expect, it, vi } from "vitest";
import { isIndexableDeploy } from "../indexing";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("isIndexableDeploy", () => {
  it.each(["www.mychesstour.com", "mychesstour.com", ""])(
    "indexes production on %j",
    (host) => {
      expect(isIndexableDeploy(host, "production")).toBe(true);
    },
  );

  it.each(["admin.mychesstour.com", "staging.mychesstour.com"])(
    "keeps %s out even on a production build",
    (host) => {
      expect(isIndexableDeploy(host, "production")).toBe(false);
    },
  );

  it.each([
    ["staging", "staging.mychesstour.com"],
    ["staging", "deploy-preview-12--staging-mychesstour.netlify.app"],
    ["staging", "abc123-staging.mychesstour.workers.dev"],
    ["development", "localhost:3000"],
    [undefined, "www.mychesstour.com"],
  ])("keeps a %s deploy on %s out", (environment, host) => {
    expect(isIndexableDeploy(host, environment)).toBe(false);
  });

  it("reads NEXT_PUBLIC_ENVIRONMENT by default", () => {
    vi.stubEnv("NEXT_PUBLIC_ENVIRONMENT", "production");
    expect(isIndexableDeploy("www.mychesstour.com")).toBe(true);
    vi.stubEnv("NEXT_PUBLIC_ENVIRONMENT", "staging");
    expect(isIndexableDeploy("www.mychesstour.com")).toBe(false);
  });
});
