import { describe, expect, it } from "vitest";
import { sentryBaseOptions } from "../options";

describe("sentryBaseOptions", () => {
  it("collects no user info, cookies, bodies, query strings or database data", () => {
    expect(sentryBaseOptions.dataCollection).toEqual({
      userInfo: false,
      cookies: false,
      httpHeaders: { request: { allow: ["user-agent"] }, response: false },
      httpBodies: [],
      urlQueryParams: false,
      databaseQueryData: false,
    });
  });
});
