import * as SecureStore from "expo-secure-store";
import { getApiEnvironment, tokenKeySuffix } from "./environments";

const ACCESS_KEY = "prism.v1.accessToken";
const REFRESH_KEY = "prism.v1.refreshToken";

export function tokenStorageKeys(env = getApiEnvironment()) {
  const suffix = tokenKeySuffix(env);
  return {
    accessKey: `${ACCESS_KEY}${suffix}`,
    refreshKey: `${REFRESH_KEY}${suffix}`,
  };
}

function secureStoreOptions() {
  const accessibility =
    SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY ??
    SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY;
  return accessibility != null ? { keychainAccessible: accessibility } : {};
}

function createSecureStoreAdapter(store = SecureStore) {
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
    async wipe() {
      // Delete each key independently (QA F3): a failure on the access token
      // must not leave the refresh token behind. Rethrow the first error after
      // both have been attempted.
      let firstError;
      const { accessKey, refreshKey } = tokenStorageKeys();
      for (const key of [accessKey, refreshKey]) {
        try {
          await store.deleteItemAsync(key, options);
        } catch (error) {
          if (!firstError) firstError = error;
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
