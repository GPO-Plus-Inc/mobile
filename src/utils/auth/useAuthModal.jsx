import { router } from "expo-router";
import { useCallback } from "react";
import { useAuthModal as useAuthModalStore } from "./store";

/**
 * The WebView sign-in modal is retired. Sign-in is a native screen at /sign-in.
 * AuthModal remains so root layout can keep rendering it without a WebView.
 */
export const AuthModal = () => null;

export const useAuthModal = () => {
  const { isOpen, close, open: openStore, mode } = useAuthModalStore();

  const open = useCallback(
    (options) => {
      openStore(options);
      router.push("/sign-in");
    },
    [openStore],
  );

  return { isOpen, close, open, mode };
};

export default useAuthModal;
