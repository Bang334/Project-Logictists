import { AddressLocation } from "./address-location";
import { destinationGap, type PinProps, type Pins, type Side } from "./shop-location";
import { publicLandmark } from "./public-landmark";
import { useState } from "react";
import { PlacePicker, type Place, type Lookup } from "./place-picker";
import { StyleSheet, Text, TextInput, View } from "react-native";
import { driverTheme } from "../../../shared/theme/driver-theme";
import { ScreenMessage } from "../../../shared/components/ScreenMessage";
import { ShopButton, ShopCard, ShopHeading, ShopRoute, styles } from "../shop-ui";
import { addressIssues, limits, manifestTotals, normalizeLine } from "./draft";
import type { AddressInput, DraftLineInput, NormalizedLine, ShopDraft } from "./draft";
import { addressesKey, addressSamples, availablePairs, hubName, recommendForDraft } from "./hub-fixture";
import type { HubCatalog } from "./hub-fixture";
import type { Pair, RankedPair } from "./hub-core";

const { colors, spacing, radius, type } = driverTheme;
const nf = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 3 });
export function Totals({ lines }: { lines: readonly NormalizedLine[] }) {
  const totals = manifestTotals(lines);
  return <View style={styles.timeline}>
    <Text accessibilityRole="header" style={styles.heading}>Tổng khai báo</Text>
    <Text style={styles.body}>{totals.quantity} kiện · {nf.format(totals.weightKg)} kg · {nf.format(totals.volumeM3)} m³</Text>
  </View>;
}

function Field({ label, group, value, onChange, error, keyboardType, maxLength }: {
  group?: number; label: string; value: string; onChange: (value: string) => void; error?: string; maxLength: number;
  keyboardType?: "default" | "phone-pad" | "number-pad" | "decimal-pad";
}) {
  return <View style={local.field}>
    <Text style={styles.meta}>{label}</Text>
    <TextInput accessibilityLabel={group ? label + ", nhóm " + group : label} value={value} onChangeText={onChange} style={[
      styles.input, error && local.invalid,
    ]} maxLength={maxLength} keyboardType={keyboardType ?? "default"} autoCorrect={false} />
    {Boolean(error) && <Text accessibilityRole="alert" style={local.error}>{error}</Text>}
  </View>;
}

export function AddressStep({ draft, showErrors, live, landmarks, onChange, pins, onPin }: PinProps & {
  draft: ShopDraft; showErrors: boolean; live?: boolean; landmarks?: boolean;
  onChange: (side: "sender" | "buyer", address: AddressInput) => void;
}) {
  return <>
    <Text style={styles.meta}>Chuyến đi từ kho đến kho. Vị trí chỉ dùng để gợi ý kho, bạn có thể chọn tuyến thủ công.</Text>
    {landmarks && !draft.editing && <Text style={styles.meta}>Có thể tra cứu một số địa danh công cộng ở bước chọn kho.</Text>}
    {(["sender", "buyer"] as const).map(side => {
      const value = draft[side], issues = addressIssues(value);
      const title = side === "sender" ? "Địa chỉ gửi" : "Địa chỉ người mua";
      const sample = addressSamples[side].find(item => item.sampleId === value.sampleId && item.address === value.address.trim());
      return <ShopCard key={side}>
        <ShopHeading icon="pin" title={side === "sender" ? "Người gửi" : "Người nhận"} />
        {!live && addressSamples[side].map(item => <ShopButton key={item.sampleId}
          label={"Dùng mẫu " + item.address}
          onPress={() => onChange(side, { sampleId: item.sampleId, address: item.address, contact: item.contact, phone: item.phone })} />)}
        {draft.editing ? <Text style={styles.meta}>{title} · {value.address}</Text> : <Field label={title} value={value.address} onChange={address => onChange(side, { ...value, address, sampleId: undefined })}
          error={showErrors ? issues.address : undefined} maxLength={160} />}
        {live && !draft.editing && onPin && <AddressLocation key={JSON.stringify([draft.draftId, side, value.address])}
          side={side} address={value.address} point={pins?.[side]} onChange={point => onPin(side, point)} />}
        <Field label={side === "sender" ? "Liên hệ người gửi" : "Liên hệ người mua"} value={value.contact}
          onChange={contact => onChange(side, { ...value, contact })} error={showErrors ? issues.contact : undefined} maxLength={80} />
        <Field label={side === "sender" ? "Điện thoại người gửi" : "Điện thoại người mua"} value={value.phone}
          onChange={phone => onChange(side, { ...value, phone })} error={showErrors ? issues.phone : undefined}
          maxLength={16} keyboardType="phone-pad" />
        {!live && <Text style={styles.meta}>{sample ? "Tọa độ từ bộ địa chỉ mẫu" : "Chưa xác minh tọa độ"}</Text>}
      </ShopCard>;
    })}
  </>;
}

type HubStepProps = PinProps & {
  draft: ShopDraft; catalog: HubCatalog; loading: boolean; manifest?: readonly NormalizedLine[]; lookup?: Lookup; usable: boolean;
  onSelect: (pair: Pair) => void; onEdit: () => void; onRetry: () => void;
};

export function HubStep(props: HubStepProps) {
  const { draft } = props;
  return <HubChoices key={JSON.stringify([draft.draftId, draft.shopId, addressesKey(draft)])} {...props} />;
}

function HubChoices({ draft, pins, onPin, manifest, lookup, usable, catalog, loading, onSelect, onEdit, onRetry }: HubStepProps) {
  const [localPins, setLocal] = useState<Pins>({});
  const live = catalog.source === "LIVE";
  const { sender, buyer } = live && !draft.editing ? pins ?? localPins : {};
  function change(side: Side, place?: Place) {
    if (onPin) onPin(side, place);
    else setLocal(current => ({ ...current, [side]: place }));
  }
  const canSearch = live && !draft.editing && lookup &&
    ((!sender && publicLandmark(draft.sender.address)) || (!buyer && publicLandmark(draft.buyer.address))) ? lookup : undefined;
  const verified = sender && buyer ? { sender, buyer, addressesKey: addressesKey(draft) } : undefined;
  const result = recommendForDraft(draft, manifest, catalog, verified);
  const pairs: (Pair | RankedPair)[] = availablePairs(result);
  if (loading) return <Text accessibilityLiveRegion="polite" style={styles.meta}>Đang tải danh mục kho…</Text>;
  return <>
    <Text style={styles.meta}>{draft.editing?.relay ? "Qua kho trung chuyển " + hubName(draft.editing.relay, catalog) : live ? "Chọn cặp kho có tuyến phục vụ trực tiếp." : "Cặp kho trực tiếp được lọc theo dữ liệu QA hiện có. Năng lực sẽ được kiểm tra lại sau khi khai kiện."}</Text>
    {live && result.status !== "INVALID_CATALOG" && buyer && <NetworkNotice catalog={catalog} pairs={pairs} pins={{ sender, buyer }} />}
    {canSearch && pairs.length > 0 && <>
      {!sender && publicLandmark(draft.sender.address) ? <PlacePicker key="sender" side="người gửi" address={draft.sender.address}
        lookup={canSearch} onConfirm={place => change("sender", place)} />
        : <PlacePicker key="buyer" side="người nhận" address={draft.buyer.address}
          lookup={canSearch} onConfirm={place => change("buyer", place)} />}
      <Text style={styles.meta}>Địa danh · © OpenStreetMap contributors (ODbL)</Text>
    </>}
    {live && !draft.editing && pairs.length > 0 && <Text style={styles.meta}>{result.status === "RANKED"
      ? "Xếp theo tổng khoảng cách đường chim bay ở hai đầu. Hãy xác nhận tuyến bên dưới."
      : "Chọn tuyến thủ công hoặc xác nhận cả hai vị trí để xem gợi ý."}</Text>}
    {live && !draft.editing && (sender || buyer) && <ShopButton label="Chỉnh vị trí" onPress={onEdit} />}
    {draft.selection && !usable && <ScreenMessage message="Cặp Hub đã chọn cần xác minh lại. Hãy chọn một cặp hợp lệ." />}
    {result.status === "NO_ELIGIBLE_PAIR" && <ShopCard>
      <Text style={styles.heading}>Chưa tìm thấy cặp kho phù hợp</Text>
      <Text style={styles.body}>{live ? "Chưa có cặp kho trực tiếp khả dụng." : "Không có cặp kho trực tiếp hợp lệ trong bộ dữ liệu mẫu cho yêu cầu này."}</Text>
      {live ? <ShopButton label="Tải lại danh mục" onPress={onRetry} /> : <ShopButton label="Sửa địa chỉ" onPress={onEdit} />}
    </ShopCard>}
    {result.status === "INVALID_CATALOG" && <ShopCard>
      <ScreenMessage message={live ? "Danh mục kho chưa sẵn sàng. Vui lòng thử lại." : "Danh mục Hub mẫu không đồng nhất. Vui lòng thử lại."} />
      <ShopButton label="Thử lại danh mục" onPress={onRetry} />
    </ShopCard>}
    {!live && result.status === "RANKING_UNAVAILABLE" && <ShopCard>
      <Text style={styles.heading}>Chưa xác minh tọa độ</Text>
      <Text style={styles.body}>Không thể xếp hạng theo khoảng cách. Bạn có thể chọn một cặp mẫu đã được xác minh hoặc sửa địa chỉ.</Text>
      <ShopButton label="Sửa địa chỉ" onPress={onEdit} />
    </ShopCard>}
    {pairs.map((pair, index) => {
      const ranked = "accessMeters" in pair ? pair : undefined;
      const chosen = usable && pair.sourceId === draft.selection?.pair.sourceId && pair.destinationId === draft.selection?.pair.destinationId;
      const title = hubName(pair.sourceId, catalog) + " → " + hubName(pair.destinationId, catalog);
      return <ShopCard key={pair.sourceId + ":" + pair.destinationId}>
        {result.status === "RANKED" && <Text style={styles.badge}>{index === 0 ? "Đề xuất" : "Phương án thay thế"}</Text>}
        <ShopRoute source={hubName(pair.sourceId, catalog)} destination={hubName(pair.destinationId, catalog)} />
        {ranked && <>
          <Text style={styles.meta}>Người gửi → kho nguồn · {nf.format(ranked.sourceMeters / 1000)} km</Text>
          <Text style={styles.meta}>Kho đích → người nhận · {nf.format(ranked.destinationMeters / 1000)} km</Text>
          <Text style={styles.body}>Tổng khoảng cách địa lý ước tính · {nf.format(ranked.accessMeters / 1000)} km</Text>
        </>}
        <ShopButton label={chosen ? "Đã chọn" : "Chọn " + title} displayLabel={chosen ? "Đã chọn" : "Chọn tuyến"} onPress={() => onSelect(pair)} primary={chosen} disabled={chosen} />
      </ShopCard>;
    })}
  </>;
}

function NetworkNotice({ catalog, pairs, pins }: { catalog: HubCatalog; pairs: Pair[]; pins: Pins }) {
  const gap = destinationGap(catalog, pairs, pins);
  if (!gap) return null;
  return <Text accessibilityRole="alert" style={styles.body}>
    Kho gần người nhận nhất · {gap.destination.name} ({nf.format(gap.destination.meters / 1000)} km).
    {gap.origin ? " Chưa có tuyến trực tiếp từ kho gần người gửi nhất (" + gap.origin.name + ") đến đây."
      : " Chưa có tuyến trực tiếp phù hợp đến kho này."}
    {pairs.length > 0 && " Hãy kiểm tra khoảng cách trước khi chọn tuyến khác."}
  </Text>;
}

const fields = [
  { key: "name", label: "Tên hàng", length: 80, keyboard: "default" },
  { key: "quantity", label: "Số lượng kiện", length: 8, keyboard: "number-pad" },
  { key: "length", label: "Dài (cm)", length: 10, keyboard: "decimal-pad" },
  { key: "width", label: "Rộng (cm)", length: 10, keyboard: "decimal-pad" },
  { key: "height", label: "Cao (cm)", length: 10, keyboard: "decimal-pad" },
  { key: "weight", label: "Khối lượng mỗi kiện (kg)", length: 10, keyboard: "decimal-pad" },
] as const;

export function PackageStep({ lines, manifest, showErrors, live, onChange, onRemove, onAdd, onSamples }: {
  lines: readonly DraftLineInput[]; live?: boolean; manifest?: readonly NormalizedLine[]; showErrors: boolean;
  onChange: (line: DraftLineInput) => void; onRemove: (id: string) => void; onAdd: () => void; onSamples?: () => void;
}) {
  return <>
    <Text style={styles.meta}>Giới hạn khai báo · {limits.lines} nhóm hàng, {limits.quantity} kiện mỗi nhóm, {limits.dimensionCm} cm mỗi chiều và {limits.weightKg} kg mỗi kiện.</Text>
    <ShopButton label="Thêm nhóm hàng" onPress={onAdd} disabled={lines.length >= limits.lines} />
    {!lines.length && onSamples && <ShopButton label="Nạp 3 dòng mẫu" onPress={onSamples} />}
    {showErrors && !lines.length && <ScreenMessage message="Thêm ít nhất một nhóm hàng." />}
    {lines.map((line, index) => {
      const issues = normalizeLine(line).issues;
      return <ShopCard key={line.id}>
        <ShopHeading icon="parcel" title={"Nhóm hàng " + (index + 1)} />
        {fields.slice(0, 2).map(field => <Field key={field.key} label={field.label} group={index + 1}
          value={line[field.key]} onChange={value => onChange({ ...line, [field.key]: value })}
          error={showErrors ? issues[field.key] : undefined} maxLength={field.length} keyboardType={field.keyboard} />)}
        {live && <Field label="Kiểu đóng gói" group={index + 1} value={line.packageType ?? ""}
          onChange={packageType => onChange({ ...line, packageType })} maxLength={50}
          error={showErrors && !line.packageType?.trim() ? "Nhập kiểu đóng gói." : undefined} />}
        <View style={local.fieldsGrid}>
          {fields.slice(2).map(field => <View key={field.key} style={local.numericField}>
            <Field label={field.label} group={index + 1} value={line[field.key]}
              onChange={value => onChange({ ...line, [field.key]: value })}
              error={showErrors ? issues[field.key] : undefined} maxLength={field.length} keyboardType={field.keyboard} />
          </View>)}
        </View>
        <ShopButton label={"Xóa nhóm " + (index + 1)} onPress={() => onRemove(line.id)} />
      </ShopCard>;
    })}
    {manifest && <Totals lines={manifest} />}
  </>;
}

export function ReviewStep({ draft, manifest, catalog, onEdit, locked }: {
  draft: ShopDraft; catalog: HubCatalog; manifest?: readonly NormalizedLine[];
  onEdit: (step: "ADDRESS" | "HUBS" | "PACKAGES") => void; locked: boolean;
}) {
  const packaging = new Map(draft.lines.map(line => [line.id, line.packageType]));
  return <>
    <ShopCard>
      <ShopHeading icon="pin" title="Địa chỉ đề xuất kho" />
      <Text style={styles.body}>Gửi · {draft.sender.address}</Text>
      <Text style={styles.meta}>{draft.sender.contact} · {draft.sender.phone}</Text>
      <Text style={styles.body}>Người mua · {draft.buyer.address}</Text>
      <Text style={styles.meta}>{draft.buyer.contact} · {draft.buyer.phone}</Text>
      {!locked && <ShopButton label="Sửa địa chỉ" onPress={() => onEdit("ADDRESS")} />}
    </ShopCard>
    <ShopCard>
      <ShopHeading icon="hub" title="Cặp Hub trực tiếp" />
      {draft.selection && <ShopRoute source={hubName(draft.selection.pair.sourceId, catalog)}
        destination={hubName(draft.selection.pair.destinationId, catalog)} />}
      {!locked && <ShopButton label="Sửa cặp Hub" onPress={() => onEdit("HUBS")} />}
    </ShopCard>
    <ShopCard>
      <ShopHeading icon="parcel" title="Khai báo kiện hàng" />
      {manifest?.map(line => <View key={line.id}>
        <Text style={styles.body}>{line.name} · {line.quantity} kiện</Text>
        {packaging.get(line.id) && <Text style={styles.meta}>{packaging.get(line.id)}</Text>}
        <Text style={styles.meta}>{line.dimensionsMm.map(n => nf.format(n / 10)).join(" × ")} cm · {nf.format(line.weightG / 1000)} kg/kiện</Text>
      </View>)}
      {manifest && <Totals lines={manifest} />}
      {!locked && <ShopButton label="Sửa khai báo kiện" onPress={() => onEdit("PACKAGES")} />}
    </ShopCard>
    <Text style={styles.meta}>Ký gửi tại kho nguồn. Kho đích xác nhận thực nhận theo quy trình liên kho.</Text>
  </>;
}

const local = StyleSheet.create({
  field: { gap: spacing.xs },
  fieldsGrid: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  numericField: { flexGrow: 1, flexBasis: "45%", minWidth: 0 },
  error: { ...type.meta, color: colors.danger },
  invalid: { borderColor: colors.danger, borderRadius: radius.control },
});
