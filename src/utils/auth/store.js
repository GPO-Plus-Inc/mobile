import { create } from "zustand";

/**
 * Session UI state only. Access and refresh tokens never live here;
 * they are stored only in expo-secure-store via src/api/tokenStorage.
 * `auth` is a token-free stand-in ({ user }) so existing `!!auth` checks keep working.
 * Feature flags come from GET /v1/bootstrap and are also token-free.
 */
const emptyFlags = {};

export const useAuthStore = create((set) => ({
  isReady: false,
  isAuthenticated: false,
  user: null,
  auth: null,
  featureFlags: emptyFlags,
  setReady: (isReady) => set({ isReady }),
  clearAuth: () =>
    set({
      isAuthenticated: false,
      user: null,
      auth: null,
      featureFlags: emptyFlags,
    }),
  setFeatureFlags: (featureFlags) =>
    set({ featureFlags: featureFlags && typeof featureFlags === "object" ? featureFlags : emptyFlags }),
  setAuth: (next) => {
    if (!next) {
      set({
        isAuthenticated: false,
        user: null,
        auth: null,
        featureFlags: emptyFlags,
      });
      return;
    }
    const user = next.user ?? null;
    const isAuthenticated = next.isAuthenticated ?? true;
    const hasFlags = Object.prototype.hasOwnProperty.call(next, "featureFlags")
      || Object.prototype.hasOwnProperty.call(next, "flags");
    const featureFlags = hasFlags
      ? (next.featureFlags ?? next.flags ?? emptyFlags)
      : undefined;
    set({
      isAuthenticated,
      user,
      auth: isAuthenticated ? { user } : null,
      ...(featureFlags !== undefined ? { featureFlags: featureFlags || emptyFlags } : {}),
      ...(!isAuthenticated ? { featureFlags: emptyFlags } : {}),
    });
  },
}));

export const useAuthModal = create((set) => ({
  isOpen: false,
  mode: "signin",
  open: (options) => set({ isOpen: true, mode: options?.mode || "signin" }),
  close: () => set({ isOpen: false }),
}));
