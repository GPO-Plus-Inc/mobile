import { Redirect, useLocalSearchParams } from "expo-router";
export default function CustomerIndex() {
  const { demo } = useLocalSearchParams();
  const dest = demo
    ? `/customer/home?demo=${encodeURIComponent(String(demo))}`
    : "/customer/home";
  return <Redirect href={dest} />;
}
