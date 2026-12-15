import { PLATFORM_IP_HEADER } from "@/lib/http/request-ip";
import { POSTHOG_API_ORIGIN, POSTHOG_ASSET_ORIGIN, RELAY_PATH } from "./hosts";

const ASSET_PREFIXES = ["/static/", "/array/"];

const FORWARDED_HEADERS = ["content-type", "content-encoding", "user-agent"];

const DROPPED_RESPONSE_HEADERS = [
  "content-encoding",
  "content-length",
  "set-cookie",
];

export function relayTarget(url: URL): URL | null {
  if (!url.pathname.startsWith(`${RELAY_PATH}/`)) return null;
  const path = url.pathname.slice(RELAY_PATH.length);
  const origin = ASSET_PREFIXES.some((prefix) => path.startsWith(prefix))
    ? POSTHOG_ASSET_ORIGIN
    : POSTHOG_API_ORIGIN;
  return new URL(`${path}${url.search}`, origin);
}

function upstreamHeaders(request: Request): Headers {
  const headers = new Headers();
  request.headers.forEach((value, name) => {
    if (FORWARDED_HEADERS.includes(name) || name.startsWith("posthog-")) {
      headers.set(name, value);
    }
  });
  const ip = request.headers.get(PLATFORM_IP_HEADER)?.trim();
  if (ip) headers.set("x-forwarded-for", ip);
  return headers;
}

function relayedResponse(upstream: Response): Response {
  const headers = new Headers(upstream.headers);
  for (const name of DROPPED_RESPONSE_HEADERS) headers.delete(name);
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers,
  });
}

export async function relayToPostHog(request: Request): Promise<Response> {
  const target = relayTarget(new URL(request.url));
  if (!target) return new Response(null, { status: 404 });
  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  try {
    const upstream = await fetch(target, {
      method: request.method,
      headers: upstreamHeaders(request),
      body: hasBody ? await request.arrayBuffer() : undefined,
      redirect: "manual",
    });
    return relayedResponse(upstream);
  } catch {
    return new Response(null, { status: 502 });
  }
}
