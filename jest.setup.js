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
