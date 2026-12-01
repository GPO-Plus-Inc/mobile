import { Redirect } from "expo-router";

// Schedule ships switched off for the v1 Technician build. The tab is also
// hidden from the tab bar (href: null). This redirect covers deep links.
export default function ScheduleScreen() {
  return <Redirect href="/(tabs)/home" />;
}
