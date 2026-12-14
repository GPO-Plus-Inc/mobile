// The fixed #120 fallback note shows apart from refused changes, with its own fixed text and Dismiss.
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("lucide-react-native", () => new Proxy({}, { get: () => () => null }));
import React from "react";
import renderer, { act } from "react-test-renderer";
import { Text, TouchableOpacity } from "react-native";
import { OfflineSyncStatus } from "../src/components/OfflineSyncStatus";

const note = { id: "k1", kind: "note", type: "queued_job_status", jobId: "j1", code: "STATUS_SAVED_AT_SERVER_TIME", status: 200 };
const issue = { id: "k2", type: "queued_job_status", jobId: "j2", code: "STATUS_QUEUE_EXPIRED", status: null };

function texts(tree) {
  return tree.root.findAllByType(Text).map((t) => [].concat(t.props.children).join(""));
}

test("note and refused change render in separate lists with fixed text", () => {
  const onDismissIssue = jest.fn();
  let tree;
  act(() => {
    tree = renderer.create(
      <OfflineSyncStatus isOnline isSyncing={false} pendingCount={0} lastSyncTime={null} syncIssues={[note, issue]} onDismissIssue={onDismissIssue} />,
    );
  });
  const notes = tree.root.findAll((n) => n.props.testID === "sync-note" && typeof n.type !== "string");
  const refused = tree.root.findAll((n) => n.props.testID === "sync-issue" && typeof n.type !== "string");
  expect(notes.length).toBeGreaterThan(0);
  expect(refused.length).toBeGreaterThan(0);
  const all = texts(tree);
  expect(all).toContain("Synced. This change was saved at the time it reached the server.");
  expect(all).toContain("A status change from more than 3 days ago couldn't sync. Please redo it.");
  expect(all).toContain("1 change wasn't applied"); // the note is not counted as refused
  const dismiss = notes[0].findAllByType(TouchableOpacity)[0];
  act(() => dismiss.props.onPress());
  expect(onDismissIssue).toHaveBeenCalledWith("k1");
});

test("only a note: no 'wasn't applied' heading", () => {
  let tree;
  act(() => {
    tree = renderer.create(<OfflineSyncStatus isOnline isSyncing={false} pendingCount={0} lastSyncTime={null} syncIssues={[note]} />);
  });
  expect(texts(tree).some((t) => /wasn't applied|weren't applied/.test(t))).toBe(false);
});
