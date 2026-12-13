// Secure random source shared by every Idempotency-Key in the app (clock, lunch/break, account deletion,
// auth refresh/logout). Moved out of api/v1.js so api/client.js can use it without an import cycle.
// Order: globalThis.crypto (when present), then expo-crypto's native CSPRNG (required lazily). Never Math.random.
// No source: throws CsprngUnavailableError (code CSPRNG_UNAVAILABLE); each caller decides how to fail.
// UUID v4 from a secure source (used for clock, lunch/break and account-deletion keys).
function uuidFromGetRandomValues(cryptoObj) {
  if (typeof cryptoObj?.getRandomValues !== "function") return null;
  const bytes = new Uint8Array(16);
  cryptoObj.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// Security #54 L-1: Hermes may ship without crypto.getRandomValues / randomUUID. Order: globalThis.crypto
// (when present), then expo-crypto's native CSPRNG. Never Math.random. expo-crypto is required lazily so a
// build or test without its native module fails closed here (CSPRNG_UNAVAILABLE) instead of at import.
export const CSPRNG_UNAVAILABLE = "CSPRNG_UNAVAILABLE";
export class CsprngUnavailableError extends Error {
  constructor() {
    super("CSPRNG unavailable");
    this.name = "CsprngUnavailableError";
    this.code = CSPRNG_UNAVAILABLE;
  }
}
function loadExpoCrypto() {
  try {
    return require("expo-crypto");
  } catch {
    return null;
  }
}
function uuidFrom(source) {
  try {
    if (typeof source?.randomUUID === "function") {
      const id = source.randomUUID();
      if (typeof id === "string" && id.length >= 32) return id;
    }
  } catch {
    // fall through to getRandomValues
  }
  try {
    return uuidFromGetRandomValues(source);
  } catch {
    return null;
  }
}

export function newDeletionIdempotencyKey() {
  const fromGlobal = uuidFrom(globalThis.crypto);
  if (fromGlobal) return fromGlobal;
  const fromExpo = uuidFrom(loadExpoCrypto());
  if (fromExpo) return fromExpo;
  throw new CsprngUnavailableError();
}


// n secure random bytes (global crypto first, then expo-crypto). Throws CsprngUnavailableError when neither works.
export function secureRandomBytes(n) {
  for (const source of [globalThis.crypto, loadExpoCrypto()]) {
    try {
      if (typeof source?.getRandomValues === "function") {
        const bytes = new Uint8Array(n);
        source.getRandomValues(bytes);
        return bytes;
      }
    } catch {
      // try the next source
    }
  }
  throw new CsprngUnavailableError();
}
