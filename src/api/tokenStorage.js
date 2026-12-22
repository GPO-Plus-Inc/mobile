import * as SecureStore from "expo-secure-store";
import { getApiEnvironment, tokenKeySuffix } from "./environments";

// Security vc19 M-1: monotonic session generation. Incremented on every session boundary (token wipe:
// sign-out, forced sign-out, account deletion; and sign-in) so work started under an earlier session
// (an in-flight /v1/me at startup) can detect that the session ended or changed before it writes back.
let sessionGeneration = 0;
export function getSessionGeneration() {
  return sessionGeneration;
}
export function bumpSessionGeneration() {
  sessionGeneration += 1;
  return sessionGeneration;
}

const ACCESS_KEY = "prism.v1.accessToken";
const REFRESH_KEY = "prism.v1.refreshToken";

export function tokenStorageKeys(env = getApiEnvironment()) {
  const suffix = tokenKeySuffix(env);
  return {
    accessKey: `${ACCESS_KEY}${suffix}`,
    refreshKey: `${REFRESH_KEY}${suffix}`,
  };
}

// Every SecureStore key a FULL wipe must delete: the token pair of BOTH named environments
// (production keeps the legacy keys, stage has its suffix; "custom" shares the production keys).
// A new environment or token key is a one-line addition here (or `extraWipeKeys` below), and the
// tests pin the list. A normal sign-out only deletes the active environment's pair.
export const WIPE_KEYS = Object.freeze(
  ["production", "stage"].flatMap((env) => {
    const { accessKey, refreshKey } = tokenStorageKeys(env);
    return [accessKey, refreshKey];
  }),
);

function secureStoreOptions() {
  const accessibility =
    SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY ??
    SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY;
  return accessibility != null ? { keychainAccessible: accessibility } : {};
}

function createSecureStoreAdapter(store = SecureStore, { extraWipeKeys = [] } = {}) {
  const options = secureStoreOptions();
  return {
    async getAccessToken() {
      const { accessKey } = tokenStorageKeys();
      return (await store.getItemAsync(accessKey, options)) || null;
    },
    async getRefreshToken() {
      const { refreshKey } = tokenStorageKeys();
      return (await store.getItemAsync(refreshKey, options)) || null;
    },
    async saveTokenPair({ accessToken, refreshToken }) {
      // Persist the new pair before the caller discards the old values.
      // setItem overwrites in place; write both first, then return.
      if (!accessToken || !refreshToken) {
        throw new Error("Both tokens are required to save a session");
      }
      const { accessKey, refreshKey } = tokenStorageKeys();
      await store.setItemAsync(accessKey, String(accessToken), options);
      await store.setItemAsync(refreshKey, String(refreshToken), options);
    },
    // wipe(): sign-out, deletes the ACTIVE environment's pair (+ extraWipeKeys).
    // wipe({ allEnvironments: true }): full local wipe (account deletion), deletes WIPE_KEYS, i.e.
    // both environments' pairs, so no session of the other environment survives (Security F6).
    async wipe({ allEnvironments = false } = {}) {
      // M-1: bump first, synchronously, before any delete awaits.
      bumpSessionGeneration();
      // Delete each key independently (QA F3): a failure on the access token
      // must not leave the refresh token behind. Rethrow the first error after
      // every key has been attempted.
      let firstError;
      const { accessKey, refreshKey } = tokenStorageKeys();
      const keys = new Set([
        accessKey,
        refreshKey,
        ...(allEnvironments ? WIPE_KEYS : []),
        ...extraWipeKeys,
      ]);
      for (const key of keys) {
        try {
          await store.deleteItemAsync(key, options);
        } catch (error) {
          if (!firstError) firstError = error;
        }
      }
      // vc19: the cached startup profile goes with the tokens (sign-out, forced sign-out, deletion).
      // Best-effort; only for the real SecureStore (tests may inject a fake store).
      if (store === SecureStore) {
        try {
          const { clearCachedProfile } = require("./profileCache");
          await clearCachedProfile({ allEnvironments });
        } catch {
          // best-effort
        }
      }
      if (firstError) throw firstError;
    },
    async hasRefreshToken() {
      const { refreshKey } = tokenStorageKeys();
      const token = await store.getItemAsync(refreshKey, options);
      return Boolean(token);
    },
  };
}

export const tokenStorage = createSecureStoreAdapter();
export { createSecureStoreAdapter, ACCESS_KEY, REFRESH_KEY };
