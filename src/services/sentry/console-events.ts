import type { Event } from "@sentry/nextjs";

export const CONSOLE_ERROR_TYPE = "ConsoleError";

const CONSOLE_MECHANISM = "auto.core.capture_console";

const FORMAT_TOKEN = /%[sdifoOjc%]/g;

const VARIABLE_PARTS: readonly [RegExp, string][] = [
  [/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "<email>"],
  [
    /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
    "<id>",
  ],
  [/\d+/g, "<n>"],
];

function describeArgument(value: unknown): string | null {
  if (value === null || typeof value !== "object") return String(value);
  const { message } = value as { message?: unknown };
  return typeof message === "string" ? message : null;
}

export function consoleMessage(args: readonly unknown[]): string {
  if (args.length === 0) return "";
  const [first, ...rest] = args;
  let head = describeArgument(first);
  let tail = rest;
  if (typeof first === "string" && rest.length > 0) {
    let used = 0;
    head = first.replace(FORMAT_TOKEN, (token) => {
      if (token === "%%") return "%";
      if (used >= rest.length) return token;
      const value = rest[used++];
      return token === "%c" ? "" : (describeArgument(value) ?? "");
    });
    tail = rest.slice(used);
  }
  return [head, ...tail.map(describeArgument)]
    .filter((part): part is string => part !== null && part !== "")
    .join(" ");
}

export function messageFingerprint(message: string): string {
  return VARIABLE_PARTS.reduce(
    (text, [pattern, placeholder]) => text.replace(pattern, placeholder),
    message,
  );
}

export function titleConsoleEvent<T extends Event>(event: T): T {
  const exception = event.exception?.values?.[0];
  if (
    !exception ||
    exception.type ||
    exception.mechanism?.type !== CONSOLE_MECHANISM
  ) {
    return event;
  }
  const args = event.extra?.arguments;
  const message = Array.isArray(args)
    ? consoleMessage(args)
    : (exception.value ?? event.message ?? "");
  exception.type = CONSOLE_ERROR_TYPE;
  exception.value = message;
  event.message = message;
  event.fingerprint = ["console", messageFingerprint(message)];
  return event;
}
