// #31 after #30 fix1: start and notify errors read the code from errorCode, code or error.code (L1).
jest.mock("lucide-react-native", () =>
  new Proxy({}, { get: (_, n) => (n === "__esModule" ? false : () => null) }),
);
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "x",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
import { isNotClockedInResult } from "../src/utils/clockInPrompt";
import { describeNotifyFailure } from "../src/components/JobDetail/OnTheWayModal";
import { processQueue, createOperation } from "../src/api/offlineQueue";

const shapes = (status, code) => [
  { ok: false, status, data: { errorCode: code } },
  { ok: false, status, data: { code, message: "m" } },
  { ok: false, status, data: { error: { code, message: "m" } } },
];

test("409 NOT_CLOCKED_IN is recognised in every shape; other codes and statuses are not", () => {
  for (const r of shapes(409, "NOT_CLOCKED_IN")) expect(isNotClockedInResult(r)).toBe(true);
  for (const r of shapes(422, "NOT_CLOCKED_IN")) expect(isNotClockedInResult(r)).toBe(false);
  for (const r of shapes(409, "JOB_CLOSED")) expect(isNotClockedInResult(r)).toBe(false);
});

test("notify-on-way 409 INTEGRATION_NOT_CONFIGURED is described the same in every shape", () => {
  const [a, b, c] = shapes(409, "INTEGRATION_NOT_CONFIGURED").map(describeNotifyFailure);
  expect(a.title).toBe("Customer not notified");
  expect(b).toEqual(a);
  expect(c).toEqual(a);
});

test("Security #31 I1: a leftover job_status op is dropped unsent, whatever the server would answer", async () => {
  const session = { user_id: "u", org_id: "o" };
  const op = createOperation({ type: "job_status", data: { jobId: "j1", status: "in_progress" } }, 1, { id: "u", organizationId: "o" });
  const api = { updateJobStatus: jest.fn(async () => ({ ok: false, status: 409, data: { code: "NOT_CLOCKED_IN" } })) };
  const out = await processQueue({ ops: [op], api, deps: { now: () => 10 }, session });
  expect(api.updateJobStatus).not.toHaveBeenCalled();
  expect(out.dropped).toHaveLength(1);
  expect(out.remaining).toEqual([]);
});
