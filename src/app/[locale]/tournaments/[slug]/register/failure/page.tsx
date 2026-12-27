import { createClient } from "@/services/supabase/server";
import { Link } from "@/i18n/navigation";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import NavBar from "@/components/NavBar";
import { getAuthClaims } from "@/services/supabase/permission";
import { loadPaymentReturn } from "../_lib/paymentReturn";
import PaymentStatusView from "../_components/PaymentStatusView";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Register.result");
  return { title: { absolute: t("metaTitle") } };
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="bg-bg-base flex-1">
      <NavBar />
      <main className="mx-auto max-w-2xl px-6 py-10 md:px-10">{children}</main>
    </div>
  );
}

export default async function PaymentFailurePage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{
    checkout?: string | string[];
    participant?: string | string[];
  }>;
}) {
  const { slug } = await params;
  const query = await searchParams;

  const claims = await getAuthClaims();

  if (!claims) {
    const t = await getTranslations("Register.result");
    return (
      <Shell>
        <div className="mx-auto max-w-lg">
          <div className="card card--featured flex flex-col p-8 text-center">
            <h1 className="confirm-title">{t("signInTitle")}</h1>
            <p className="confirm-body">{t("signInBody")}</p>
            <Link
              href={`/auth/login?redirectTo=${encodeURIComponent(`/tournaments/${slug}/register/failure`)}`}
              className="btn-primary mt-2 rounded-md text-center"
            >
              {t("signIn")}
            </Link>
          </div>
        </div>
      </Shell>
    );
  }

  // Payment state is keyed by the tournament UUID; resolve it from the slug.
  const supabase = await createClient();
  const { data: tournament } = await supabase
    .from("tournaments")
    .select("id")
    .eq("slug", slug)
    .maybeSingle();

  if (!tournament) notFound();

  const { state, players } = await loadPaymentReturn(
    tournament.id,
    claims.id,
    query,
  );

  return (
    <Shell>
      <PaymentStatusView
        state={state}
        players={players}
        tournamentSlug={slug}
      />
    </Shell>
  );
}
