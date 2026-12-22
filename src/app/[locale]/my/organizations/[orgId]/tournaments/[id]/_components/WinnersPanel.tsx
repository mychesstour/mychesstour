"use client";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { Locale } from "@/i18n/locales";
import { formatRinggit } from "@/services/payouts/format";
import type { TournamentWinnerView } from "@/services/prizes/winners";
import type { PrizesJson } from "@/lib/tournaments/prize-funding";
import { formatCalendarDate } from "@/lib/tournaments/datetime";
import {
  declaredPrizeOptions,
  prizeKey,
  prizeLabel,
  type DeclaredPrizeOption,
  type ResultsWindow,
} from "@/lib/tournaments/winners";

interface Participant {
  player_id: string | null;
  name: string;
  status: string;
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
  o: DeclaredPrizeOption,
  t: ReturnType<typeof useTranslations<"OrgWinners">>,
  locale: Locale,
) {
  const label = prizeLabel(o.category, o.place);
  const amount = formatRinggit(o.amount_cents, locale);
  return o.amount_cents > 0 ? t("optionAmount", { label, amount }) : label;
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
  prizes: PrizesJson | null;
  participants: Participant[];
  results: Exclude<ResultsWindow, { state: "not_finished" }>;
}) {
  const t = useTranslations("OrgWinners");
  const locale = useLocale() as Locale;
  const base = `/api/v1/organizations/${orgId}/tournaments/${tournamentId}`;
  const options = declaredPrizeOptions(prizes);
  const players = participants.flatMap((p) =>
    p.status === "confirmed" && p.player_id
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
  const [chosenKey, setChosenKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [actingId, setActingId] = useState<string | null>(null);

  const chosen = options.find((o) => o.key === chosenKey) ?? null;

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
        category: chosen.category,
        place: chosen.place,
      });
      if (!res.ok) {
        setError(json?.error?.message ?? t("enterFailed"));
        return;
      }
      setMessage(t("entered"));
      setWinnerId("");
      setChosenKey("");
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

  const rows = options
    .map((o) => ({
      option: o,
      winners: winners.filter((w) => prizeKey(w.category, w.place) === o.key),
    }))
    .filter((r) => r.winners.length > 0);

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
              value={chosenKey}
              onChange={(e) => setChosenKey(e.target.value)}
              disabled={busy}
            >
              <option value="">{t("prizePlaceholder")}</option>
              {options.map((o) => (
                <option key={o.key} value={o.key}>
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
              {players.map((p) => (
                <option key={p.player_id} value={p.player_id}>
                  {p.name}
                </option>
              ))}
            </select>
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
            {rows.map(({ option, winners: ws }) => (
              <li key={option.key}>
                <p className="font-cinzel text-gold-muted mb-1 text-xs font-semibold tracking-widest uppercase">
                  {prizeLabel(option.category, option.place)}
                </p>
                <ul className="flex flex-col gap-1">
                  {ws.map((w) => (
                    <li
                      key={w.id}
                      className="font-lato flex flex-wrap items-center justify-between gap-2 text-sm"
                    >
                      <span className="text-text-body">{w.winner_name}</span>
                      {open && (
                        <button
                          type="button"
                          className="text-accent cursor-pointer text-xs underline disabled:cursor-not-allowed disabled:opacity-50"
                          onClick={() =>
                            remove(w.id, `${base}/winners/${w.id}`)
                          }
                          disabled={actingId !== null}
                          aria-label={t("removeAria", {
                            name: w.winner_name,
                            prize: prizeLabel(option.category, option.place),
                          })}
                        >
                          {actingId === w.id ? t("removing") : t("remove")}
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
