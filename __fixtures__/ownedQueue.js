// Test helper (F2): createOperation / processQueue pre-bound to one test session, so the
// older queue tests keep exercising replay logic. Ownership itself is tested in
// __tests__/offline-queue-owner.test.js.
const real = require("../src/api/offlineQueue");

const TEST_SESSION = Object.freeze({ user_id: "u-test", org_id: "o-test" });

module.exports = {
  ...real,
  TEST_SESSION,
  createOperation: (operation, now, owner = TEST_SESSION) => real.createOperation(operation, now, owner),
  processQueue: (args) => real.processQueue({ session: TEST_SESSION, ...args }),
};
