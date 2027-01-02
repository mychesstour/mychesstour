import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import NothingToRegister from "../NothingToRegister";
import type { UnavailableReason } from "../RegisterForm";

const render = async (onlySelfReason: UnavailableReason | null) =>
  renderToStaticMarkup(
    await NothingToRegister({ slug: "kl-open", onlySelfReason }),
  );

describe("NothingToRegister", () => {
  it("tells a confirmed player with no dependents that they have a place", async () => {
    const html = await render("confirmed");
    expect(html).toContain("You&#x27;re already registered");
    expect(html).toContain("You have a confirmed place in this tournament.");
  });

  it("doesn't tell a refunded player that they have a place (#1332)", async () => {
    const html = await render("withdrawn");
    expect(html).toContain("You can&#x27;t register again");
    expect(html).toContain("Your entry was refunded after the date change");
    expect(html).not.toContain("confirmed place");
  });

  it("covers every reason when there are dependents too", async () => {
    const html = await render(null);
    expect(html).toContain("No one left to register");
    expect(html).toContain("was refunded after a date change");
    expect(html).toContain('href="/tournaments/kl-open"');
  });
});
