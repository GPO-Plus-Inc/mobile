// vc19 startup hang fix: token-free cache of the last verified /v1/me profile, used ONLY to let
// startup finish early when the network stalls (see useAuth.initiate). It never holds tokens.
//
// Isolation rules:
// - Stored in SecureStore (same protection as the session) under a key suffixed per API environment,
//   and the record also carries the API origin it came from, so a stage profile is never read in
//   production (or on another origin) and vice versa.
// - Deleted on every session wipe (normal sign-out, forced sign-out, account deletion), see
//   tokenStorage.wipe().
// - Only a profile whose role passes isStaffRole is ever written or returned.
// - Security vc19 M-1 / L-1: the record is bound to the session that verified it. It stores a
//   non-reversible binding tag (a pure-JS 128-bit hash of the refresh token, or of the JWT "sub"
//   when the tokens carry one) and is returned only when the CURRENT session produces the same tag.
//   A record left behind by another user (failed delete, race, crash) is rejected and deleted.
import * as SecureStore from "expo-secure-store";
import { getApiEnvironment, tokenKeySuffix } from "./environments";

const PROFILE_KEY = "prism.v1.cachedProfile";

export function cachedProfileKey(env = getApiEnvironment()) {
  return PROFILE_KEY + tokenKeySuffix(env);
}

// Both environments' cache keys, deleted by a full wipe (account deletion). Deliberately NOT part of
// tokenStorage.WIPE_KEYS, which is pinned by tests to the token pairs.
export const CACHED_PROFILE_WIPE_KEYS = Object.freeze(
  ["production", "stage"].map((env) => cachedProfileKey(env)),
);

function options() {
  const accessibility =
    SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY ?? SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY;
  return accessibility != null ? { keychainAccessible: accessibility } : {};
}

function pickProfile(profile) {
  if (!profile || typeof profile !== "object") return null;
  return {
    id: profile.id != null ? String(profile.id) : null,
    name: profile.name != null ? String(profile.name) : null,
    role: profile.role != null ? String(profile.role) : null,
    organizationId: profile.organizationId != null ? String(profile.organizationId) : null,
    permissions: Array.isArray(profile.permissions) ? profile.permissions : [],
  };
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function decodeJwtPayload(token) {
  try {
    if (typeof token !== "string") return null;
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const clean = parts[1].replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
    if (!/^[A-Za-z0-9+/]*$/.test(clean) || clean.length % 4 === 1) return null;
    const bytes = [];
    let buffer = 0;
    let bits = 0;
    for (const ch of clean) {
      buffer = (buffer << 6) | B64.indexOf(ch);
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        bytes.push((buffer >> bits) & 0xff);
      }
    }
    const payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(bytes)));
    return payload && typeof payload === "object" ? payload : null;
  } catch {
    return null;
  }
}

// Non-reversible 128-bit tag (four salted FNV-1a 32-bit lanes) over a UTF-8 string. Pure JS, no
// native module. Used only to compare sessions, never as a secret or an authenticator.
function fnvTag(input) {
  const bytes = new TextEncoder().encode(String(input));
  const seeds = [0x811c9dc5, 0x01000193, 0x9e3779b9, 0x7f4a7c15];
  let out = "";
  for (let lane = 0; lane < seeds.length; lane += 1) {
    let h = seeds[lane] >>> 0;
    h = Math.imul(h ^ (lane + 1), 0x01000193) >>> 0;
    for (const b of bytes) {
      h ^= b;
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    h ^= bytes.length;
    h = Math.imul(h, 0x01000193) >>> 0;
    out += h.toString(16).padStart(8, "0");
  }
  return out;
}

// Session binding for the cached profile, derived from the tokens currently in storage.
// - JWT access/refresh token with a "sub": bound to the user ("s:"), so it survives refresh-token
//   rotation and still differs between users.
// - Otherwise (opaque tokens): bound to the refresh token ("r:"). Refresh-token rotation re-binds
//   the record (see rebindCachedProfile), so the same user's cache keeps working.
// Returns null when there is no refresh token (no session, never cache / never read).
export function profileBindingFor({ accessToken, refreshToken } = {}) {
  if (!refreshToken) return null;
  for (const token of [accessToken, refreshToken]) {
    const payload = decodeJwtPayload(token);
    const sub = payload && (payload.sub ?? payload.user_id ?? payload.userId);
    if (sub != null && String(sub) !== "") return "s:" + fnvTag("sub:" + String(sub));
  }
  return "r:" + fnvTag("rt:" + String(refreshToken));
}

// shouldWrite (optional): async guard evaluated right before AND right after the SecureStore write.
// If it returns false before the write, nothing is written; if false after, the write is undone.
export async function saveCachedProfile(profile, origin, { isStaffRole, binding, shouldWrite } = {}) {
  try {
    const picked = pickProfile(profile);
    if (!picked || !origin) return false;
    if (typeof isStaffRole === "function" && !isStaffRole(picked.role)) {
      await clearCachedProfile();
      return false;
    }
    if (typeof binding !== "string" || !binding) return false;
    const guard = typeof shouldWrite === "function" ? shouldWrite : async () => true;
    if (!(await guard())) return false;
    await SecureStore.setItemAsync(
      cachedProfileKey(),
      JSON.stringify({ v: 2, origin: String(origin), binding, profile: picked }),
      options(),
    );
    if (!(await guard())) {
      await clearCachedProfile();
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export async function readCachedProfile(origin, { isStaffRole, binding } = {}) {
  try {
    if (!origin) return null;
    if (typeof binding !== "string" || !binding) return null;
    const raw = await SecureStore.getItemAsync(cachedProfileKey(), options());
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    // v1 records (unbound, written by the first vc19 build) are never trusted.
    if (!parsed || parsed.v !== 2 || parsed.origin !== String(origin)) return null;
    if (typeof parsed.binding !== "string" || parsed.binding !== binding) {
      // Another session's record (shared device): drop it.
      await clearCachedProfile();
      return null;
    }
    const picked = pickProfile(parsed.profile);
    if (!picked || !picked.id) return null;
    if (typeof isStaffRole === "function" && !isStaffRole(picked.role)) return null;
    return picked;
  } catch {
    return null;
  }
}

// After a refresh-token rotation: if the record was bound to the OLD refresh token ("r:"), re-bind it
// to the new session. Records bound to a user ("s:") need no change. A record bound to some other
// refresh token is left alone (it will be rejected on read).
export async function rebindCachedProfile(previousBinding, nextBinding) {
  try {
    if (!previousBinding || !nextBinding || previousBinding === nextBinding) return false;
    if (!previousBinding.startsWith("r:")) return false;
    const raw = await SecureStore.getItemAsync(cachedProfileKey(), options());
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.v !== 2 || parsed.binding !== previousBinding) return false;
    await SecureStore.setItemAsync(
      cachedProfileKey(),
      JSON.stringify({ ...parsed, binding: nextBinding }),
      options(),
    );
    return true;
  } catch {
    return false;
  }
}

export async function clearCachedProfile({ allEnvironments = false } = {}) {
  const keys = new Set([cachedProfileKey(), ...(allEnvironments ? CACHED_PROFILE_WIPE_KEYS : [])]);
  for (const key of keys) {
    try {
      await SecureStore.deleteItemAsync(key, options());
    } catch {
      // best-effort
    }
  }
}
