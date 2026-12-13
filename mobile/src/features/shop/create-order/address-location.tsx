import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Keyboard, Text } from "react-native";
import { ShopButton, styles } from "../shop-ui";
import { locateSender, type Side } from "./shop-location";
import type { Place } from "./place-picker";

const Picker = lazy(() => import("./location-picker-map"));

export function AddressLocation({ side, address, point, onChange }: {
  side: Side; address: string; point?: Place; onChange: (point?: Place) => void;
}) {
  const request = useRef(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState<Place>();
  const [open, setOpen] = useState(false);
  useEffect(() => () => { request.current++; }, []);

  async function locate() {
    Keyboard.dismiss();
    const id = ++request.current;
    setBusy(true);
    setMessage("");
    setPending(undefined);
    try {
      const pin = await locateSender();
      if (id === request.current) setPending(pin);
    } catch (error) {
      if (id === request.current) setMessage(error instanceof Error && error.message === "permission"
        ? "Chưa cấp quyền vị trí. Bạn có thể đặt ghim hoặc chọn kho thủ công."
        : "Không lấy được GPS. Hãy thử lại, đặt ghim hoặc chọn kho thủ công.");
    } finally {
      if (id === request.current) setBusy(false);
    }
  }
  function confirm(pin: Place) {
    setOpen(false);
    setPending(undefined);
    setMessage("");
    onChange(pin);
  }
  return <>
    {side === "sender" && <ShopButton disabled={busy || !address.trim()} label={busy ? "Đang lấy GPS…" : "Sử dụng vị trí hiện tại"}
      onPress={() => void locate()} />}
    {pending && <>
      <Text style={styles.body}>{pending.label} · Chỉ xác nhận nếu bạn đang ở nơi gửi. Nếu sai số lớn, hãy chỉnh ghim.</Text>
      <ShopButton label="Xác nhận vị trí GPS" onPress={() => confirm(pending)} />
    </>}
    <ShopButton label={pending || point ? "Chỉnh ghim trên bản đồ" : "Chọn trên bản đồ"} disabled={!address.trim()}
      onPress={() => { Keyboard.dismiss(); request.current++; setBusy(false); setOpen(true); }} />
    {!!message && <Text style={styles.meta}>{message}</Text>}
    {point && <Text style={styles.badge}>Đã xác nhận · {point.label}</Text>}
    {point && <ShopButton label="Bỏ vị trí" onPress={() => { setPending(undefined); onChange(); }} />}
    {open && <Suspense fallback={<Text style={styles.meta}>Đang mở bản đồ…</Text>}>
      <Picker address={address} initial={pending ?? point} close={() => setOpen(false)} confirm={confirm} />
    </Suspense>}
  </>;
}
