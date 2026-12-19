// Optional Customer Review on the customer signature step (SPEC.md, service report redesign,
// approved Dec 19, 2026). Contract for POST /v1/jobs/:jobId/signatures:
//  - customerRating: optional integer 1..5; omitted when the customer skips the rating.
//  - customerFeedback: optional trimmed string, max 2000 chars; omitted when empty.
// Both are fully backwards compatible when omitted. Anything out of range or blank is dropped
// here so the app never sends an out-of-range rating or whitespace-only feedback.

export const CUSTOMER_RATING_MIN = 1;
export const CUSTOMER_RATING_MAX = 5;
export const CUSTOMER_FEEDBACK_MAX_LENGTH = 2000;
export const CUSTOMER_RATING_VALUES = [1, 2, 3, 4, 5];

// Integer 1..5 or null. Numeric strings ("4") are accepted only when they are exactly an integer.
export function normalizeCustomerRating(value) {
  let n = value;
  if (typeof n === "string" && /^[1-5]$/.test(n.trim())) n = Number(n.trim());
  if (typeof n !== "number" || !Number.isInteger(n)) return null;
  return n >= CUSTOMER_RATING_MIN && n <= CUSTOMER_RATING_MAX ? n : null;
}

// Trimmed feedback, capped at 2000 characters, or null when blank / not text.
export function normalizeCustomerFeedback(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.length > CUSTOMER_FEEDBACK_MAX_LENGTH
    ? trimmed.slice(0, CUSTOMER_FEEDBACK_MAX_LENGTH).trim()
    : trimmed;
}

// The optional review keys to merge into a signature payload / queued item. Skipped fields are
// left out entirely (never sent as null, empty, or out of range).
export function customerReviewFields(review) {
  const out = {};
  if (!review || typeof review !== "object") return out;
  const rating = normalizeCustomerRating(review.customerRating);
  const feedback = normalizeCustomerFeedback(review.customerFeedback);
  if (rating !== null) out.customerRating = rating;
  if (feedback !== null) out.customerFeedback = feedback;
  return out;
}

// Star tap: tapping the star that is already selected clears the rating (stays optional).
export function toggleCustomerRating(current, tapped) {
  const next = normalizeCustomerRating(tapped);
  if (next === null) return normalizeCustomerRating(current);
  return normalizeCustomerRating(current) === next ? null : next;
}

// Display helper for a saved signature / job record. The API may echo camelCase (request
// contract) or snake_case; either is read. Returns { rating, feedback } with nulls when absent.
export function readCustomerReview(record) {
  if (!record || typeof record !== "object") return { rating: null, feedback: null };
  return {
    rating: normalizeCustomerRating(record.customerRating ?? record.customer_rating),
    feedback: normalizeCustomerFeedback(record.customerFeedback ?? record.customer_feedback),
  };
}
