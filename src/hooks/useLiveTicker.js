// vc16: 1-second local clock for the Home clock-in / clock-out counters. Ticks only while the screen
// is focused and the app is in the foreground; stops on blur / background and re-syncs immediately
// (fresh Date.now()) when the screen is focused or the app returns to the foreground. The interval
// and the AppState / navigation listeners are always cleaned up.
//
// Screen focus is read from React Navigation's NavigationContext directly (not useFocusEffect), so a
// tree rendered without a navigator (tests) simply counts as focused instead of throwing.
import { useContext, useEffect, useState } from "react";
import { AppState } from "react-native";
import { NavigationContext } from "@react-navigation/core";

export const LIVE_TICK_MS = 1000;

export function isPausedState(state) {
  return state === "background" || state === "inactive";
}

export function useLiveTicker({ enabled = true } = {}) {
  const navigation = useContext(NavigationContext);
  const [now, setNow] = useState(() => Date.now());
  const [focused, setFocused] = useState(() =>
    navigation && typeof navigation.isFocused === "function" ? navigation.isFocused() : true,
  );
  // Only an explicit background / inactive state pauses the ticker (unknown states count as active).
  const [appActive, setAppActive] = useState(() => !isPausedState(AppState.currentState));

  useEffect(() => {
    if (!navigation || typeof navigation.addListener !== "function") return undefined;
    if (typeof navigation.isFocused === "function") setFocused(navigation.isFocused());
    const unsubFocus = navigation.addListener("focus", () => {
      setFocused(true);
      setNow(Date.now());
    });
    const unsubBlur = navigation.addListener("blur", () => setFocused(false));
    return () => {
      if (typeof unsubFocus === "function") unsubFocus();
      if (typeof unsubBlur === "function") unsubBlur();
    };
  }, [navigation]);

  useEffect(() => {
    const sub = AppState.addEventListener?.("change", (next) => {
      const active = !isPausedState(next);
      setAppActive(active);
      if (active) setNow(Date.now());
    });
    return () => {
      sub?.remove?.();
    };
  }, []);

  const running = enabled && focused && appActive;

  useEffect(() => {
    if (!running) return undefined;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), LIVE_TICK_MS);
    return () => clearInterval(id);
  }, [running]);

  return { now, running };
}

export default useLiveTicker;
