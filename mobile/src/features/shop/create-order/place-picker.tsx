import { useEffect, useRef, useState } from "react";
import { Text } from "react-native";
import { HubHttpError } from "../../hub-live/transport";
import { ShopButton, ShopCard, styles } from "../shop-ui";
import type { Coordinates } from "./hub-core";
import { validCoordinates } from "./hub-core";

export type Place = Coordinates & { label: string };
export type Lookup = (address: string) => Promise<unknown>;

export function readPlaces(raw: unknown): Place[] {
  if (!Array.isArray(raw)) return [];
  const places = new Map<string, Place>();
  for (const row of raw) {
    if (!row || typeof row !== "object" || !validCoordinates(row)) continue;
    const name = row.placeName ?? row.address;
    const label = typeof name === "string" ? name.trim() : "";
    if (!label) continue;
    const { latitude, longitude } = row;
    places.set(JSON.stringify([latitude, longitude]), { latitude, longitude, label });
  }
  return [...places.values()].slice(0, 5);
}

function failure(error: unknown) {
  if (error instanceof HubHttpError) {
    if (error.status === 429) return "Đã đạt giới hạn tra cứu. Hãy thử lại sau.";
    if (error.status === 408 || error.status === 504) return "Tra cứu quá thời gian.";
    if (error.status === 503) return "Dịch vụ gợi ý kho chưa sẵn sàng.";
    if (error.status === 403) return "Tài khoản chưa được phép tìm địa chỉ.";
  }
  return "Không thể tra cứu. Kiểm tra kết nối hoặc thử lại sau.";
}

export function PlacePicker({ side, address, lookup, onConfirm }: {
  side: string; address: string; lookup: Lookup; onConfirm: (place: Place) => void;
}) {
  const [places, setPlaces] = useState<Place[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const generation = useRef(0);
  useEffect(() => () => { generation.current++; }, []);

  async function search() {
    if (pending.current) return;
    pending.current = true;
    const id = ++generation.current;
    setBusy(true);
    setMessage("");
    setPlaces([]);
    try {
      const results = readPlaces(await lookup(address.trim()));
      if (generation.current !== id) return;
      setPlaces(results);
      if (!results.length) setMessage("Không tìm thấy vị trí phù hợp.");
    } catch (error) {
      if (generation.current === id) setMessage(failure(error));
    } finally {
      if (generation.current === id) {
        pending.current = false;
        setBusy(false);
      }
    }
  }

  return <ShopCard>
    <Text style={styles.heading}>Xác minh vị trí {side}</Text>
    <Text style={styles.body}>{address}</Text>
    <Text style={styles.meta}>Chỉ tra cứu tên địa danh công cộng với OpenStreetMap. Bạn cũng có thể chọn tuyến thủ công bên dưới.</Text>
    {!!message && <Text accessibilityLiveRegion="polite" style={styles.meta}>{message}</Text>}
    {places.length ? <>
      <Text style={styles.meta}>Chọn đúng vị trí để xác nhận</Text>
      {places.map(place => <ShopButton key={place.latitude + ":" + place.longitude}
        label={place.label} onPress={() => onConfirm(place)} />)}
    </> : <ShopButton label={busy ? "Đang tìm vị trí…" : "Tìm vị trí " + side}
      disabled={busy} onPress={() => void search()} />}
  </ShopCard>;
}
