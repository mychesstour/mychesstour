import { useTranslations } from "next-intl";
import type { DependentView } from "@/services/guardianship/dependents";

type ApiFailure = "load" | "create" | "update" | "revoke" | "network";

export type ApiResult<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      error: string | null;
      code?: string;
      country?: string;
      fallback: ApiFailure;
    };

export interface UpcomingRegistration {
  registration_id: string;
  tournament_id: string;
  tournament_name: string;
  start_date: string;
}

export interface RevokeResult {
  upcoming_registrations: UpcomingRegistration[];
  warning: string | null;
}

export type CreatedDependent = DependentView & { reactivated: boolean };

export function useApiErrorText(): (
  result: Extract<ApiResult<unknown>, { ok: false }>,
) => string {
  const t = useTranslations("Dependents.api");
  return (result) => result.error ?? t(result.fallback);
}

async function send<T>(
  url: string,
  init: RequestInit,
  fallback: ApiFailure,
): Promise<ApiResult<T>> {
  try {
    const res = await fetch(url, { cache: "no-store", ...init });
    const json = await res.json().catch(() => null);
    if (!res.ok) {
      return {
        ok: false,
        error: json?.error?.message ?? null,
        code: json?.error?.code,
        country: json?.error?.country,
        fallback,
      };
    }
    return { ok: true, data: json?.data as T };
  } catch {
    return { ok: false, error: null, fallback: "network" };
  }
}

function jsonBody(method: string, body: unknown): RequestInit {
  return {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

export function fetchDependents(): Promise<ApiResult<DependentView[]>> {
  return send("/api/v1/me/dependents", {}, "load");
}

export function createDependent(
  body: Record<string, unknown>,
): Promise<ApiResult<CreatedDependent>> {
  return send("/api/v1/me/dependents", jsonBody("POST", body), "create");
}

export function updateDependent(
  id: string,
  body: Record<string, unknown>,
): Promise<ApiResult<DependentView>> {
  return send(`/api/v1/me/dependents/${id}`, jsonBody("PATCH", body), "update");
}

export function revokeDependent(id: string): Promise<ApiResult<RevokeResult>> {
  return send(`/api/v1/me/dependents/${id}`, { method: "DELETE" }, "revoke");
}
