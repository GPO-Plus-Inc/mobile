import { useSyncExternalStore } from "react";
import { getNetworkState, onNetworkChange } from "@/utils/networkState";

// -> { online: true | false | null, changedAt }. Re-renders when reachability flips.
export function useNetworkState() {
  return useSyncExternalStore(
    (cb) => onNetworkChange(() => cb()),
    getNetworkState,
    getNetworkState,
  );
}

// true while the API is known to be unreachable.
export function useIsOffline() {
  return useNetworkState().online === false;
}
