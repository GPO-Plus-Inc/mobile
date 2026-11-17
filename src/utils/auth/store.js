import { create } from "zustand";

/**
 * Session UI state only. Access and refresh tokens never live here;
 * they are stored only in expo-secure-store via src/api/tokenStorage.
 * `auth` is a token-free stand-in ({ user }) so existing `!!auth` checks keep working.
 */
export const useAuthStore = create((set) => ({
  isReady: false,
  isAuthenticated: false,
  user: null,
  auth: null,
  setReady: (isReady) => set({ isReady }),
  clearAuth: () => set({ isAuthenticated: false, user: null, auth: null }),
  setAuth: (next) => {
    if (!next) {
      set({ isAuthenticated: false, user: null, auth: null });
      return;
    }
    const user = next.user ?? null;
    const isAuthenticated = next.isAuthenticated ?? true;
    set({
      isAuthenticated,
      user,
      auth: isAuthenticated ? { user } : null,
    });
  },
}));

export const useAuthModal = create((set) => ({
  isOpen: false,
  mode: "signin",
  open: (options) => set({ isOpen: true, mode: options?.mode || "signin" }),
  close: () => set({ isOpen: false }),
}));
