// QA H2: an Assigned job (the normal technician state) must show Start, and Start must follow
// GET /v1/work-sessions (contract WorkSession.isClockedIn), never guess when it is unknown.
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("lucide-react-native", () =>
  new Proxy({}, { get: (_, n) => (n === "__esModule" ? false : () => null) }),
);

import React from "react";
import renderer, { act } from "react-test-renderer";
import { Alert } from "react-native";
import { createV1Api, v1 } from "../src/api/v1";
import { getStatusActions } from "../src/utils/jobStatusActions";
import {
  clockInStatus,
  isWorkSession,
  CLOCK_IN,
  CLOCK_OUT,
  CLOCK_UNKNOWN,
} from "../src/utils/workSession";
import { useJobActions } from "../src/hooks/useJobActions";

const SESSION = {
  isClockedIn: true,
  lunchActive: false,
  breakActive: false,
  totalSecondsToday: 3720,
  lunchSecondsToday: 0,
  restSecondsToday: 0,
  breaksToday: [],
};

const ME = { userId: "u1", role: "Technician" };
const job = (status) => ({ id: "j1", status, assigned_technician: { id: "u1", name: "Terry" } });

describe("getStatusActions: Start for assigned jobs (QA H2)", () => {
  const labels = (status) =>
    getStatusActions(job(status), null, () => {}, ME).map((a) => a.label);

  it.each(["pending", "assigned", "scheduled"])("%s shows Start Job", (status) => {
    expect(labels(status)).toEqual(["Start Job"]);
  });

  it("assigned Start calls updateJobStatus('in_progress')", () => {
    const update = jest.fn();
    const [start] = getStatusActions(job("assigned"), null, update, ME);
    start.action();
    expect(update).toHaveBeenCalledWith("in_progress");
  });

  it("other states are unchanged", () => {
    expect(labels("in_progress")).toEqual(["Complete Job", "Pause Job"]);
    expect(labels("completed")).toEqual(["Restart Job"]);
    expect(labels("cancelled")).toEqual([]);
    expect(labels("nonsense")).toEqual([]);
  });

  it("Pause still sends status 'scheduled' (API: alias for Assigned) and the job comes back as assigned", () => {
    const update = jest.fn();
    const pause = getStatusActions(job("in_progress"), null, update, ME).find(
      (a) => a.label === "Pause Job",
    );
    pause.action();
    expect(update).toHaveBeenCalledWith("scheduled");
  });
});

describe("work-session clock state (contract WorkSession)", () => {
  it("reads isClockedIn only from a contract-shaped body", () => {
    expect(clockInStatus(SESSION)).toBe(CLOCK_IN);
    expect(clockInStatus({ ...SESSION, isClockedIn: false })).toBe(CLOCK_OUT);
    expect(isWorkSession(SESSION)).toBe(true);
  });

  it.each([
    ["undefined", undefined],
    ["null", null],
    ["404 error body", { error: "Not found", errorCode: "NOT_FOUND" }],
    ["login body", { success: false, message: "Unauthorized" }],
    ["string flag", { isClockedIn: "true" }],
    ["array", []],
    ["string", "<html>"],
  ])("%s is unknown, not clocked out", (_n, body) => {
    expect(clockInStatus(body)).toBe(CLOCK_UNKNOWN);
  });

  it("getWorkStatus is GET /v1/work-sessions with no Idempotency-Key", async () => {
    const calls = [];
    const api = createV1Api(async (path, init = {}) => {
      calls.push({ path, method: init.method || "GET", headers: init.headers || {} });
      return new Response(JSON.stringify(SESSION), { status: 200, headers: { "content-type": "application/json" } });
    });
    const r = await api.getWorkStatus();
    expect(calls[0]).toMatchObject({ path: "/v1/work-sessions", method: "GET" });
    expect(calls[0].headers["Idempotency-Key"]).toBeUndefined();
    expect(clockInStatus(r.data)).toBe(CLOCK_IN);
  });
});

describe("useJobActions: Start follows the work-session state", () => {
  let actions;
  let alertSpy;
  let updateSpy;
  const job = { id: "j1", status: "assigned" };

  function Harness({ controls }) {
    actions = useJobActions(job, jest.fn(async () => {}), controls);
    return null;
  }
  async function start(controls) {
    await act(async () => {
      renderer.create(<Harness controls={controls} />);
    });
    await act(async () => {
      await actions.updateJobStatus("in_progress");
    });
  }

  beforeEach(() => {
    alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    updateSpy = jest.spyOn(v1, "updateJobStatus").mockResolvedValue({ ok: true, status: 200, data: {} });
  });
  afterEach(() => jest.restoreAllMocks());

  it("clocked in: Start goes through PUT (updateJobStatus in_progress)", async () => {
    await start({ clockStatus: CLOCK_IN, isClockedIn: true });
    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(updateSpy.mock.calls[0][0]).toBe("j1");
    expect(updateSpy.mock.calls[0][1]).toMatchObject({ status: "in_progress" });
  });

  it("isClockedIn:false from the server: Clock In Required, no request", async () => {
    await start({ clockStatus: CLOCK_OUT, isClockedIn: false });
    expect(updateSpy).not.toHaveBeenCalled();
    expect(alertSpy.mock.calls[0][0]).toBe("Clock In Required");
  });

  it("unknown (route missing / error): does not claim clocked out, no request, refetches", async () => {
    const refetch = jest.fn();
    await start({ clockStatus: CLOCK_UNKNOWN, isClockedIn: false, refetchWorkStatus: refetch });
    expect(updateSpy).not.toHaveBeenCalled();
    expect(alertSpy.mock.calls[0][0]).toBe("Can't check your clock-in status");
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("legacy callers without clockStatus keep the old isClockedIn === false gate", async () => {
    await start({ isClockedIn: false });
    expect(updateSpy).not.toHaveBeenCalled();
    expect(alertSpy.mock.calls[0][0]).toBe("Clock In Required");
  });
});
