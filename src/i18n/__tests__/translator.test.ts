import { describe, expect, it } from "vitest";
import { translatorFor } from "../translator";

describe("translatorFor", () => {
  it("translates with the given language's messages", () => {
    expect(translatorFor("en")("NotFound.title")).toBe("Page Not Found");
    expect(translatorFor("ms")("NotFound.title")).toBe("Halaman Tidak Ditemui");
  });
});
