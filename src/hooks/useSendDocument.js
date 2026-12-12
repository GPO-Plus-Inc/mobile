import { useCallback, useEffect, useRef, useState } from "react";
import { v1 } from "@/api/v1";
import { newIdempotencyKey } from "@/api/client";
import {
  RECIPIENT_CUSTOMER,
  SEND_DOCUMENT_MESSAGES,
  buildSendDocumentRequest,
  describeSendDocumentFailure,
  nextSendAttempt,
  recipientChoicesFor,
} from "@/utils/sendDocument";

// State machine for emailing a completed job's service report (POST /v1/send-document).
//   status: "idle" | "sending" | "sent" | "error"
// Guards:
//  - double send: a ref flips synchronously on the first call, so a second tap in the same frame (before
//    React re-renders the disabled button) returns without a request; after success, send() is a no-op
//    until reset().
//  - one Idempotency-Key per logical send. After a failure that may have gone through (timeout, 5xx, 502,
//    409 in progress) the retry reuses the key; any other change gets a fresh one.
//  - a role without sendDocumentCustomAddress is clamped to the customer on file here and in
//    buildSendDocumentRequest, so a technician can never send "to".
//  - online only: nothing is queued, the customer is emailed only on a 2xx answer.
// Is a request with this signature refused by the current block? (pure, exported for tests)
export function isBlocked(block, signature, nowMs) {
  if (!block) return false;
  if (block.until && nowMs >= block.until) return false;
  if (block.scope === "all") return true;
  return signature !== null && signature === block.signature;
}

export function useSendDocument({ jobId, caps, isOnline = true, api = v1, makeKey = newIdempotencyKey, now = Date.now } = {}) {
  const [mode, setModeState] = useState(RECIPIENT_CUSTOMER);
  const [address, setAddressState] = useState("");
  const [status, setStatus] = useState("idle");
  const [message, setMessage] = useState("");
  // The API said this customer has no address on file (400 no_recipient). Sending to the customer again would get
  // the same 400, so the dialog disables Send for "Customer on file" until reopened. Office roles can still pick
  // "Another address".
  const [noRecipientOnFile, setNoRecipientOnFile] = useState(false);
  // QA L-1: { scope: "request" | "all", signature, until } after a non-retryable answer (404, 403, 409, 429,
  // 400 no_recipient). Send is refused while it applies; see describeSendDocumentFailure for the scopes.
  const [block, setBlock] = useState(null);
  const [, setTick] = useState(0);
  const inFlight = useRef(false);
  const sent = useRef(false);
  const attempt = useRef(null);
  const choices = recipientChoicesFor(caps);

  const setMode = useCallback(
    (next) => {
      if (inFlight.current) return;
      setModeState(choices.includes(next) ? next : RECIPIENT_CUSTOMER);
      if (status === "error") { setStatus("idle"); setMessage(""); }
    },
    [choices, status],
  );
  const setAddress = useCallback(
    (value) => {
      if (inFlight.current) return;
      setAddressState(typeof value === "string" ? value : "");
      if (status === "error") { setStatus("idle"); setMessage(""); }
    },
    [status],
  );

  const reset = useCallback(() => {
    if (inFlight.current) return;
    sent.current = false;
    attempt.current = null;
    setModeState(RECIPIENT_CUSTOMER);
    setAddressState("");
    setStatus("idle");
    setMessage("");
    setNoRecipientOnFile(false);
    setBlock(null);
  }, []);

  // 429 with Retry-After: re-render when the wait is over so Send comes back by itself.
  useEffect(() => {
    if (!block || !block.until) return undefined;
    const ms = Math.max(0, block.until - now());
    const t = setTimeout(() => setTick((n) => n + 1), ms + 50);
    return () => clearTimeout(t);
  }, [block, now]);

  const current = buildSendDocumentRequest({ jobId, mode, address, caps });
  const blocked = isBlocked(block, current.ok ? current.signature : null, now());

  const send = useCallback(async () => {
    if (inFlight.current || sent.current) return { ok: false, skipped: true };
    if (!isOnline) {
      setStatus("error");
      setMessage(SEND_DOCUMENT_MESSAGES.offline);
      return { ok: false, offline: true };
    }
    if (noRecipientOnFile && mode === RECIPIENT_CUSTOMER) {
      setStatus("error");
      setMessage(SEND_DOCUMENT_MESSAGES.noRecipientOnFile);
      return { ok: false, noRecipientOnFile: true };
    }
    const req = buildSendDocumentRequest({ jobId, mode, address, caps });
    if (req.ok && isBlocked(block, req.signature, now())) return { ok: false, blocked: true };
    if (!req.ok) {
      setStatus("error");
      setMessage(SEND_DOCUMENT_MESSAGES[req.error] || SEND_DOCUMENT_MESSAGES.server);
      return { ok: false, error: req.error };
    }
    inFlight.current = true;
    setStatus("sending");
    setMessage("");
    attempt.current = nextSendAttempt(attempt.current, req.signature, makeKey);
    let result;
    try {
      result = await api.sendDocument(req.body, { idempotencyKey: attempt.current.key });
    } catch {
      result = { ok: false, status: 0, data: {} }; // timeout / network loss: the email may or may not have gone out
    }
    try {
      if (result && result.ok && result.data?.success !== false) {
        sent.current = true;
        attempt.current = null;
        setStatus("sent");
        setMessage(mode === RECIPIENT_CUSTOMER ? SEND_DOCUMENT_MESSAGES.successCustomer : SEND_DOCUMENT_MESSAGES.success);
        return { ok: true };
      }
      const failure = describeSendDocumentFailure(result);
      attempt.current = { ...attempt.current, keep: failure.sameKey };
      if (failure.noRecipientOnFile) setNoRecipientOnFile(true);
      if (failure.block) {
        setBlock({
          scope: failure.block,
          signature: req.signature,
          until: failure.retryAfter ? now() + failure.retryAfter * 1000 : null,
        });
      }
      if (failure.recipientNotAllowed) {
        setModeState(RECIPIENT_CUSTOMER);
        setAddressState("");
      }
      setStatus("error");
      setMessage(failure.message);
      return { ok: false, retryable: failure.retryable };
    } finally {
      inFlight.current = false;
    }
  }, [address, api, block, caps, isOnline, jobId, makeKey, mode, noRecipientOnFile, now]);

  return { mode, setMode, address, setAddress, status, message, send, reset, choices, noRecipientOnFile, blocked, sending: status === "sending", sent: status === "sent" };
}
