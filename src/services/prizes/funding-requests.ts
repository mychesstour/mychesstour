import { revalidateTag } from "next/cache";
import { supabaseAdmin } from "@/services/supabase/admin";
import { cancelChipPurchase, createChipPurchase } from "@/services/chip/chip";
import {
  sendPrizeFundingRequestEmail,
  sendTournamentListedEmail,
} from "@/services/email/email";
import { recipientLocale, sendToAll } from "@/services/email/recipients";
import { translatorFor } from "@/i18n/translator";
import type { Locale } from "@/i18n/locales";
import { loadOrganizationRecipients } from "@/services/payouts/recipients";
import { afterResponse } from "@/lib/http/after-response";
import {
  PURGE_PROFILE,
  TOURNAMENTS_LIST_TAG,
  tournamentTag,
} from "@/lib/tournaments/cache-tags";
import { funderKey, type PrizesJson } from "@/lib/tournaments/prize-funding";
import { loadPrizePoolPosition } from "./pool";
import { prizeLabel } from "@/lib/tournaments/winners";
import { pageUrl } from "@/i18n/urls";
import { fundingDeadlineStage } from "@/lib/tournaments/funding-deadline";
import {
  cancelUnfundedTournament,
  remindUnfundedTournament,
  type PendingFundingTournament,
} from "./unfunded";

type DbError = { code?: string; message: string };

export interface SyncPrizeFundingResult {
  error: DbError | null;
  released: boolean;
  linked: number;
  unlinked: number;
  missingContacts: string[];
}

type ReconcileResult = {
  created: string[];
  cancelled: { id: string; chip_transaction_id: string | null }[];
  missing_contacts: string[];
  released: boolean;
};

export async function syncPrizeFundingRequests(
  tournamentId: string,
  actorId: string | null,
): Promise<SyncPrizeFundingResult> {
  const { data, error } = await supabaseAdmin.rpc("reconcile_prize_funding_requests", {
    p_tournament_id: tournamentId,
    p_actor: actorId,
  });
  if (error) {
    return {
      error: { code: error.code, message: error.message },
      released: false,
      linked: 0,
      unlinked: 0,
      missingContacts: [],
    };
  }
  const result = data as ReconcileResult;

  await cancelPurchases(result.cancelled);
  const links = await createMissingFundingLinks({ tournamentId });

  if (result.missing_contacts.length > 0) {
    console.warn(
      `Prize funding for tournament ${tournamentId}: no address for ${result.missing_contacts.join(", ")}, so no link was sent`,
    );
  }
  if (result.released) await onTournamentListed(tournamentId);

  return {
    error: null,
    released: result.released,
    linked: links.linked,
    unlinked: links.failed,
    missingContacts: result.missing_contacts,
  };
}

async function cancelPurchases(
  cancelled: { id: string; chip_transaction_id: string | null }[],
): Promise<void> {
  const results = await Promise.allSettled(
    cancelled
      .filter((c) => c.chip_transaction_id)
      .map((c) => cancelChipPurchase(c.chip_transaction_id!)),
  );
  results.forEach((r, i) => {
    if (r.status === "rejected") {
      console.error(
        `Prize funding ${cancelled[i].id}: failed to cancel its CHIP purchase`,
        r.reason instanceof Error ? r.reason.message : r.reason,
      );
    }
  });
}

interface UnlinkedRow {
  id: string;
  tournament_id: string;
  funder_name: string;
  funder_email: string;
  amount_cents: number;
}

type RequestTournament = {
  name: string;
  prizes: PrizesJson | null;
  organization: {
    name: string | null;
    creator: { locale: string } | null;
  } | null;
};

export function prizesFundedBy(prizes: PrizesJson | null, funderName: string): string {
  const key = funderKey(funderName);
  const labels: string[] = [];
  for (const cat of prizes?.categories ?? []) {
    if (!cat.funding?.funder_name || funderKey(cat.funding.funder_name) !== key) continue;
    for (const e of cat.entries ?? []) {
      if ((e.amount_cents ?? 0) > 0) labels.push(prizeLabel(cat.name ?? "", e.place ?? ""));
    }
  }
  for (const sp of prizes?.special ?? []) {
    if (!sp.funding?.funder_name || funderKey(sp.funding.funder_name) !== key) continue;
    if ((sp.amount_cents ?? 0) > 0) labels.push(sp.name ?? "");
  }
  return labels.join(", ");
}

export async function createMissingFundingLinks({
  tournamentId,
}: { tournamentId?: string } = {}): Promise<{ linked: number; failed: number }> {
  let query = supabaseAdmin
    .from("prize_fundings")
    .select("id, tournament_id, funder_name, funder_email, amount_cents")
    .eq("status", "pending")
    .is("cancelled_at", null)
    .is("checkout_url", null)
    .order("created_at", { ascending: true });
  if (tournamentId) query = query.eq("tournament_id", tournamentId);

  const { data, error } = await query;
  if (error) {
    console.error("Prize funding: failed to list requests without a link", error.message);
    return { linked: 0, failed: 0 };
  }
  const rows = (data ?? []) as UnlinkedRow[];
  if (rows.length === 0) return { linked: 0, failed: 0 };

  const tournaments = new Map<string, RequestTournament | null>();
  for (const id of new Set(rows.map((r) => r.tournament_id))) {
    const { data: t, error: tErr } = await supabaseAdmin
      .from("tournaments")
      .select(
        "name, prizes, organization:organizations!organization_id(name, creator:users!created_by(locale))",
      )
      .eq("id", id)
      .maybeSingle();
    if (tErr) console.error(`Prize funding: failed to load tournament ${id}`, tErr.message);
    tournaments.set(id, (t as RequestTournament | null) ?? null);
  }

  let linked = 0;
  let failed = 0;
  for (const row of rows) {
    const tournament = tournaments.get(row.tournament_id);
    if (!tournament) {
      failed++;
      continue;
    }
    const locale = recipientLocale(tournament.organization?.creator?.locale);
    const checkoutUrl = await createLink(row, tournament.name, locale);
    if (!checkoutUrl) {
      failed++;
      continue;
    }
    linked++;
    afterResponse(() =>
      sendPrizeFundingRequestEmail(
        row.funder_email,
        {
          funderName: row.funder_name,
          organizerName:
            tournament.organization?.name ??
            translatorFor(locale)("Emails.organizerFallback"),
          tournamentName: tournament.name,
          amountCents: row.amount_cents,
          prizeList: prizesFundedBy(tournament.prizes, row.funder_name),
          checkoutUrl,
        },
        locale,
      ).catch((err) =>
        console.error(
          `Prize funding ${row.id}: failed to email the funder`,
          err instanceof Error ? err.message : err,
        ),
      ),
    );
  }
  return { linked, failed };
}

async function createLink(
  row: UnlinkedRow,
  tournamentName: string,
  locale: Locale,
): Promise<string | null> {
  let purchase: { id: string; checkout_url: string };
  try {
    purchase = await createChipPurchase({
      purchase: {
        currency: "MYR",
        products: [{ name: `Prize fund — ${tournamentName}`, price: row.amount_cents, quantity: "1" }],
      },
      client: { email: row.funder_email, full_name: row.funder_name },
      reference: row.id,
      success_redirect: pageUrl("/prize-funding/thank-you", locale),
      failure_redirect: pageUrl("/prize-funding/thank-you?status=failed", locale),
      send_receipt: true,
    });
  } catch (err) {
    console.error(
      `Prize funding ${row.id}: CHIP purchase creation failed; retried on the next sync`,
      err instanceof Error ? err.message : err,
    );
    return null;
  }

  const { data, error } = await supabaseAdmin
    .from("prize_fundings")
    .update({ chip_transaction_id: purchase.id, checkout_url: purchase.checkout_url })
    .eq("id", row.id)
    .eq("status", "pending")
    .is("cancelled_at", null)
    .is("checkout_url", null)
    .select("id");
  if (error || !data || data.length === 0) {
    if (error) {
      console.error(`Prize funding ${row.id}: failed to record CHIP purchase ${purchase.id}`, error.message);
    }
    try {
      await cancelChipPurchase(purchase.id);
    } catch (err) {
      console.error(
        `Prize funding ${row.id}: failed to cancel unrecorded CHIP purchase ${purchase.id}`,
        err instanceof Error ? err.message : err,
      );
    }
    return null;
  }
  return purchase.checkout_url;
}

export async function onTournamentListed(tournamentId: string): Promise<void> {
  afterResponse(() => notifyTournamentListed(tournamentId));
  revalidateTag(TOURNAMENTS_LIST_TAG, PURGE_PROFILE);
  const { data, error } = await supabaseAdmin
    .from("tournaments")
    .select("slug")
    .eq("id", tournamentId)
    .maybeSingle();
  if (error) {
    console.error(`Tournament ${tournamentId}: failed to load its slug to refresh its page`, error.message);
    return;
  }
  const slug = (data as { slug: string | null } | null)?.slug;
  if (slug) revalidateTag(tournamentTag(slug), PURGE_PROFILE);
}

async function notifyTournamentListed(tournamentId: string): Promise<void> {
  try {
    const { data, error } = await supabaseAdmin
      .from("tournaments")
      .select("name, slug, organization_id, organization:organizations!organization_id(name)")
      .eq("id", tournamentId)
      .maybeSingle();
    if (error || !data) {
      console.error(`Tournament ${tournamentId}: failed to load listed email data`, error?.message);
      return;
    }
    const t = data;
    if (!t.organization_id) return;

    const pool = await loadPrizePoolPosition(tournamentId);
    const fundedCents = pool.ok ? pool.position.funded_cents : 0;
    const recipients = await loadOrganizationRecipients([t.organization_id]);

    await sendToAll(
      recipients,
      (r) =>
        sendTournamentListedEmail(r.email, {
          recipientName: r.name,
          orgName:
            t.organization?.name ??
            translatorFor(r.locale)("Emails.organizationFallback"),
          tournamentName: t.name,
          tournamentUrl: t.slug
            ? pageUrl(`/tournaments/${t.slug}`, r.locale)
            : null,
          fundedCents,
        }, r.locale),
      `tournament listed (${tournamentId})`,
    );
  } catch (err) {
    console.error(
      `Tournament ${tournamentId}: failed to send the listed email`,
      err instanceof Error ? err.message : err,
    );
  }
}

export interface FundingSweepStats {
  tournaments: number;
  linked: number;
  unlinked: number;
  released: number;
  reminded: number;
  cancelled: number;
}

export async function sweepPrizeFundingRequests({
  now = new Date(),
}: { now?: Date } = {}): Promise<FundingSweepStats> {
  const { data, error } = await supabaseAdmin
    .from("tournaments")
    .select(
      "id, name, organization_id, timezone, start_date, registration_deadline, funding_reminder_sent_at, organization:organizations!organization_id(name)",
    )
    .eq("status", "pending_funding");
  if (error) throw new Error(`failed to list tournaments pending funding: ${error.message}`);

  const stats: FundingSweepStats = {
    tournaments: 0,
    linked: 0,
    unlinked: 0,
    released: 0,
    reminded: 0,
    cancelled: 0,
  };
  for (const tournament of (data ?? []) as PendingFundingTournament[]) {
    const { id } = tournament;
    const stage = fundingDeadlineStage(
      {
        registrationDeadline: tournament.registration_deadline,
        startDate: tournament.start_date,
        timeZone: tournament.timezone,
      },
      now,
    );

    if (stage === "start_reached") {
      if (!(await cancelUnfundedTournament(tournament))) continue;
      stats.cancelled++;
      const withdrawn = await syncPrizeFundingRequests(id, null);
      if (withdrawn.error) {
        console.error(
          `Funding sweep: tournament ${id} was cancelled but its payment links weren't withdrawn`,
          withdrawn.error.message,
        );
      }
      continue;
    }

    if (
      (stage === "deadline_near" || stage === "deadline_passed") &&
      !tournament.funding_reminder_sent_at &&
      (await remindUnfundedTournament(tournament, stage)) === "reminded"
    ) {
      stats.reminded++;
    }

    const result = await syncPrizeFundingRequests(id, null);
    if (result.error) {
      console.error(`Funding sweep: tournament ${id} failed to reconcile`, result.error.message);
      continue;
    }
    stats.tournaments++;
    stats.linked += result.linked;
    stats.unlinked += result.unlinked;
    if (result.released) stats.released++;
  }

  const rest = await createMissingFundingLinks();
  stats.linked += rest.linked;
  stats.unlinked += rest.failed;
  return stats;
}
