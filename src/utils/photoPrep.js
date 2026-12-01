// Every photo is converted to JPEG on the device before upload (the server
// cannot decode HEIC and strips EXIF). ~0.8 quality, downscaled when the
// result would still exceed the 15 MB limit.
import { MAX_PHOTO_BYTES } from "./uploadRules";

export const JPEG_QUALITY = 0.8;
const MAX_SHRINK_STEPS = 4;

async function loadManipulator() {
  return require("expo-image-manipulator");
}

async function byteSize(uri, fetchImpl) {
  return (await (await fetchImpl(uri)).blob()).size;
}

// Returns { uri, width, height, size, contentType: "image/jpeg" }.
export async function convertToJpeg(
  uri,
  { manipulator, fetchImpl = (...a) => fetch(...a), maxBytes = MAX_PHOTO_BYTES } = {},
) {
  const m = manipulator || (await loadManipulator());
  let result = await m.manipulateAsync(uri, [], {
    compress: JPEG_QUALITY,
    format: m.SaveFormat.JPEG,
  });
  let size = await byteSize(result.uri, fetchImpl);
  for (let i = 0; size > maxBytes && i < MAX_SHRINK_STEPS; i++) {
    const width = Math.max(320, Math.floor((result.width || 4000) * 0.7));
    result = await m.manipulateAsync(uri, [{ resize: { width } }], {
      compress: JPEG_QUALITY,
      format: m.SaveFormat.JPEG,
    });
    size = await byteSize(result.uri, fetchImpl);
  }
  if (size > maxBytes) throw new Error("The photo is over the 15 MB limit");
  return { ...result, size, contentType: "image/jpeg" };
}
