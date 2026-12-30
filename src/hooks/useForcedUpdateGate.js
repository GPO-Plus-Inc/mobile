// Android forced-update gate: check on launch and whenever the app returns to the
// foreground. Fail open. The block lives only in memory for this process and is
// replaced by the next check; it is never written to storage.
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";
import { evaluateForcedUpdate, openPlayStoreUpdate } from "@/utils/forcedUpdate";
import { isAndroid } from "@/utils/appUpdate";

export function useForcedUpdateGate() {
  const android = isAndroid(Platform);
  const [blocked, setBlocked] = useState(false);
  const mounted = useRef(true);
  const seq = useRef(0);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const check = useCallback(async () => {
    if (!android) {
      if (mounted.current) setBlocked(false);
      return { block: false };
    }
    const mySeq = ++seq.current;
    let result;
    try {
      result = await evaluateForcedUpdate({ platform: Platform });
    } catch {
      result = { block: false };
    }
    if (!mounted.current || mySeq !== seq.current) return result;
    // Fresh result replaces any earlier in-memory block. A failed check fails open.
    setBlocked(Boolean(result && result.block));
    return result;
  }, [android]);

  useEffect(() => {
    if (!android) return undefined;
    check();
    let sub = null;
    try {
      sub = AppState.addEventListener?.("change", (next) => {
        if (next === "active") check();
      });
    } catch {
      sub = null;
    }
    return () => {
      try {
        if (sub && typeof sub.remove === "function") sub.remove();
      } catch {
        // ignore
      }
    };
  }, [android, check]);

  const openStore = useCallback(() => openPlayStoreUpdate(), []);

  return { blocked: android && blocked, openStore, check };
}
