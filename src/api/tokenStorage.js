import * as SecureStore from "expo-secure-store";

const ACCESS_KEY = "prism.v1.accessToken";
const REFRESH_KEY = "prism.v1.refreshToken";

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
      return (await store.getItemAsync(ACCESS_KEY, options)) || null;
    },
    async getRefreshToken() {
      return (await store.getItemAsync(REFRESH_KEY, options)) || null;
    },
    async saveTokenPair({ accessToken, refreshToken }) {
      // Persist the new pair before the caller discards the old values.
      // setItem overwrites in place; write both first, then return.
      if (!accessToken || !refreshToken) {
        throw new Error("Both tokens are required to save a session");
      }
      await store.setItemAsync(ACCESS_KEY, String(accessToken), options);
      await store.setItemAsync(REFRESH_KEY, String(refreshToken), options);
    },
    async wipe() {
      await store.deleteItemAsync(ACCESS_KEY, options);
      await store.deleteItemAsync(REFRESH_KEY, options);
    },
    async hasRefreshToken() {
      const token = await store.getItemAsync(REFRESH_KEY, options);
      return Boolean(token);
    },
  };
}

export const tokenStorage = createSecureStoreAdapter();
export { createSecureStoreAdapter, ACCESS_KEY, REFRESH_KEY };
