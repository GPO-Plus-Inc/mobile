// Offline-first (checklist item 64): one shared network state for the whole app.
// JS only, no native module (expo-network / NetInfo are not installed; adding one triggers Gate A).
// Fed by the HEAD /v1/me reachability probe (useOfflineSync) and by any caller that saw a real
// network answer or a network failure. "online" means the PRISM API answered (<500), not just Wi-Fi.
//   online: true | false | null (null = not probed yet; treated as online so the first request runs)
let state = { online: null, changedAt: 0 };
const listeners = new Set();

export function getNetworkState() {
  return state;
}

// true unless a probe or request has positively shown the API unreachable.
export function isProbablyOnline() {
  return state.online !== false;
}

export function setNetworkReachable(reachable, now = Date.now()) {
  const online = reachable === true;
  if (state.online === online) return state;
  const wasOffline = state.online === false;
  state = { online, changedAt: now };
  for (const fn of [...listeners]) {
    try {
      fn(state, { cameOnline: online && wasOffline });
    } catch {
      // a listener must never break the others
    }
  }
  return state;
}

// From an API result or a thrown error: any HTTP answer below 500 proves reachability; status 0 /
// a network error proves the opposite. 5xx says nothing about the device's connection, so it is ignored.
export function reportRequestOutcome(statusOrError) {
  if (typeof statusOrError === "number") {
    if (statusOrError > 0 && statusOrError < 500) setNetworkReachable(true);
    else if (statusOrError === 0) setNetworkReachable(false);
    return;
  }
  if (statusOrError) setNetworkReachable(false);
}

export function onNetworkChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// Test helper.
export function __resetNetworkStateForTests() {
  state = { online: null, changedAt: 0 };
  listeners.clear();
}
