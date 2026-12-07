import { Redirect, useLocalSearchParams, useRouter } from "expo-router";
import { fixtureMode } from "../../../features/fixture-mode";
import { IncidentScreen } from "../../../features/driver-v2/incidents/screen";
import { useDriverV2Session } from "../../../features/driver-v2/session";

export default function IncidentRoute() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const { session } = useDriverV2Session();
  const router = useRouter();
  if (!session || fixtureMode() !== "DRIVER_V2") return <Redirect href="/" />;
  return <IncidentScreen key={session.generation + ":" + id} assignmentId={typeof id === "string" ? id : ""}
    back={() => router.canGoBack() ? router.back() : router.replace("/driver-v2")} />;
}
