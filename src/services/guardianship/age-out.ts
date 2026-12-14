import { supabaseAdmin } from "@/services/supabase/admin";
import { sendGuardianshipAgeOutEmail } from "@/services/email/email";
import { recipientLocale } from "@/services/email/recipients";
import { translatorFor } from "@/i18n/translator";
import type { Locale } from "@/i18n/locales";
import {
  AGE_OUT_GRACE_DAYS,
  AGE_OUT_NOTICE_DAYS,
} from "@/lib/guardianship/age-out";
import {
  addCalendarDays,
  formatCalendarDate,
} from "@/lib/tournaments/datetime";

type AgeOutStage = "upcoming" | "turned_18" | "ended";

interface AgeOutRow {
  stage: AgeOutStage;
  guardianship_id: string;
  guardian_user_id: string;
  dependent_player_id: string;
  turns_18_on: string;
  access_ends_on: string;
}

interface Guardian {
  id: string;
  email: string;
  first_name: string | null;
  last_name: string | null;
  locale: string;
}

interface Player {
  id: string;
  contact_email: string | null;
  first_name: string;
  last_name: string;
}

export interface AgeOutRunStats {
  ended: number;
  notices: number;
  emailed: number;
  failed: number;
}

async function releaseNotices(rows: AgeOutRow[]): Promise<void> {
  await Promise.all(
    rows.map(async (row) => {
      const { error } = await supabaseAdmin
        .from("guardianship_age_out_notices")
        .delete()
        .eq("guardianship_id", row.guardianship_id)
        .eq("stage", row.stage);
      if (error) {
        console.error(
          "Guardianship age-outs: failed to release a notice for retry",
          error.message,
        );
      }
    }),
  );
}

export async function runGuardianshipAgeOuts(): Promise<AgeOutRunStats> {
  const ended = await supabaseAdmin.rpc("end_aged_out_minor_guardianships", {
    p_grace_days: AGE_OUT_GRACE_DAYS,
  });
  if (ended.error) {
    throw new Error(
      `end_aged_out_minor_guardianships failed: ${ended.error.message}`,
    );
  }
  const due = await supabaseAdmin.rpc("claim_guardianship_age_out_notices", {
    p_notice_days: AGE_OUT_NOTICE_DAYS,
    p_grace_days: AGE_OUT_GRACE_DAYS,
  });
  if (due.error) {
    throw new Error(
      `claim_guardianship_age_out_notices failed: ${due.error.message}`,
    );
  }

  const endedRows = (ended.data ?? []) as Omit<
    AgeOutRow,
    "stage" | "access_ends_on"
  >[];
  const rows: AgeOutRow[] = [
    ...endedRows.map((r) => ({
      ...r,
      stage: "ended" as const,
      access_ends_on: addCalendarDays(r.turns_18_on, AGE_OUT_GRACE_DAYS),
    })),
    ...((due.data ?? []) as AgeOutRow[]),
  ];
  const stats: AgeOutRunStats = {
    ended: endedRows.length,
    notices: rows.length - endedRows.length,
    emailed: 0,
    failed: 0,
  };
  if (rows.length === 0) return stats;

  const [guardianResult, playerResult] = await Promise.all([
    supabaseAdmin
      .from("users")
      .select(
        "id, email, locale, ...player_profiles!user_id(first_name, last_name)",
      )
      .in("id", [...new Set(rows.map((r) => r.guardian_user_id))]),
    supabaseAdmin
      .from("player_profiles")
      .select("id, contact_email, first_name, last_name")
      .in("id", [...new Set(rows.map((r) => r.dependent_player_id))]),
  ]);
  const error = guardianResult.error ?? playerResult.error;
  if (error) {
    console.error(
      "Guardianship age-outs: failed to load the people to email",
      error.message,
    );
    stats.failed = rows.length;
    await releaseNotices(rows);
    return stats;
  }
  const guardians = new Map(
    ((guardianResult.data ?? []) as Guardian[]).map((g) => [g.id, g]),
  );
  const players = new Map(
    ((playerResult.data ?? []) as Player[]).map((p) => [p.id, p]),
  );

  const sends: { row: AgeOutRow; send: Promise<void> }[] = [];
  for (const row of rows) {
    const guardian = guardians.get(row.guardian_user_id);
    const player = players.get(row.dependent_player_id);
    const base = (locale: Locale) => {
      const t = translatorFor(locale);
      return {
        stage: row.stage,
        playerName:
          [player?.first_name, player?.last_name].filter(Boolean).join(" ") ||
          t("Emails.dependentFallback"),
        guardianName:
          [guardian?.first_name, guardian?.last_name]
            .filter(Boolean)
            .join(" ") || t("Emails.guardianFallback"),
        turns18On: formatCalendarDate(row.turns_18_on, undefined, locale),
        accessEndsOn: formatCalendarDate(row.access_ends_on, undefined, locale),
      };
    };
    const guardianLocale = recipientLocale(guardian?.locale);
    if (guardian?.email) {
      sends.push({
        row,
        send: sendGuardianshipAgeOutEmail(
          guardian.email,
          {
            ...base(guardianLocale),
            audience: "guardian",
            recipientName: guardian.first_name ?? "",
          },
          guardianLocale,
        ),
      });
    }
    if (player?.contact_email) {
      const playerLocale = guardianLocale;
      sends.push({
        row,
        send: sendGuardianshipAgeOutEmail(
          player.contact_email,
          {
            ...base(playerLocale),
            audience: "player",
            recipientName: player.first_name ?? "",
          },
          playerLocale,
        ),
      });
    }
  }

  const results = await Promise.allSettled(sends.map((s) => s.send));
  const retry = new Set<AgeOutRow>();
  results.forEach((result, i) => {
    if (result.status === "fulfilled") stats.emailed++;
    else {
      stats.failed++;
      retry.add(sends[i].row);
      console.error(
        "Guardianship age-outs: an email failed",
        result.reason instanceof Error ? result.reason.message : result.reason,
      );
    }
  });
  await releaseNotices([...retry]);
  return stats;
}
