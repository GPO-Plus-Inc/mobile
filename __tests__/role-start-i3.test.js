// Security #31 I3: canStartJob normalises the status exactly like getStatusActions (trim + lowercase).
jest.mock("lucide-react-native", () =>
  new Proxy({}, { get: (_, n) => (n === "__esModule" ? false : () => null) }),
);
import { canStartJob } from "../src/utils/roleCapabilities";
import { getStatusActions, normalizeJobStatus } from "../src/utils/jobStatusActions";

const hasStart = (job, opts) => getStatusActions(job, null, jest.fn(), opts).some((a) => a.label === "Start Job");

beforeAll(() => jest.spyOn(console, "log").mockImplementation(() => {}));
afterAll(() => jest.restoreAllMocks());

describe("canStartJob status normalisation (I3)", () => {
  const PADDED = [" pending", "Assigned ", "\tSCHEDULED\n", "  scheduled  "];
  test.each(PADDED)("assignee: padded %j is startable and agrees with getStatusActions", (status) => {
    const job = { id: "j1", status, assignee_ids: ["u1"] };
    expect(normalizeJobStatus(status)).toMatch(/^(pending|assigned|scheduled)$/);
    expect(canStartJob({ role: "Technician", job, userId: "u1" })).toBe(true);
    expect(hasStart(job, { role: "Technician", userId: "u1" })).toBe(true);
  });
  test("Admin on an unassigned padded job: startable (R1 user id still required)", () => {
    const job = { id: "j1", status: " Pending ", assignee_ids: [] };
    expect(canStartJob({ role: "Admin", job, userId: "a1" })).toBe(true);
    expect(canStartJob({ role: "Admin", job })).toBe(false);
  });
  test("non-assignees, closed statuses and non-string statuses still fail closed", () => {
    const base = { id: "j1", assignee_ids: ["u1"] };
    expect(canStartJob({ role: "Technician", job: { ...base, status: " scheduled " }, userId: "u2" })).toBe(false);
    for (const status of [" in_progress ", "completed", " cancelled", "", null, undefined, 1, ["scheduled"], { toString: () => "scheduled" }]) {
      expect(canStartJob({ role: "Technician", job: { ...base, status }, userId: "u1" })).toBe(false);
    }
  });
  test("view-only roles never get Start, padded or not", () => {
    const job = { id: "j1", status: " scheduled ", assignee_ids: ["u1"] };
    for (const role of ["Sales Manager", "Billing Manager", "Office Dispatcher"]) {
      expect(canStartJob({ role, job, userId: "u1" })).toBe(false);
    }
  });
});
