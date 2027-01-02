import { existsSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CountryFlag } from "../CountryFlag";

const src = (country: string) =>
  renderToStaticMarkup(<CountryFlag country={country} />).match(
    /src="([^"]*)"/,
  )?.[1];

describe("CountryFlag", () => {
  it.each(["MY", "my"])("shows our own drawing for %s", (country) => {
    expect(src(country)).toBe("/flags/my.svg");
    expect(existsSync(join(process.cwd(), "public", src(country)!))).toBe(true);
  });

  it("keeps the package's flag for other countries", () => {
    expect(src("SG")).toMatch(/^https:\/\/.*\/sg\.svg$/);
  });

  it("passes the image attributes on", () => {
    const html = renderToStaticMarkup(
      <CountryFlag country="MY" className="size-5" alt="" loading="lazy" />,
    );
    expect(html).toContain('class="size-5"');
    expect(html).toContain('alt=""');
    expect(html).toContain('loading="lazy"');
  });
});
