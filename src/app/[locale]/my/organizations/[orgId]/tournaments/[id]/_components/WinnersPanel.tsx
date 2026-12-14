"use client";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { Locale } from "@/i18n/locales";
import { formatRinggit } from "@/services/payouts/format";
import {
  prizeAwardState,
  type PrizeAwardState,
} from "@/services/prizes/problems";
import type { PrizeAwardView } from "@/services/prizes/awards";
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
  user_id: string;
  name: string;
  status: string;
}

const AWARD_CLASS: Partial<Record<PrizeAwardState, string>> = {
  paid: "text-success",
  failed: "text-danger",
  rejected: "text-danger",
  withdrawn: "text-text-muted",
};

async function readJson(res: Response) {
  return res.json().catch(() => null);
}

type Loaded =
  | { winners: TournamentWinnerView[]; awards: PrizeAwardView[] }
  | { error: string | null; fallback: "loadFailed" | "loadNetwork" };

async function fetchResults(
  base: string,
  withAwards: boolean,
): Promise<Loaded> {
  try {
    const [wRes, aRes] = await Promise.all([
      fetch(`${base}/winners`, { cache: "no-store" }),
      withAwards
        ? fetch(`${base}/prize-awards`, { cache: "no-store" })
        : Promise.resolve(null),
    ]);
    const [wJson, aJson] = await Promise.all([
      readJson(wRes),
      aRes ? readJson(aRes) : Promise.resolve(null),
    ]);
    if (!wRes.ok || (aRes && !aRes.ok)) {
      return {
        error: wJson?.error?.message ?? aJson?.error?.message ?? null,
        fallback: "loadFailed",
      };
    }
    return {
      winners: wJson.data.winners,
      awards: aJson?.data?.awards ?? [],
    };
  } catch {
    return { error: null, fallback: "loadNetwork" };
  }
}

function optionText(
  o: DeclaredPrizeOption,
  canEnterPrizeAwards: boolean,
  t: ReturnType<typeof useTranslations<"OrgWinners">>,
  locale: Locale,
) {
  const label = prizeLabel(o.category, o.place);
  const amount = formatRinggit(o.amount_cents, locale);
  if (o.awardedByPlatform) {
    return t(canEnterPrizeAwards ? "optionPlatform" : "optionPlatformOwner", {
      label,
      amount,
    });
  }
  return o.amount_cents > 0 ? t("optionAmount", { label, amount }) : label;
}

export default function WinnersPanel({
  orgId,
  tournamentId,
  prizes,
  participants,
  results,
  canEnterPrizeAwards,
}: {
  orgId: string;
  tournamentId: string;
  prizes: PrizesJson | null;
  participants: Participant[];
  results: Exclude<ResultsWindow, { state: "not_finished" }>;
  canEnterPrizeAwards: boolean;
}) {
  const t = useTranslations("OrgWinners");
  const locale = useLocale() as Locale;
  const base = `/api/v1/organizations/${orgId}/tournaments/${tournamentId}`;
  const options = declaredPrizeOptions(prizes);
  const withAwards = options.some((o) => o.awardedByPlatform);
  const players = participants.filter((p) => p.status === "confirmed");
  const open = results.state === "open";

  const [winners, setWinners] = useState<TournamentWinnerView[]>([]);
  const [awards, setAwards] = useState<PrizeAwardView[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<{
    error: string | null;
    fallback: "loadFailed" | "loadNetwork";
  } | null>(null);
  const [version, setVersion] = useState(0);
  const reload = () => setVersion((v) => v + 1);

  useEffect(() => {
    let cancelled = false;
    fetchResults(base, withAwards).then((result) => {
      if (cancelled) return;
      if ("error" in result) {
        setLoadError(result);
        return;
      }
      setLoadError(null);
      setWinners(result.winners);
      setAwards(result.awards);
      setLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, [base, withAwards, version]);

  const [winnerId, setWinnerId] = useState("");
  const [chosenKey, setChosenKey] = useState("");
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [actingId, setActingId] = useState<string | null>(null);

  const chosen = options.find((o) => o.key === chosenKey) ?? null;
  const prizeHolders = new Set([
    ...winners.map((w) => w.user_id),
    ...awards
      .filter((a) => a.approval !== "rejected" && a.status !== "failed")
      .map((a) => a.user_id),
  ]);

  function choosePrize(key: string) {
    setChosenKey(key);
    const prize = options.find((o) => o.key === key);
    setAmount(
      prize?.awardedByPlatform ? (prize.amount_cents / 100).toFixed(2) : "",
    );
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
    let cents = 0;
    if (chosen.awardedByPlatform) {
      cents = Math.round(Number(amount.trim()) * 100);
      if (!Number.isSafeInteger(cents) || cents <= 0) {
        setError(t("enterAmount"));
        return;
      }
    }
    setBusy(true);
    try {
      const { res, json } = chosen.awardedByPlatform
        ? await post(`${base}/prize-awards`, {
            user_id: winnerId,
            category: chosen.category,
            place: chosen.place,
            amount_cents: cents,
          })
        : await post(`${base}/winners`, {
            user_id: winnerId,
            category: chosen.category,
            place: chosen.place,
          });
      if (!res.ok) {
        setError(json?.error?.message ?? t("enterFailed"));
        return;
      }
      setMessage(
        chosen.awardedByPlatform ? t("enteredPlatform") : t("entered"),
      );
      setWinnerId("");
      setChosenKey("");
      setAmount("");
      reload();
    } catch {
      setError(t("network"));
    } finally {
      setBusy(false);
    }
  }

  async function act(
    id: string,
    url: string,
    method: "POST" | "DELETE",
    done: string,
    failed: string,
  ) {
    setError(null);
    setMessage(null);
    setActingId(id);
    try {
      const res = await fetch(url, { method });
      const json = await readJson(res);
      if (!res.ok) {
        setError(json?.error?.message ?? failed);
      } else {
        setMessage(done);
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
      awards: awards.filter((a) => prizeKey(a.category, a.place) === o.key),
    }))
    .filter((r) => r.winners.length > 0 || r.awards.length > 0);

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
        {withAwards && ` ${t("platformCheck")}`}
      </p>

      {loadError && (
        <p className="font-lato text-danger mb-3 text-sm">
          {loadError.error ?? t(loadError.fallback)}
        </p>
      )}

      <div className="card flex flex-col gap-3 px-5 py-4">
        {open && (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <select
              className="input text-sm"
              aria-label={t("prize")}
              value={chosenKey}
              onChange={(e) => choosePrize(e.target.value)}
              disabled={busy}
            >
              <option value="">{t("prizePlaceholder")}</option>
              {options.map((o) => (
                <option
                  key={o.key}
                  value={o.key}
                  disabled={o.awardedByPlatform && !canEnterPrizeAwards}
                >
                  {optionText(o, canEnterPrizeAwards, t, locale)}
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
                <option
                  key={p.user_id}
                  value={p.user_id}
                  disabled={prizeHolders.has(p.user_id)}
                >
                  {prizeHolders.has(p.user_id)
                    ? t("winnerTaken", { name: p.name })
                    : p.name}
                </option>
              ))}
            </select>
            {chosen?.awardedByPlatform && (
              <input
                className="input text-sm"
                inputMode="decimal"
                placeholder={t("amountPlaceholder")}
                aria-label={t("amountAria")}
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                disabled={busy}
              />
            )}
            <button
              type="button"
              className="btn-primary rounded-md px-4 py-2 text-xs sm:col-span-3 sm:w-fit"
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
            {rows.map(({ option, winners: ws, awards: as }) => (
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
                            act(
                              w.id,
                              `${base}/winners/${w.id}`,
                              "DELETE",
                              t("removed"),
                              t("removeFailed"),
                            )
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
                  {as.map((a) => {
                    const state = prizeAwardState(a);
                    const withdrawable =
                      a.approval === "pending" && !a.withdrawn_at;
                    return (
                      <li
                        key={a.id}
                        className="font-lato flex flex-wrap items-center justify-between gap-2 text-sm"
                      >
                        <span className="text-text-body">
                          {a.winner_name} ·{" "}
                          {formatRinggit(a.amount_cents, locale)}
                        </span>
                        <span
                          className={`text-xs ${AWARD_CLASS[state] ?? "text-text-muted"}`}
                        >
                          {t(`awardState.${state}`)}
                          {a.approval === "rejected" &&
                            !a.withdrawn_at &&
                            a.rejection_reason &&
                            ` — ${a.rejection_reason}`}
                          {a.approval === "approved" &&
                            a.status === "pending" &&
                            !a.winner_bank_status &&
                            (a.payee_reason === "guardian_of_minor"
                              ? t("awaitingGuardianBank")
                              : t("awaitingWinnerBank"))}
                          {withdrawable && canEnterPrizeAwards && (
                            <button
                              type="button"
                              className="text-accent ml-2 cursor-pointer underline disabled:cursor-not-allowed disabled:opacity-50"
                              onClick={() =>
                                act(
                                  a.id,
                                  `${base}/prize-awards/${a.id}/withdraw`,
                                  "POST",
                                  t("withdrawn"),
                                  t("withdrawFailed"),
                                )
                              }
                              disabled={actingId !== null}
                              aria-label={t("withdrawAria", {
                                name: a.winner_name,
                              })}
                            >
                              {actingId === a.id
                                ? t("withdrawing")
                                : t("withdraw")}
                            </button>
                          )}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
