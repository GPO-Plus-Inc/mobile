// QA #38 C1: rolling send budget for POST /v1/location-batches.
//
// The API allows 60 batches per 15 minutes per signed-in user, and every attempt counts (a 429 or a
// 5xx too). MAX_SENDS_PER_RUN (20) only bounds one wake, so six wakes a minute apart drained a full
// backlog with 120 requests in about 6 minutes. This module keeps, per owner, the times of the
// requests this device made in the last 15 minutes, in AsyncStorage, so it survives the headless
// background task (its own JS run) and an app restart. A send is allowed only while fewer than
// LOCATION_SEND_BUDGET requests are in the window.
//
// LOCATION_SEND_BUDGET 45: 15 under the API's 60. The margin covers what this device cannot see: a
// second device signed in as the same user, a lost or corrupt record, and small clock steps.
// Foreground sampling while the app is open is one request per 30 s (High) = 30 per 15 min, so 15
// requests per 15 min stay for draining a backlog (about 120 one-point batches in 2 h).
//
// A 429 with Retry-After pauses every send of that owner until then, without dropping anything.
// Only owner ids, an origin and timestamps are stored: no coordinates, no tokens, no names.
import { ownerFromProfile } from "@/api/offlineQueue";
import { parseRetryAfter } from "@/api/v1";

export const LOCATION_SEND_BUDGET_KEY = "locationSendBudget:v1";
export const LOCATION_SEND_WINDOW_MS = 15 * 60 * 1000;
export const LOCATION_SEND_BUDGET = 45;
// A Retry-After longer than this is capped (a broken header must not pause sending for days).
export const MAX_RETRY_AFTER_MS = 60 * 60 * 1000;

function defaultStorage() {
  const mod = require("@react-native-async-storage/async-storage");
  return mod.default || mod;
}

// Same owner identity as the batch buffer: user, org and API origin.
export function budgetOwnerKey(owner) {
  const o = ownerFromProfile(owner);
  if (!o) return null;
  return JSON.stringify([o.user_id, o.org_id ?? null, o.origin ?? null]);
}

// { [ownerKey]: { sends: number[], pausedUntil: number } }. Unreadable -> {} (fails open to the
// per-wake cap and the 429 pause, which still bound the requests).
async function loadAll(storage) {
  try {
    const raw = await storage.getItem(LOCATION_SEND_BUDGET_KEY);
    const v = raw ? JSON.parse(raw) : {};
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

async function saveAll(all, storage) {
  try {
    if (Object.keys(all).length === 0) await storage.removeItem(LOCATION_SEND_BUDGET_KEY);
    else await storage.setItem(LOCATION_SEND_BUDGET_KEY, JSON.stringify(all));
  } catch {
    // best effort
  }
}

// Drop sends older than the window and owners
// with nothing left, so the record stays small.
function prune(all, t) {
  const out = {};
  for (const [k, e] of Object.entries(all)) {
    // A send stamped in the future (the clock went back) still counts: it only delays the next send.
    const sends = (Array.isArray(e?.sends) ? e.sends : []).filter(
      (s) => Number.isFinite(s) && s > t - LOCATION_SEND_WINDOW_MS,
    );
    // Same for a pause: a clock that went back keeps the pause (bounded by the Retry-After cap).
    const pausedUntil =
      Number.isFinite(e?.pausedUntil) && e.pausedUntil > t && e.pausedUntil <= t + MAX_RETRY_AFTER_MS
        ? e.pausedUntil
        : 0;
    if (sends.length > 0 || pausedUntil > 0) out[k] = { sends, pausedUntil };
  }
  return out;
}

/**
 * Reserve one request for `owner` at time `t` if the rolling budget and the 429 pause allow it.
 * The reservation is saved BEFORE the request goes out, so a kill mid-request still counts it.
 * -> { allowed: true } | { allowed: false, until } (until = when the next request may go out)
 * No owner: allowed (an ownerless send is never stored and cannot be tracked per owner).
 */
const never = () => false;

export async function reserveLocationSend(owner, t, storage = defaultStorage(), stale = never) {
  const key = budgetOwnerKey(owner);
  if (!key) return { allowed: true };
  const all = prune(await loadAll(storage), t);
  const e = all[key] || { sends: [], pausedUntil: 0 };
  if (e.pausedUntil > t) return { allowed: false, until: e.pausedUntil, reason: "retry_after" };
  if (e.sends.length >= LOCATION_SEND_BUDGET) {
    const oldest = Math.min(...e.sends);
    return { allowed: false, until: oldest + LOCATION_SEND_WINDOW_MS, reason: "budget" };
  }
  all[key] = { sends: [...e.sends, t], pausedUntil: e.pausedUntil };
  // fix2 guard: a sign-out or wipe during the read means nothing is written back.
  if (stale()) return { allowed: false, reason: "stale" };
  await saveAll(all, storage);
  return { allowed: true };
}

/** Pause every send of `owner` until `until` (keeps a later existing pause). */
export async function pauseLocationSends(owner, until, storage = defaultStorage(), stale = never) {
  const key = budgetOwnerKey(owner);
  if (!key || !Number.isFinite(until)) return;
  const all = await loadAll(storage);
  const e = all[key] || { sends: [], pausedUntil: 0 };
  all[key] = { sends: Array.isArray(e.sends) ? e.sends : [], pausedUntil: Math.max(e.pausedUntil || 0, until) };
  if (stale()) return;
  await saveAll(all, storage);
}

// Retry-After on a 429 answer, in ms, or null. v1 results carry `retryAfter` in seconds (number or
// HTTP-date already converted); a raw header value (seconds or HTTP-date) is read too.
export function retryAfterMsOf(res, t) {
  if (res?.status !== 429) return null;
  let secs = null;
  if (typeof res.retryAfter === "number" && Number.isFinite(res.retryAfter)) secs = Math.max(0, res.retryAfter);
  else if (typeof res.retryAfter === "string") secs = parseRetryAfter(res.retryAfter, t);
  if (secs == null) {
    const h = res.headers;
    const raw = typeof h?.get === "function" ? h.get("Retry-After") : h?.["retry-after"] ?? h?.["Retry-After"];
    secs = parseRetryAfter(raw, t);
  }
  if (secs == null) return null;
  return Math.min(secs * 1000, MAX_RETRY_AFTER_MS);
}
