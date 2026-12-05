// Contract #44 v3: the server only accepts location while the user is clocked in (open time
// entry + attendance row). The tabs layout already gates automatic tracking on
// isClockedIn && caps.gpsTracking; the Settings "Start tracking" button goes through this gate
// so a manual start cannot begin collecting while clocked out.
export async function startTrackingIfClockedIn({ api, start, alert } = {}) {
  let clockedIn = false;
  try {
    const res = await api.getWorkStatus();
    clockedIn = !!(res?.ok && res.data?.isClockedIn);
  } catch {
    clockedIn = false;
  }
  if (!clockedIn) {
    alert?.("Clock in first", "Location is only shared while you are clocked in.");
    return false;
  }
  await start();
  return true;
}
