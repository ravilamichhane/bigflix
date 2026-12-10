import { toBinary } from "@bufbuild/protobuf";
import { Code, ConnectError, createClient, type Interceptor } from "@connectrpc/connect";
import { createConnectTransport } from "@connectrpc/connect-web";
import { BigflixService } from "./gen/bigflix/v1/bigflix_pb";

const TOKEN_KEY = "bigflix_token";

let unauthorizedListener: (() => void) | null = null;

export function onUnauthorized(listener: (() => void) | null) {
  unauthorizedListener = listener;
}

export function getToken(): string {
  try {
    return localStorage.getItem(TOKEN_KEY) || "";
  } catch {
    return "";
  }
}

export function setToken(token: string) {
  const clean = token.trim();
  try {
    if (clean) {
      localStorage.setItem(TOKEN_KEY, clean);
      document.cookie = `bigflix_token=${encodeURIComponent(clean)}; path=/; SameSite=Strict`;
    } else {
      localStorage.removeItem(TOKEN_KEY);
      document.cookie = "bigflix_token=; path=/; Max-Age=0; SameSite=Strict";
    }
  } catch {
    // Ignore storage errors in restricted contexts.
  }
}

export function mediaUrl(path: string): string {
  const token = getToken();
  if (!token) return path;
  const sep = path.includes("?") ? "&" : "?";
  return `${path}${sep}token=${encodeURIComponent(token)}`;
}

const authInterceptor: Interceptor = (next) => async (req) => {
  const token = getToken();
  if (token) {
    req.header.set("Authorization", `Bearer ${token}`);
  }
  try {
    return await next(req);
  } catch (err) {
    if (err instanceof ConnectError && err.code === Code.Unauthenticated) {
      setToken("");
      unauthorizedListener?.();
    }
    throw err;
  }
};

// Catalog listings are read-only and already cached for 15-60 minutes on the
// server, so the browser keeps them briefly too. Going back from a title to the
// grid, or flipping between tabs and pages already seen, then renders at once
// instead of waiting on another round trip. Identical requests that are in
// flight at the same time share one call.
const CACHED_METHODS = new Set(["BrowseCatalog"]);
const RESPONSE_TTL_MS = 2 * 60 * 1000;
const RESPONSE_CACHE_MAX = 60;
const responseCache = new Map<string, { at: number; res: Promise<unknown> }>();

const cacheInterceptor: Interceptor = (next) => async (req) => {
  if (req.stream || !CACHED_METHODS.has(req.method.name)) {
    // Any settings change (e.g. a new TMDB token) may change what feeds return.
    if (/^(Save|UpdateAuthToken)/.test(req.method.name)) responseCache.clear();
    return next(req);
  }
  let key: string;
  try {
    key = req.method.name + ":" + toBinary(req.method.input, req.message).join(",");
  } catch {
    return next(req);
  }
  const now = Date.now();
  const hit = responseCache.get(key);
  if (hit && now - hit.at < RESPONSE_TTL_MS) {
    return hit.res as ReturnType<typeof next>;
  }
  const res = next(req);
  responseCache.set(key, { at: now, res });
  res.catch(() => {
    if (responseCache.get(key)?.res === res) responseCache.delete(key);
  });
  if (responseCache.size > RESPONSE_CACHE_MAX) {
    const oldest = responseCache.keys().next().value;
    if (oldest !== undefined) responseCache.delete(oldest);
  }
  return res;
};

/** Drops cached catalog responses, e.g. after settings that change feeds. */
export function clearResponseCache() {
  responseCache.clear();
}

const transport = createConnectTransport({
  baseUrl: window.location.origin,
  interceptors: [authInterceptor, cacheInterceptor],
});

export const client = createClient(BigflixService, transport);

export function formatBytes(n: bigint | number): string {
  const num = Number(n);
  if (!Number.isFinite(num) || num <= 0) return "0.0 MB";
  return num >= 1e9 ? (num / 1e9).toFixed(2) + " GB" : (num / 1e6).toFixed(1) + " MB";
}

export function formatTime(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function errMessage(err: unknown): string {
  if (err instanceof ConnectError) {
    return err.rawMessage || err.message;
  }
  if (err instanceof Error) return err.message;
  return String(err);
}
