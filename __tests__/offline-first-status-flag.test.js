// Offline-first (item 64): Start / Pause / Complete queueing is behind OFFLINE_STATUS_QUEUE_ENABLED (off).
// Flag off: the online-only flow is unchanged (nothing queued, the API is called). Flag on: offline or a
// network error queues the change with the fixed "saved offline" text.
jest.mock("../src/api/v1", () => {
  const actual = jest.requireActual("../src/api/v1");
  return { ...actual, v1: { updateJobStatus: jest.fn(), getJob: jest.fn(async () => ({ ok: true, data: {} })) } };
});
import React from "react";
import renderer, { act } from "react-test-renderer";
import { Alert } from "react-native";
import { useJobActions } from "../src/hooks/useJobActions";
import { SAVED_OFFLINE_MESSAGE } from "../src/utils/offlineCapture";
import { CLOCK_IN } from "../src/utils/workSession";
import { getStatusActions } from "../src/utils/jobStatusActions";

// QA #61 M-1: the statuses the job screen's buttons really send (not stand-ins).
function sentBy(label) {
  let sent;
  const actions = getStatusActions({ id: "j1", status: "in_progress" }, [], (s) => { sent = s; });
  const action = actions.find((a) => a.label === label);
  if (!action) throw new Error("no " + label);
  action.action();
  return sent;
}
const { v1 } = require("../src/api/v1");

const job = { id: "j1", status: "assigned" };
function run(controls, status = "in_progress") {
  let api;
  function Probe() {
    api = useJobActions(job, async () => {}, controls);
    return null;
  }
  act(() => { renderer.create(<Probe />); });
  return act(async () => { await api.updateJobStatus(status); });
}

beforeEach(() => {
  jest.spyOn(Alert, "alert").mockImplementation(() => {});
  v1.updateJobStatus.mockReset();
});
afterEach(() => jest.restoreAllMocks());

const base = { clockStatus: CLOCK_IN, refetchWorkStatus: jest.fn() };

test("flag off (default): offline Start is NOT queued; the online call runs as today", async () => {
  const queueJobStatus = jest.fn();
  v1.updateJobStatus.mockRejectedValue(new TypeError("Network request failed"));
  await run({ ...base, isOnline: false, queueJobStatus });
  expect(queueJobStatus).not.toHaveBeenCalled();
  expect(v1.updateJobStatus).toHaveBeenCalledTimes(1);
  expect(Alert.alert).toHaveBeenCalledWith("Error", "Failed to update job status");
});

test("the job screen's Pause sends the API's pause status", () => {
  jest.spyOn(console, "log").mockImplementation(() => {});
  expect(sentBy("Pause Job")).toBe("scheduled");
});

test("flag on: offline Start / Pause / Complete (the real button statuses) are queued without calling the API", async () => {
  jest.spyOn(console, "log").mockImplementation(() => {});
  const statuses = ["in_progress", sentBy("Pause Job"), sentBy("Complete Job")];
  expect(statuses).toEqual(["in_progress", "scheduled", "completed"]);
  for (const status of statuses) {
    const queueJobStatus = jest.fn(async () => "id");
    await run({ ...base, isOnline: false, queueJobStatus, statusQueueEnabled: true }, status);
    expect(queueJobStatus).toHaveBeenCalledWith({ jobId: "j1", status });
  }
  expect(v1.updateJobStatus).not.toHaveBeenCalled();
  // vc16: non-blocking toast instead of an Alert popup.
  expect(Alert.alert).not.toHaveBeenCalledWith("Saved offline", SAVED_OFFLINE_MESSAGE);
});

test("flag on: a network error while online queues; a server refusal does not", async () => {
  const queueJobStatus = jest.fn(async () => "id");
  v1.updateJobStatus.mockRejectedValueOnce(new TypeError("Network request failed"));
  await run({ ...base, isOnline: true, queueJobStatus, statusQueueEnabled: true });
  expect(queueJobStatus).toHaveBeenCalledTimes(1);
  v1.updateJobStatus.mockResolvedValueOnce({ ok: false, status: 409, data: { errorCode: "INVALID_STATUS_TRANSITION" } });
  await run({ ...base, isOnline: true, queueJobStatus, statusQueueEnabled: true });
  expect(queueJobStatus).toHaveBeenCalledTimes(1);
});

test("flag on: the clock-in gate still applies before anything is queued", async () => {
  const queueJobStatus = jest.fn();
  await run({ clockStatus: "out", isOnline: false, queueJobStatus, statusQueueEnabled: true });
  expect(queueJobStatus).not.toHaveBeenCalled();
});
