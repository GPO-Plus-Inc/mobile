import { apiClient, isAuthRequiredError } from "@/api";

export async function fetchWithAuth(
  input,
  { timeout = 8000, headers = {}, method = "GET", ...init } = {},
) {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await apiClient.request(input, {
      method,
      headers,
      signal: controller.signal,
      ...init,
    });
    const text = await res.text();
    let data;
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { raw: text };
    }
    return { ok: res.ok, status: res.status, data };
  } catch (error) {
    if (isAuthRequiredError(error)) {
      return { ok: false, status: 401, data: { error: "Sign in required" } };
    }
    throw error;
  } finally {
    clearTimeout(id);
  }
}
