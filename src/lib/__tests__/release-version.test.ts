import { describe, it, expect, vi, afterEach } from "vitest";
import {
  resolveReleaseCommit,
  resolveReleaseVersion,
} from "../release-version";

type Responses = Record<string, string | Error>;

function fakeGit(responses: Responses) {
  return vi.fn((args: string[]) => {
    const key = args[0] === "fetch" ? `fetch ${args.at(-1)}` : args[0];
    const response = responses[key];
    if (response === undefined || response instanceof Error) {
      throw response ?? new Error(`unexpected git ${args.join(" ")}`);
    }
    return response;
  });
}

const DESCRIBE_ARGS = [
  "describe",
  "--tags",
  "--abbrev=0",
  "--match",
  "v[0-9]*",
];

describe("resolveReleaseVersion", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns the nearest release tag", () => {
    const run = fakeGit({ describe: "v0.10.0-alpha" });
    expect(resolveReleaseVersion(run, {})).toBe("v0.10.0-alpha");
    expect(run).toHaveBeenCalledWith(DESCRIBE_ARGS);
  });

  it("does not fetch outside a build host", () => {
    const run = fakeGit({ describe: "v0.10.0-alpha" });
    resolveReleaseVersion(run, {});
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("prefers an APP_VERSION override without touching git", () => {
    const run = fakeGit({});
    expect(resolveReleaseVersion(run, { APP_VERSION: "v9.9.9" })).toBe(
      "v9.9.9",
    );
    expect(run).not.toHaveBeenCalled();
  });

  it("falls back to dev locally when no tag is reachable", () => {
    const run = fakeGit({ describe: new Error("No names found") });
    expect(resolveReleaseVersion(run, {})).toBe("dev");
  });

  describe("on Workers Builds", () => {
    const env = { WORKERS_CI: "1" };

    it("unshallows and fetches tags before describing", () => {
      const run = fakeGit({
        "rev-parse": "true",
        "fetch origin": "",
        describe: "v0.12.0-alpha",
      });
      expect(resolveReleaseVersion(run, env)).toBe("v0.12.0-alpha");
      expect(run).toHaveBeenCalledWith([
        "fetch",
        "--quiet",
        "--force",
        "--tags",
        "--unshallow",
        "origin",
      ]);
      const order = run.mock.calls.map(([args]) => args[0]);
      expect(order.indexOf("fetch")).toBeLessThan(order.indexOf("describe"));
    });

    it("does not pass --unshallow to a full clone", () => {
      const run = fakeGit({
        "rev-parse": "false",
        "fetch origin": "",
        describe: "v0.12.0-alpha",
      });
      resolveReleaseVersion(run, env);
      expect(run).toHaveBeenCalledWith([
        "fetch",
        "--quiet",
        "--force",
        "--tags",
        "origin",
      ]);
    });

    it("warns but still uses a local tag when the fetch fails", () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const run = fakeGit({
        "rev-parse": "false",
        "fetch origin": new Error("offline"),
        describe: "v0.9.6-alpha",
      });
      expect(resolveReleaseVersion(run, env)).toBe("v0.9.6-alpha");
      expect(warn).toHaveBeenCalledOnce();
    });

    it("fails the build when no tag is reachable", () => {
      const run = fakeGit({
        "rev-parse": "false",
        "fetch origin": "",
        describe: new Error("No names found"),
      });
      expect(() => resolveReleaseVersion(run, env)).toThrow(/No v\* git tag/);
    });
  });
});

describe("resolveReleaseCommit", () => {
  it("shortens the COMMIT_REF the deploy workflow sets", () => {
    expect(resolveReleaseCommit({ COMMIT_REF: "328669df0123456789" })).toBe(
      "328669d",
    );
  });

  it("shortens Workers Builds' WORKERS_CI_COMMIT_SHA", () => {
    expect(
      resolveReleaseCommit({ WORKERS_CI_COMMIT_SHA: "a2dfc6130123456789" }),
    ).toBe("a2dfc61");
  });

  it("is empty when no build host sets a commit", () => {
    expect(resolveReleaseCommit({})).toBe("");
  });
});
