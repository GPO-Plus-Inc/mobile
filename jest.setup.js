// Native module stubs for suites that load screens/hooks without an Expo dev client.
// expo-task-manager has no JS-side fallback in jest-expo, so requiring it throws
// "Cannot find native module 'ExpoTaskManager'". Individual tests may jest.mock() over this.
jest.mock("expo-task-manager", () => ({
  defineTask: jest.fn(),
  isTaskDefinedAsync: jest.fn(async () => true),
  isTaskRegisteredAsync: jest.fn(async () => false),
  getRegisteredTasksAsync: jest.fn(async () => []),
  unregisterTaskAsync: jest.fn(async () => {}),
  unregisterAllTasksAsync: jest.fn(async () => {}),
  getTaskOptionsAsync: jest.fn(async () => null),
  isAvailableAsync: jest.fn(async () => true),
}));

// Play location disclosure (src/utils/locationDisclosure.js): suites written before the disclosure
// existed stub Alert with a no-op, so a real disclosure dialog would never be answered. By default the
// disclosure answers "Continue" here; __tests__/location-play-disclosure.test.js runs the real module.
jest.mock("./src/utils/locationDisclosure", () => ({
  hasFullLocationGrant: jest.fn(async () => true),
  showLocationDisclosure: jest.fn(async () => true),
  ensureLocationDisclosure: jest.fn(async () => true),
  // Security #53 N-2: the hook captures the user id before the dialog opens.
  captureLocationDisclosureUserId: jest.fn(() => null),
  recordLocationDisclosureAck: jest.fn(async () => true),
  __resetLocationDisclosureForTests: jest.fn(),
}));
