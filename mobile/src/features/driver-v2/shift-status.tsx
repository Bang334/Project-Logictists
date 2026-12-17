import { useEffect, useState } from "react";
import { Text } from "react-native";
import { useIsFocused } from "expo-router";
import { styles } from "../../driver-readonly/ui";
import type { createDriverHubAdapter } from "../hub-live/driver-adapter";
import { clock } from "./compact";

type Shift = Awaited<ReturnType<ReturnType<typeof createDriverHubAdapter>["shiftStatus"]>>;
export function ShiftStatus({ read, refreshedAt }: {
  read(signal: AbortSignal): Promise<Shift>; refreshedAt?: string;
}) {
  const focused = useIsFocused();
  const [shift,setShift] = useState<Shift>();
  useEffect(() => {
    if (!focused || refreshedAt === undefined) return;
    const request = new AbortController();
    const update = (value?: Shift) => { if (!request.signal.aborted) setShift(value); };
    void read(request.signal).then(update, () => update());
    return () => request.abort();
  }, [read, focused, refreshedAt]);
  const label = shift?.status === "ON_TRIP" ? "Đang làm chuyến" :
    shift?.status === "OUT_OF_SHIFT" ? "Ngoài ca" :
    shift?.status === "UNAVAILABLE" ? "Chưa sẵn sàng" :
    shift?.status === "AVAILABLE" && shift.shift ? "Trong ca" : "Chưa xác minh được ca";
  return <Text style={styles.meta}>{label}{shift?.shift && " · " + clock(shift.shift.startsAt) + " – " + clock(shift.shift.endsAt)}</Text>;
}
