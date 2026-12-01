// Optional smoke test against the Prism mock for contract v1.
// Run: MOCK_URL=http://127.0.0.1:4010 npx jest __tests__/mock-smoke.test.js
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
import { createApiClient } from "../src/api/client";

const MOCK = process.env.MOCK_URL;
const run = MOCK ? describe : describe.skip;

run("contract v1 mock smoke", () => {
  it("sign-in -> me -> bootstrap -> refresh -> logout", async () => {
    const data = {};
    const storage = {
      getAccessToken: async () => data.a ?? null,
      getRefreshToken: async () => data.r ?? null,
      saveTokenPair: async ({ accessToken, refreshToken }) => { data.a = accessToken; data.r = refreshToken; },
      wipe: async () => { delete data.a; delete data.r; },
      hasRefreshToken: async () => !!data.r,
    };
    const client = createApiClient({ storage, getBaseUrl: () => MOCK, fetchImpl: (...a) => fetch(...a) });
    const session = await client.signIn({ email: "tech@example.com", password: "correct-horse-battery" });
    console.log("signIn profile", JSON.stringify(session.profile), "flags", JSON.stringify(session.flags));
    expect(session.profile.id).toBeTruthy();
    expect(session.profile.role).toBeTruthy();
    expect(session.profile.organizationId).toBeTruthy();
    expect(typeof session.flags.dsd).toBe("boolean");
    const before = data.r;
    await client.refreshSession();
    console.log("refresh rotated:", before !== data.r, "->", data.r);
    expect(data.a).toBeTruthy();
    await client.logout();
    expect(data.a).toBeUndefined();
  });
});
