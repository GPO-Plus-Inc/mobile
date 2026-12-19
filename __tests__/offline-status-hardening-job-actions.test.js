// PM-35 / PR #73 Security L-1: useJobActions passes the "No inventory required" choice to the offline
// status queue when (and only when) a completion is queued with the box checked.
jest.mock("../src/api/v1", () => {
  const actual = jest.requireActual("../src/api/v1");
  return { ...actual, v1: { updateJobStatus: jest.fn(), getJob: jest.fn(async () => ({ ok: true, data: {} })) } };
});
import React from "react";
import renderer, { act } from "react-test-renderer";
import { Alert } from "react-native";
import { useJobActions } from "../src/hooks/useJobActions";
import { CLOCK_IN } from "../src/utils/workSession";

const { v1 } = require("../src/api/v1");
const job = { id: "j1", status: "in_progress" };

function run(controls, status) {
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
  jest.spyOn(console, "log").mockImplementation(() => {});
  v1.updateJobStatus.mockReset();
});
afterEach(() => jest.restoreAllMocks());
const base = { clockStatus: CLOCK_IN, refetchWorkStatus: jest.fn(), statusQueueEnabled: true };

test("offline Complete with the box checked queues noInventoryRequired: true", async () => {
  const queueJobStatus = jest.fn(async () => "id");
  await run({ ...base, isOnline: false, queueJobStatus, getNoInventoryRequired: () => true }, "completed");
  expect(queueJobStatus).toHaveBeenCalledWith({ jobId: "j1", status: "completed", noInventoryRequired: true });
  expect(v1.updateJobStatus).not.toHaveBeenCalled();
});

test.each([["unchecked", () => false], ["truthy non-boolean", () => "true"], ["no getter", undefined]])(
  "offline Complete, %s: queued without the override (same payload as before)",
  async (_l, getter) => {
    const queueJobStatus = jest.fn(async () => "id");
    await run({ ...base, isOnline: false, queueJobStatus, ...(getter ? { getNoInventoryRequired: getter } : {}) }, "completed");
    expect(queueJobStatus).toHaveBeenCalledWith({ jobId: "j1", status: "completed" });
  },
);

test("offline Start / Pause never carry the override, even if the box is checked", async () => {
  for (const status of ["in_progress", "scheduled"]) {
    const queueJobStatus = jest.fn(async () => "id");
    await run({ ...base, isOnline: false, queueJobStatus, getNoInventoryRequired: () => true }, status);
    expect(queueJobStatus).toHaveBeenCalledWith({ jobId: "j1", status });
  }
});

test("a network error on an online Complete with the box checked queues it with the override", async () => {
  const queueJobStatus = jest.fn(async () => "id");
  v1.updateJobStatus.mockRejectedValueOnce(new TypeError("Network request failed"));
  await run({ ...base, isOnline: true, queueJobStatus, getNoInventoryRequired: () => true }, "completed");
  expect(queueJobStatus).toHaveBeenCalledWith({ jobId: "j1", status: "completed", noInventoryRequired: true });
});

test("flag off (default): offline Complete is not queued at all", async () => {
  const queueJobStatus = jest.fn(async () => "id");
  v1.updateJobStatus.mockResolvedValueOnce({ ok: true, status: 200, data: {} });
  await run({ ...base, statusQueueEnabled: false, isOnline: false, queueJobStatus, getNoInventoryRequired: () => true }, "completed");
  expect(queueJobStatus).not.toHaveBeenCalled();
});
