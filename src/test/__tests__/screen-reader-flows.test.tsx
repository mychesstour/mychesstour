// @vitest-environment jsdom
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { axeViolations } from "../axe";
import type { TournamentDetail as TournamentDetailType } from "@/app/[locale]/tournaments/[slug]/types";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/tournaments/kl-open",
  useSearchParams: () => ({ get: () => null, toString: () => "" }),
}));

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...props
  }: {
    children: ReactNode;
    href: string;
  }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("@/app/[locale]/auth/login/_actions/login", () => ({ login: vi.fn() }));

import { SignUpProvider } from "@/app/[locale]/auth/signup/_components/SignUpContext";
import SignUpForm from "@/app/[locale]/auth/signup/_components/SignUpForm";
import VerifyForm from "@/app/[locale]/auth/signup/_components/VerifyForm";
import TermsModal from "@/app/[locale]/auth/signup/_components/TermsModal";
import PrivacyModal from "@/app/[locale]/auth/signup/_components/PrivacyModal";
import LoginForm from "@/app/[locale]/auth/login/_components/LoginForm";
import TournamentDetail from "@/app/[locale]/tournaments/[slug]/_components/TournamentDetail";
import RegisterForm from "@/app/[locale]/tournaments/[slug]/register/_components/RegisterForm";
import PaymentInProgress from "@/app/[locale]/tournaments/[slug]/register/_components/PaymentInProgress";
import PaymentStatusView from "@/app/[locale]/tournaments/[slug]/register/_components/PaymentStatusView";
import { feeRow } from "@/test/entry-fees";

afterEach(cleanup);

const TOURNAMENT: TournamentDetailType = {
  id: "t1",
  slug: "kl-open",
  name: "KL Open 2026",
  description: "Annual rapid championship.",
  venue: { name: "Dewan Bandaraya", state: "W.P. Kuala Lumpur", country: "MY" },
  timezone: "Asia/Kuala_Lumpur",
  start_date: "2027-06-01",
  age_cutoff: null,
  end_date: "2027-06-02",
  registration_deadline: "2027-05-28T08:00:00Z",
  format: { type: "rapid", system: "swiss", rounds: 7 },
  is_fide_rated: true,
  is_national_rated: false,
  entry_fees: [feeRow({ amount_cents: 5000 })],
  max_participants: 120,
  current_participants: 78,
  status: "published",
  organization: {
    id: "org-1",
    name: "KL Chess Association",
    description: "Chess in KL.",
    links: [{ url: "https://example.com", label: "Website" }],
    email: "info@example.com",
    phone: "+60123456789",
  },
};

async function expectNoViolations(container: Element) {
  expect(await axeViolations(container)).toEqual([]);
}

describe("axe finds no WCAG A/AA problems in", () => {
  it("the signup form, before and after a failed submit", async () => {
    const { container } = render(
      <SignUpProvider>
        <SignUpForm />
      </SignUpProvider>,
    );
    await expectNoViolations(container);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Create Account" }));
    });
    await expectNoViolations(container);
  });

  it("the code-entry step", async () => {
    const { container } = render(
      <SignUpProvider>
        <VerifyForm />
      </SignUpProvider>,
    );
    await expectNoViolations(container);
  });

  it("the Terms and Privacy dialogs", async () => {
    for (const Modal of [TermsModal, PrivacyModal]) {
      const { container, unmount } = render(<Modal onClose={vi.fn()} />);
      await expectNoViolations(container);
      unmount();
    }
  });

  it("the sign-in form", async () => {
    const { container } = render(<LoginForm />);
    await expectNoViolations(container);
  });

  it("the tournament page, signed out", async () => {
    const { container } = render(
      <TournamentDetail
        tournament={TOURNAMENT}
        isAuthenticated={false}
        canViewStartingRank={false}
        startingRank={null}
        now="2026-11-30T00:00:00.000Z"
      />,
    );
    await expectNoViolations(container);
  });

  it("the registration form, with the missing-details prompt", async () => {
    const { container } = render(
      <RegisterForm tournament={TOURNAMENT} userId="u1" playerProfile={null} />,
    );
    await expectNoViolations(container);
  });

  it("the registration form for several players at once", async () => {
    const { container } = render(
      <RegisterForm
        tournament={TOURNAMENT}
        userId="u1"
        players={[
          {
            id: "u1",
            firstName: "You",
            name: "Myself",
            isSelf: true,
            profile: null,
            unavailable: null,
          },
          {
            id: "kai",
            firstName: "Kai",
            name: "Kai Kid",
            isSelf: false,
            profile: null,
            unavailable: null,
          },
          {
            id: "lia",
            firstName: "Lia",
            name: "Lia Kid",
            isSelf: false,
            profile: null,
            unavailable: "confirmed",
          },
        ]}
        initialSelected={["u1", "kai"]}
      />,
    );
    await expectNoViolations(container);
  });

  it("the payment pages around the gateway redirect", async () => {
    const pending = render(
      <PaymentInProgress
        tournamentSlug="kl-open"
        lines={[
          { name: "You", feeTier: "standard", grossCents: 5150 },
          { name: "Kai", feeTier: "junior", grossCents: 2100 },
        ]}
        totalCents={7250}
        checkoutUrl="https://gate.chip-in.asia/p/abc/"
        unlockAt={new Date(Date.now() + 5 * 60 * 1000).toISOString()}
      />,
    );
    await expectNoViolations(pending.container);
    pending.unmount();

    for (const state of ["confirmed", "failed", "none"] as const) {
      const { container, unmount } = render(
        <PaymentStatusView
          state={state}
          players={[
            { id: "u1", firstName: "You", isSelf: true, registration: null },
            { id: "kai", firstName: "Kai", isSelf: false, registration: null },
          ]}
          tournamentSlug="kl-open"
        />,
      );
      await expectNoViolations(container);
      unmount();
    }
  });
});
