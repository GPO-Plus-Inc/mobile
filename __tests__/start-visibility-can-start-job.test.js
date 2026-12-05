// Start visibility uses canStartJob (#29): assignees (role may start/pause) and Admin / Dispatch Manager on
// UNASSIGNED jobs (API #44 assignee_ids). Fails closed. Until API #44 is on the server (no assignee_ids)
// Dispatch stays on the assigned list with no Start; Admin/Technician keep the assignee-only rule.
jest.mock("lucide-react-native", () =>
  new Proxy({}, { get: (_, n) => (n === "__esModule" ? false : () => null) }),
);
import { getStatusActions, canOfferStart, isAssignedToUser } from "../src/utils/jobStatusActions";
import { canStartJob } from "../src/utils/roleCapabilities";

const labels = (job, ctx) => getStatusActions(job, null, () => {}, ctx).map((a) => a.label);
const j = (extra = {}) => ({ id: "j1", status: "assigned", ...extra });

describe("Start Job comes from canStartJob when the job has assignee_ids (API #44)", () => {
  const unassigned = j({ assignee_ids: [] });
  const mine = j({ assignee_ids: ["me"] });
  const others = j({ assignee_ids: ["other"] });

  test.each(["Admin", "Dispatch Manager"])("%s: Start on an unassigned job", (role) => {
    expect(labels(unassigned, { role, userId: "me" })).toEqual(["Start Job"]);
    expect(canOfferStart(unassigned, { role, userId: "me" })).toBe(true);
  });
  test.each(["Technician", "DSD Driver"])("%s: no Start on an unassigned job (never an office start)", (role) => {
    expect(labels(unassigned, { role, userId: "me" })).toEqual([]);
  });
  test.each(["Technician", "DSD Driver", "Admin"])("%s: Start on a job assigned to them, none on someone else's", (role) => {
    expect(labels(mine, { role, userId: "me" })).toEqual(["Start Job"]);
    expect(labels(others, { role, userId: "me" })).toEqual([]);
  });
  test("Dispatch Manager and Billing Manager never Start an assigned job, even their own id", () => {
    expect(labels(mine, { role: "Dispatch Manager", userId: "me" })).toEqual([]);
    expect(labels(mine, { role: "Billing Manager", userId: "me" })).toEqual([]);
    expect(labels(unassigned, { role: "Billing Manager", userId: "me" })).toEqual([]);
  });
  test("agrees with canStartJob for every role and shape", () => {
    for (const role of ["Technician", "DSD Driver", "Admin", "Dispatch Manager", "Billing Manager", "Sales Manager", "Mystery", undefined]) {
      for (const job of [unassigned, mine, others]) {
        for (const userId of ["me", "", undefined]) {
          for (const status of ["pending", "assigned", "scheduled"]) {
            const jb = { ...job, status };
            expect(canOfferStart(jb, { role, userId })).toBe(canStartJob({ role, job: jb, userId }));
            expect(labels(jb, { role, userId }).includes("Start Job")).toBe(canStartJob({ role, job: jb, userId }));
          }
        }
      }
    }
  });
  test("fails closed: unknown role, missing role, missing user id, malformed or null assignee_ids", () => {
    expect(labels(unassigned, { role: "Mystery", userId: "me" })).toEqual([]);
    expect(labels(unassigned, { userId: "me" })).toEqual([]);
    expect(labels(mine, { role: "Technician" })).toEqual([]);
    expect(labels(mine, { role: "Technician", userId: "" })).toEqual([]);
    for (const bad of [null, "me", {}, [1], [""], [{ id: "me" }]]) {
      expect(labels(j({ assignee_ids: bad, assigned_technician: { id: "me" } }), { role: "Technician", userId: "me" })).toEqual([]);
      expect(labels(j({ assignee_ids: bad }), { role: "Admin", userId: "me" })).toEqual([]);
    }
  });
  test("only an open status offers Start", () => {
    for (const status of ["in_progress", "cancelled", "Cancelled"]) {
      expect(labels({ ...unassigned, status }, { role: "Admin", userId: "me" })).not.toContain("Start Job");
    }
  });
});

describe("before API #44 (no assignee_ids): Dispatch has no Start, assigned roles keep the assignee-only rule", () => {
  const legacyMine = j({ assigned_technician: { id: "me", name: "T" } });
  const legacyNone = j();
  test("Dispatch Manager and Billing: no Start on anything", () => {
    for (const role of ["Dispatch Manager", "Billing Manager"]) {
      expect(labels(legacyMine, { role, userId: "me" })).toEqual([]);
      expect(labels(legacyNone, { role, userId: "me" })).toEqual([]);
    }
  });
  test("Admin and Technician: Start only on a job assigned to them; none when assignee data is missing", () => {
    for (const role of ["Admin", "Technician"]) {
      expect(labels(legacyMine, { role, userId: "me" })).toEqual(["Start Job"]);
      expect(labels(legacyMine, { role, userId: "other" })).toEqual([]);
      expect(labels(legacyNone, { role, userId: "me" })).toEqual([]);
    }
  });
  test("an unknown or missing role gets no Start", () => {
    expect(labels(legacyMine, { role: "Mystery", userId: "me" })).toEqual([]);
    expect(labels(legacyMine, { userId: "me" })).toEqual([]);
  });
});

describe("Restart (completed) is an assignee start, never an office start", () => {
  test("assignee_ids shape: the assignee with a start/pause role sees Restart; Admin and Dispatch on an unassigned job do not", () => {
    const done = j({ status: "completed", assignee_ids: ["me"] });
    expect(labels(done, { role: "Technician", userId: "me" })).toEqual(["Restart Job"]);
    expect(labels(done, { role: "Technician", userId: "other" })).toEqual([]);
    expect(labels(done, { role: "Dispatch Manager", userId: "me" })).toEqual([]);
    const none = j({ status: "completed", assignee_ids: [] });
    expect(labels(none, { role: "Admin", userId: "me" })).toEqual([]);
    expect(labels(none, { role: "Dispatch Manager", userId: "me" })).toEqual([]);
  });
  test("older shape still works for the assignee", () => {
    const done = j({ status: "completed", assigned_technician: { id: "me" } });
    expect(labels(done, { role: "Technician", userId: "me" })).toEqual(["Restart Job"]);
    expect(labels(done, { role: "Dispatch Manager", userId: "me" })).toEqual([]);
  });
  test("isAssignedToUser prefers assignee_ids and fails closed on a malformed one", () => {
    expect(isAssignedToUser(j({ assignee_ids: ["me"] }), "me")).toBe(true);
    expect(isAssignedToUser(j({ assignee_ids: ["x"], assigned_technician: { id: "me" } }), "me")).toBe(false);
    expect(isAssignedToUser(j({ assignee_ids: null, assigned_technician: { id: "me" } }), "me")).toBe(false);
    expect(isAssignedToUser(j({ assigned_technician: { id: "me" } }), "me")).toBe(true);
  });
});

describe("job screen wiring (source check)", () => {
  const fs = require("fs");
  const path = require("path");
  const screen = fs.readFileSync(path.join(__dirname, "../src/app/(tabs)/job/[id].jsx"), "utf8");
  test("status actions get the role and user id; Start is not re-filtered by capability flags", () => {
    expect(screen).toMatch(/getStatusActions\(job, checklist, updateJobStatus, \{\s*userId: me\?\.id \?\? user\?\.id,\s*role: me\?\.role,/);
    expect(screen).toMatch(/if \(a\.label === "Start Job"\) return true;/);
    expect(screen).toMatch(/officeStart: true/);
  });
});
