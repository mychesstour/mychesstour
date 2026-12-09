"use client";

import { useEffect, useState } from "react";
import { formatRinggit } from "@/services/payouts/format";
import { prizeAwardStateLabel } from "@/services/prizes/problems";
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

const AWARD_CLASS: Record<string, string> = {
  Paid: "text-success",
  Failed: "text-danger",
  Rejected: "text-danger",
  Withdrawn: "text-text-muted",
};

async function readJson(res: Response) {
  return res.json().catch(() => null);
}

type Loaded =
  | { winners: TournamentWinnerView[]; awards: PrizeAwardView[] }
  | { error: string };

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
        error:
          wJson?.error?.message ??
          aJson?.error?.message ??
          "Couldn't load the winners.",
      };
    }
    return {
      winners: wJson.data.winners,
      awards: aJson?.data?.awards ?? [],
    };
  } catch {
    return { error: "A network error occurred while loading the winners." };
  }
}

function optionText(o: DeclaredPrizeOption, canEnterPrizeAwards: boolean) {
  const label = prizeLabel(o.category, o.place);
  if (o.awardedByPlatform) {
    return `${label} (${formatRinggit(o.amount_cents)}, paid by MY Chess Tour${canEnterPrizeAwards ? "" : ", owner only"})`;
  }
  return o.amount_cents > 0
    ? `${label} (${formatRinggit(o.amount_cents)})`
    : label;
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
  const base = `/api/v1/organizations/${orgId}/tournaments/${tournamentId}`;
  const options = declaredPrizeOptions(prizes);
  const withAwards = options.some((o) => o.awardedByPlatform);
  const players = participants.filter((p) => p.status === "confirmed");
  const open = results.state === "open";

  const [winners, setWinners] = useState<TournamentWinnerView[]>([]);
  const [awards, setAwards] = useState<PrizeAwardView[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const reload = () => setVersion((v) => v + 1);

  useEffect(() => {
    let cancelled = false;
    fetchResults(base, withAwards).then((result) => {
      if (cancelled) return;
      if ("error" in result) {
        setLoadError(result.error);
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
      setError("Choose the prize and the winner.");
      return;
    }
    let cents = 0;
    if (chosen.awardedByPlatform) {
      cents = Math.round(Number(amount.trim()) * 100);
      if (!Number.isSafeInteger(cents) || cents <= 0) {
        setError(
          "Enter the amount in ringgit. Split a tied prize by entering each share.",
        );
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
        setError(json?.error?.message ?? "Couldn't enter the winner.");
        return;
      }
      setMessage(
        chosen.awardedByPlatform
          ? "Entered. MY Chess Tour will check it against the results and send the prize."
          : "Entered.",
      );
      setWinnerId("");
      setChosenKey("");
      setAmount("");
      reload();
    } catch {
      setError("A network error occurred. Please try again.");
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
      setError("A network error occurred. Please try again.");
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
        Winners
      </h2>
      <p className="font-lato text-text-muted mb-3 text-xs">
        {results.state === "open"
          ? `Enter each winner from the arbiter's final results. Ties are fine: enter every player who shares a prize. You can remove a wrong entry and enter the right player until ${formatCalendarDate(results.finalAfter)}, when the results become final.`
          : "The results are final. Contact support if one of them is wrong."}
        {withAwards &&
          " A prize MY Chess Tour pays is checked against the results before the money is sent, and can be withdrawn while it awaits review."}
      </p>

      {loadError && (
        <p className="font-lato text-danger mb-3 text-sm">{loadError}</p>
      )}

      <div className="card flex flex-col gap-3 px-5 py-4">
        {open && (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <select
              className="input text-sm"
              aria-label="Prize"
              value={chosenKey}
              onChange={(e) => choosePrize(e.target.value)}
              disabled={busy}
            >
              <option value="">Prize…</option>
              {options.map((o) => (
                <option
                  key={o.key}
                  value={o.key}
                  disabled={o.awardedByPlatform && !canEnterPrizeAwards}
                >
                  {optionText(o, canEnterPrizeAwards)}
                </option>
              ))}
            </select>
            <select
              className="input text-sm"
              aria-label="Winner"
              value={winnerId}
              onChange={(e) => setWinnerId(e.target.value)}
              disabled={busy}
            >
              <option value="">Winner…</option>
              {players.map((p) => (
                <option key={p.user_id} value={p.user_id}>
                  {p.name}
                </option>
              ))}
            </select>
            {chosen?.awardedByPlatform && (
              <input
                className="input text-sm"
                inputMode="decimal"
                placeholder="Amount (RM)"
                aria-label="Award amount in ringgit"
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
              {busy ? "Entering…" : "Enter winner"}
            </button>
          </div>
        )}
        {error && <p className="font-lato text-danger text-xs">{error}</p>}
        {message && <p className="font-lato text-success text-xs">{message}</p>}

        {loaded && rows.length === 0 && (
          <p className="font-lato text-text-muted text-xs">
            No winners entered yet.
          </p>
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
                              "Removed. You can enter the right player above.",
                              "Couldn't remove the winner.",
                            )
                          }
                          disabled={actingId !== null}
                          aria-label={`Remove ${w.winner_name} as a winner of ${prizeLabel(option.category, option.place)}`}
                        >
                          {actingId === w.id ? "Removing…" : "Remove"}
                        </button>
                      )}
                    </li>
                  ))}
                  {as.map((a) => {
                    const state = prizeAwardStateLabel(a);
                    const withdrawable =
                      a.approval === "pending" && !a.withdrawn_at;
                    return (
                      <li
                        key={a.id}
                        className="font-lato flex flex-wrap items-center justify-between gap-2 text-sm"
                      >
                        <span className="text-text-body">
                          {a.winner_name} · {formatRinggit(a.amount_cents)}
                        </span>
                        <span
                          className={`text-xs ${AWARD_CLASS[state] ?? "text-text-muted"}`}
                        >
                          {state}
                          {a.approval === "rejected" &&
                            !a.withdrawn_at &&
                            a.rejection_reason &&
                            ` — ${a.rejection_reason}`}
                          {a.approval === "approved" &&
                            a.status === "pending" &&
                            !a.winner_bank_status &&
                            (a.payee_reason === "guardian_of_minor"
                              ? " — waiting for the guardian's bank details"
                              : " — waiting for the winner's bank details")}
                          {withdrawable && canEnterPrizeAwards && (
                            <button
                              type="button"
                              className="text-accent ml-2 cursor-pointer underline disabled:cursor-not-allowed disabled:opacity-50"
                              onClick={() =>
                                act(
                                  a.id,
                                  `${base}/prize-awards/${a.id}/withdraw`,
                                  "POST",
                                  "Withdrawn. You can enter the corrected winner for that prize above.",
                                  "Couldn't withdraw the award.",
                                )
                              }
                              disabled={actingId !== null}
                              aria-label={`Withdraw the award to ${a.winner_name}`}
                            >
                              {actingId === a.id ? "Withdrawing…" : "Withdraw"}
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
