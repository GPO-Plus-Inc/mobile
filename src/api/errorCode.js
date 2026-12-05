// The machine-readable error code of an API answer, whatever the body shape.
// The v1 envelope is { success: false, error: { code, message } }; normalizeError hoists
// error.code to data.errorCode. A body may also carry a top-level `code` (for example
// { code: "JOB_CLOSED", message }), so read both, plus a nested error.code if it was not hoisted.
// Accepts a result ({ data }) or a data object. Returns a string or undefined.
export function errorCodeOf(resultOrData) {
  if (!resultOrData || typeof resultOrData !== "object") return undefined;
  const data =
    resultOrData.data !== undefined && (resultOrData.status !== undefined || resultOrData.ok !== undefined)
      ? resultOrData.data
      : resultOrData;
  if (!data || typeof data !== "object") return undefined;
  const nested = data.error && typeof data.error === "object" ? data.error.code : undefined;
  const code = data.errorCode ?? data.code ?? nested;
  return typeof code === "string" && code !== "" ? code : undefined;
}
