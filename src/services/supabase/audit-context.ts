import { AsyncLocalStorage } from "node:async_hooks";
import { countMetric, recordDuration } from "@/services/sentry/metrics";

type AuditScope = {
  readonly context: string;
  actorId: string | null;
};

const scopes = new AsyncLocalStorage<AuditScope>();

export function runWithAuditContext<T>(
  context: string,
  fn: () => T | PromiseLike<T>,
  actorId: string | null = null,
): Promise<T> {
  return scopes.run({ context, actorId }, async () => await fn());
}

function responseStatus(result: unknown): number | null {
  const status = (result as { status?: unknown } | null)?.status;
  return typeof status === "number" ? status : null;
}

function outcomeOf(status: number | null): string {
  if (status === null) return "threw";
  if (status >= 500) return "server_error";
  if (status >= 400) return "client_error";
  return "ok";
}

export function withAuditContext<A extends unknown[], R>(
  context: string,
  handler: (...args: A) => Promise<R>,
): (...args: A) => Promise<R> {
  return async (...args: A) => {
    const startedAt = performance.now();
    let status: number | null = null;
    try {
      const result = await runWithAuditContext(context, () => handler(...args));
      status = responseStatus(result);
      return result;
    } finally {
      const attributes = {
        action: context,
        status: status === null ? "none" : String(status),
        outcome: outcomeOf(status),
      };
      countMetric("api.action", attributes);
      recordDuration(
        "api.action.duration",
        performance.now() - startedAt,
        attributes,
      );
    }
  };
}

export function noteAuditActor(userId: string): void {
  const scope = scopes.getStore();
  if (scope && scope.actorId === null) scope.actorId = userId;
}

export function withAuditHeaders(init?: RequestInit): RequestInit | undefined {
  const scope = scopes.getStore();
  if (!scope) return init;

  const headers = new Headers(init?.headers);
  headers.set("x-audit-context", scope.context);
  if (scope.actorId) headers.set("x-audit-actor", scope.actorId);
  return { ...init, headers };
}
