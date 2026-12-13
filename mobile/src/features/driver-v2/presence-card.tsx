import { Row } from "./compact";
import { useCallback, useRef, useState } from "react";
import { useFocusEffect } from "expo-router";
import { randomUUID } from "expo-crypto";
import { ActivityIndicator, Text, TextInput } from "react-native";
import { Action, Card, styles } from "../../driver-readonly/ui";
import type { createDriverHubAdapter } from "../hub-live/driver-adapter";
import { HubHttpError } from "../hub-live/transport";

type Adapter = ReturnType<typeof createDriverHubAdapter>;
type Presence = Awaited<ReturnType<Adapter["presence"]>>;
type Receipt = Awaited<ReturnType<Adapter["confirmPresence"]>>;
const labels: Record<Presence["status"], string> = {
  AVAILABLE: "Đang rảnh trong ca", OUT_OF_SHIFT: "Ngoài ca làm việc",
  ON_TRIP: "Đang làm chuyến", UNAVAILABLE: "Đang không khả dụng",
};

export function DriverPresenceCard({ read, confirm }: {
  read: (search: string) => Promise<Presence>;
  confirm: (shiftId: string, warehouseId: string, key: string) => Promise<Receipt>;
}) {
  const [data, setData] = useState<Presence>();
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState({ search: "" });
  const [selected, setSelected] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [saveError, setSaveError] = useState<string>();
  const savingRef = useRef(false);
  const pending = useRef<{ shiftId: string; warehouseId: string; key: string } | undefined>(undefined);
  const focused = useRef(false);

  useFocusEffect(useCallback(() => {
    focused.current = true;
    let stale = false;
    setLoading(true);
    setLoadError(false);
    void read(query.search).then(value => { if (!stale) setData(value); }).catch(() => {
      if (!stale) { setData(undefined); setLoadError(true); }
    }).finally(() => { if (!stale) setLoading(false); });
    return () => { stale = true; focused.current = false; };
  }, [query, read]));

  async function save() {
    const shiftId = data?.shift?.id;
    if (!shiftId || data?.status !== "AVAILABLE" || !selected || savingRef.current || loading || !data.warehouses.some(row => row.id === selected)) return;
    savingRef.current = true;
    setSaving(true);
    setSaveError(undefined);
    const prior = pending.current;
    const key = prior?.shiftId === shiftId && prior.warehouseId === selected ? prior.key : randomUUID();
    pending.current = { shiftId, warehouseId: selected, key };
    try {
      const receipt = await confirm(shiftId, selected, key);
      pending.current = undefined;
      if (focused.current) {
        setData(value => value?.shift?.id === shiftId ? { ...value, confirmation: receipt } : value);
        setSelected(undefined);
      }
    } catch (error) {
      if (focused.current) {
        if (error instanceof HubHttpError && (error.status === 409 || error.status === 404)) {
          setSaveError("Ca làm việc, trạng thái hoặc kho đã thay đổi. Chọn lại kho để xác nhận.");
          setSelected(undefined);
          setQuery(value => ({ ...value }));
        } else setSaveError("Chưa xác nhận được có mặt tại kho. Vui lòng thử lại.");
      }
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  if (data && !loading && !loadError && data.status !== "AVAILABLE" ) {
    return <Row title={labels[data.status]} hint={data.confirmation ? "Đã xác nhận tại " + data.confirmation.warehouse.name + " · " + new Date(data.confirmation.confirmedAt).toLocaleString("vi-VN", { timeZone:"Asia/Ho_Chi_Minh" }) : undefined} label="Tải lại thông tin ca" press={() => setQuery(value => ({ ...value }))}
      end={<Text style={styles.meta}>Cập nhật ca</Text>} />;
  }
  return <Card>
    <Text accessibilityRole="header" style={styles.heading}>Có mặt tại kho</Text>
    {loading && <ActivityIndicator accessibilityLabel="Đang tải thông tin có mặt tại kho" />}
    {loadError && <Text accessibilityRole="alert" style={styles.meta}>Chưa tải được thông tin có mặt tại kho.</Text>}
    {data && <Text style={styles.meta}>{labels[data.status]}</Text>}
    {data?.confirmation && <Text style={styles.meta}>Đã xác nhận tại {data.confirmation.warehouse.name} lúc {new Date(data.confirmation.confirmedAt).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" })}</Text>}
    {data?.status === "AVAILABLE" && <>
      <TextInput accessibilityLabel="Tìm kho theo mã hoặc tên" placeholder="Nhập mã hoặc tên kho" value={search}
        onChangeText={setSearch} style={styles.input} maxLength={100} editable={!saving} />
      <Action label="Tìm kho" onPress={() => { setSelected(undefined); setQuery({ search: search.trim() }); }} disabled={loading || saving} />
      {!loading && data.warehouses.length === 0 && <Text style={styles.meta}>Không tìm thấy kho đang hoạt động trong chi nhánh.</Text>}
      {!loading && data.warehouses.map(warehouse => <Action key={warehouse.id} label={`${warehouse.code} · ${warehouse.name}`}
        onPress={() => setSelected(warehouse.id)} selected={selected === warehouse.id} disabled={saving} />)}
      <Action label={saving ? "Đang xác nhận" : "Xác nhận có mặt tại kho"} onPress={() => void save()} primary disabled={loading || saving || !selected} />
    </>}
    {saveError && <Text accessibilityRole="alert" style={styles.meta}>{saveError}</Text>}
    {(loadError || data?.status !== "AVAILABLE") && !loading && <Action label="Tải lại thông tin ca" onPress={() => setQuery(value => ({ ...value }))} disabled={saving} />}
  </Card>;
}
