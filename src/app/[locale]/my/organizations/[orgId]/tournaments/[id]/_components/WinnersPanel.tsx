"use client";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { Locale } from "@/i18n/locales";
import { formatRinggit } from "@/services/payouts/format";
import type { TournamentWinnerView } from "@/services/prizes/winners";
import { formatCalendarDate } from "@/lib/tournaments/datetime";
import { prizeLabel, type PrizeCategoryRow } from "@/lib/tournaments/prizes";
import {
  prizeOptions,
  type PrizeOption,
  type ResultsWindow,
} from "@/lib/tournaments/winners";

interface Participant {
  player_id: string | null;
  name: string;
  is_oku: boolean;
  status: string;
  charged_back: boolean;
}

async function readJson(res: Response) {
  return res.json().catch(() => null);
}

type Loaded =
  | { winners: TournamentWinnerView[] }
  | { error: string | null; fallback: "loadFailed" | "loadNetwork" };

async function fetchResults(base: string): Promise<Loaded> {
  try {
    const res = await fetch(`${base}/winners`, { cache: "no-store" });
    const json = await readJson(res);
    if (!res.ok) {
      return { error: json?.error?.message ?? null, fallback: "loadFailed" };
    }
    return { winners: json.data.winners };
  } catch {
    return { error: null, fallback: "loadNetwork" };
  }
}

function optionText(
  o: PrizeOption,
  t: ReturnType<typeof useTranslations<"OrgWinners">>,
  locale: Locale,
) {
  const label = prizeLabel(o.category, o.placement, locale);
  return o.cash_cents === null
    ? label
    : t("optionAmount", {
        label,
        amount: formatRinggit(o.cash_cents, locale),
      });
}

export default function WinnersPanel({
  orgId,
  tournamentId,
  prizes,
  participants,
  results,
}: {
  orgId: string;
  tournamentId: string;
  prizes: PrizeCategoryRow[];
  participants: Participant[];
  results: Exclude<ResultsWindow, { state: "not_finished" }>;
}) {
  const t = useTranslations("OrgWinners");
  const locale = useLocale() as Locale;
  const base = `/api/v1/organizations/${orgId}/tournaments/${tournamentId}`;
  const options = prizeOptions(prizes);
  const players = participants.flatMap((p) =>
    p.status === "confirmed" && !p.charged_back && p.player_id
      ? [{ ...p, player_id: p.player_id }]
      : [],
  );
  const open = results.state === "open";

  const [winners, setWinners] = useState<TournamentWinnerView[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<{
    error: string | null;
    fallback: "loadFailed" | "loadNetwork";
  } | null>(null);
  const [version, setVersion] = useState(0);
  const reload = () => setVersion((v) => v + 1);

  useEffect(() => {
    let cancelled = false;
    fetchResults(base).then((result) => {
      if (cancelled) return;
      if ("error" in result) {
        setLoadError(result);
        return;
      }
      setLoadError(null);
      setWinners(result.winners);
      setLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, [base, version]);

  const [winnerId, setWinnerId] = useState("");
  const [chosenId, setChosenId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [actingId, setActingId] = useState<string | null>(null);

  const chosen = options.find((o) => o.id === chosenId) ?? null;
  const eligible = chosen?.is_oku ? players.filter((p) => p.is_oku) : players;

  function choosePrize(id: string) {
    setChosenId(id);
    const forOku = options.find((o) => o.id === id)?.is_oku ?? false;
    const winner = players.find((p) => p.player_id === winnerId);
    if (forOku && winner && !winner.is_oku) setWinnerId("");
  }

  async function post(url: string, body: unknown) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { res, json: await readJson(res) };
  }

  async function enterWinner() {
    setError(null);
    setMessage(null);
    if (!winnerId || !chosen) {
      setError(t("chooseBoth"));
      return;
    }
    setBusy(true);
    try {
      const { res, json } = await post(`${base}/winners`, {
        player_id: winnerId,
        prize_id: chosen.id,
      });
      if (!res.ok) {
        setError(json?.error?.message ?? t("enterFailed"));
        return;
      }
      setMessage(t("entered"));
      setWinnerId("");
      setChosenId("");
      reload();
    } catch {
      setError(t("network"));
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string, url: string) {
    setError(null);
    setMessage(null);
    setActingId(id);
    try {
      const res = await fetch(url, { method: "DELETE" });
      const json = await readJson(res);
      if (!res.ok) {
        setError(json?.error?.message ?? t("removeFailed"));
      } else {
        setMessage(t("removed"));
      }
      reload();
    } catch {
      setError(t("network"));
    } finally {
      setActingId(null);
    }
  }

  const rows = options.flatMap((o) => {
    const winner = winners.find((w) => w.prize_id === o.id);
    return winner ? [{ option: o, winner }] : [];
  });
  const openPrizes = options.filter(
    (o) => !winners.some((w) => w.prize_id === o.id),
  );

  return (
    <div className="mb-8" id="winners">
      <h2 className="font-cinzel text-text-primary mb-1 text-base font-bold tracking-wide">
        {t("heading")}
      </h2>
      <p className="font-lato text-text-muted mb-3 text-xs">
        {results.state === "open"
          ? t("open", {
              date: formatCalendarDate(results.finalAfter, undefined, locale),
            })
          : t("final")}
      </p>

      {loadError && (
        <p className="font-lato text-danger mb-3 text-sm">
          {loadError.error ?? t(loadError.fallback)}
        </p>
      )}

      <div className="card flex flex-col gap-3 px-5 py-4">
        {open && (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <select
              className="input text-sm"
              aria-label={t("prize")}
              value={chosenId}
              onChange={(e) => choosePrize(e.target.value)}
              disabled={busy}
            >
              <option value="">{t("prizePlaceholder")}</option>
              {openPrizes.map((o) => (
                <option key={o.id} value={o.id}>
                  {optionText(o, t, locale)}
                </option>
              ))}
            </select>
            <select
              className="input text-sm"
              aria-label={t("winner")}
              value={winnerId}
              onChange={(e) => setWinnerId(e.target.value)}
              disabled={busy}
            >
              <option value="">{t("winnerPlaceholder")}</option>
              {eligible.map((p) => (
                <option key={p.player_id} value={p.player_id}>
                  {p.name}
                </option>
              ))}
            </select>
            {chosen?.is_oku && (
              <p className="font-lato text-text-muted text-xs sm:col-span-2">
                {t(eligible.length > 0 ? "okuOnly" : "okuNobody")}
              </p>
            )}
            <button
              type="button"
              className="btn-primary rounded-md px-4 py-2 text-xs sm:col-span-2 sm:w-fit"
              onClick={enterWinner}
              disabled={busy}
            >
              {busy ? t("entering") : t("enter")}
            </button>
          </div>
        )}
        {error && <p className="font-lato text-danger text-xs">{error}</p>}
        {message && <p className="font-lato text-success text-xs">{message}</p>}

        {loaded && rows.length === 0 && (
          <p className="font-lato text-text-muted text-xs">{t("none")}</p>
        )}
        {rows.length > 0 && (
          <ul className="flex flex-col gap-3">
            {rows.map(({ option, winner }) => {
              const label = prizeLabel(
                option.category,
                option.placement,
                locale,
              );
              return (
                <li
                  key={option.id}
                  className="font-lato flex flex-wrap items-center justify-between gap-2 text-sm"
                >
                  <span>
                    <span className="font-cinzel text-gold-muted mr-2 text-xs font-semibold tracking-widest uppercase">
                      {label}
                    </span>
                    <span className="text-text-body">
                      {winner.winner_name ?? t("deletedPlayer")}
                    </span>
                  </span>
                  {open && winner.winner_name && (
                    <button
                      type="button"
                      className="text-accent cursor-pointer text-xs underline disabled:cursor-not-allowed disabled:opacity-50"
                      onClick={() =>
                        remove(option.id, `${base}/winners/${option.id}`)
                      }
                      disabled={actingId !== null}
                      aria-label={t("removeAria", {
                        name: winner.winner_name,
                        prize: label,
                      })}
                    >
                      {actingId === option.id ? t("removing") : t("remove")}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
