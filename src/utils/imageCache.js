// Clears only expo-image's display cache. Queued photo, signature and checklist files are not touched.
export async function clearImageCaches() {
  try {
    const Image = require("expo-image").Image;
    await Promise.all([
      Image?.clearDiskCache?.() || Promise.resolve(),
      Image?.clearMemoryCache?.() || Promise.resolve(),
    ]);
  } catch {
    // expo-image may be unavailable in tests; not a wipe failure.
  }
}
