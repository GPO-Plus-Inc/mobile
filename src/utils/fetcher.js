import { useAuthStore } from "@/utils/auth/store";

export async function fetchWithAuth(
  input,
  { timeout = 8000, headers = {}, method = "GET", ...init } = {},
) {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeout);
  try {
    const { auth } = useAuthStore.getState();
    const authHeaders = auth?.token
      ? { Authorization: `Bearer ${auth.token}` }
      : {};
    const res = await fetch(input, {
      method,
      headers: { ...authHeaders, ...headers },
      signal: controller.signal,
      ...init,
    });
    const text = await res.text();
    let data;
    try {
      data = text ? JSON.parse(text) : {};
    } catch (e) {
      data = { raw: text };
    }
    return { ok: res.ok, status: res.status, data };
  } finally {
    clearTimeout(id);
  }
}
