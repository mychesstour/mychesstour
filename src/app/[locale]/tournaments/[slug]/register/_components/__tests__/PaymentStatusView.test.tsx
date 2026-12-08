import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { PaymentState } from "../../_lib/resolvePaymentState";

vi.mock("next/link", () => ({
  default: ({ children, href }: { children: ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

import PaymentStatusView from "../PaymentStatusView";
import type { ReturnPlayer } from "../../_lib/paymentReturn";

function player(id: string, firstName: string, isSelf: boolean): ReturnPlayer {
  return {
    id,
    firstName,
    isSelf,
    registration: { id: `reg-${id}`, fee_tier: "standard" } as never,
  };
}

const ME = player("u1", "You", true);
const KAI = player("kai", "Kai", false);
const LIA = player("lia", "Lia", false);

function render(state: PaymentState, players: ReturnPlayer[] = [ME]) {
  return renderToStaticMarkup(
    <PaymentStatusView
      state={state}
      players={players}
      tournamentSlug="kl-open"
    />,
  );
}

describe("PaymentStatusView", () => {
  it.each([
    ["confirmed", "Payment Successful"],
    ["failed", "Payment Not Completed"],
    ["pending", "Registration Submitted"],
    ["none", "No registration found"],
  ] as const)("titles the %s page with an h1", (state, title) => {
    expect(render(state)).toContain(`<h1 class="confirm-title">${title}</h1>`);
  });

  it("names everyone a confirmed cart registered", () => {
    expect(render("confirmed", [ME, KAI, LIA])).toContain(
      "You, Kai and Lia are now registered. We look forward to seeing you at the tournament.",
    );
  });

  it("names a dependent paid for on their own", () => {
    expect(render("confirmed", [KAI])).toContain(
      "Kai&#x27;s registration is now active",
    );
  });

  it("retries a failed cart with every player selected again", () => {
    const html = render("failed", [ME, KAI]);
    expect(html).toContain(
      "the registrations for you and Kai are not yet confirmed",
    );
    expect(html).toContain(
      'href="/tournaments/kl-open/register?participant=u1&amp;participant=kai"',
    );
  });

  it("lists each player on a pending cart", () => {
    const html = render("pending", [ME, KAI]);
    expect(html).toContain("reg-u1");
    expect(html).toContain("reg-kai");
    expect(html).toContain(">Kai<");
  });

  it.each(["confirmed", "failed", "pending"] as const)(
    "hides the %s icon from screen readers",
    (state) => {
      expect(render(state)).toMatch(
        /class="confirm-icon[^"]*" aria-hidden="true"/,
      );
    },
  );
});
