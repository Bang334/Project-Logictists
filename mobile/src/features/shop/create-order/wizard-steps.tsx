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

function Field({ label, multiline, group, value, onChange, error, keyboardType, maxLength }: {
  multiline?: boolean; group?: number; label: string; value: string; onChange: (value: string) => void; error?: string; maxLength: number;
  keyboardType?: "default" | "phone-pad" | "number-pad" | "decimal-pad";
}) {
  return <View style={local.field}>
    <Text style={styles.meta}>{label}</Text>
    <TextInput multiline={multiline} submitBehavior={multiline ? "blurAndSubmit" : undefined} accessibilityLabel={group ? label + ", nhóm " + group : label} value={value} onChangeText={onChange} style={[
      styles.input, error && local.invalid,
    ]} maxLength={maxLength} keyboardType={keyboardType ?? "default"} autoCorrect={false} />
    {Boolean(error) && <Text accessibilityRole="alert" style={local.error}>{error}</Text>}
  </View>;
}

export function AddressStep({ provider, draft, showErrors, live, landmarks, onChange, pins, onPin }: PinProps & {
  provider?: import("./address-provider").AddressProvider;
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
      const field = <Field multiline label={title} value={value.address}
        onChange={address => onChange(side, { ...value, address: address.replace(/[\r\n]+/g, " "), sampleId: undefined })}
        error={showErrors ? issues.address : undefined} maxLength={160} />;
      return <ShopCard key={side}>
        <ShopHeading icon="pin" title={side === "sender" ? "Người gửi" : "Người nhận"} />
        {!live && addressSamples[side].map(item => <ShopButton key={item.sampleId}
          label={"Dùng mẫu " + item.address}
          onPress={() => onChange(side, { sampleId: item.sampleId, address: item.address, contact: item.contact, phone: item.phone })} />)}
        {draft.editing && !draft.editing.replaceAddresses
          ? <Text style={styles.meta}>{side === "sender" ? "Kho gửi" : "Kho nhận"} · {value.address}</Text>
          : live && onPin ? <AddressLocation provider={provider} key={JSON.stringify([draft.draftId, side])}
            side={side} onText={address => onChange(side,{...value,address,sampleId:undefined})}
            address={value.address} point={pins?.[side]} onChange={point => onPin(side, point)}>
            {field}
          </AddressLocation> : field}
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
  const [explain,setExplain] = useState(false);
  const [localPins, setLocal] = useState<Pins>({});
  const [manual,setManual] = useState(false);
  const [filter, setFilter] = useState("");
  const live = catalog.source === "LIVE";
  const { sender, buyer } = live && (!draft.editing || draft.editing.replaceAddresses) ? pins ?? localPins : {};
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
  const saved = draft.editing && !draft.editing.replaceAddresses ? draft.selection?.pair : undefined;
  const retained = saved && pairs.find(p => p.sourceId === saved.sourceId && p.destinationId === saved.destinationId);
  const query = foldHubName(filter);
  const [from, to] = query.split(">").map(part => part.trim());
  const matches = query ? pairs.filter(p => {
    const origin = foldHubName(hubName(p.sourceId, catalog));
    const destination = foldHubName(hubName(p.destinationId, catalog));
    return to === undefined ? origin.includes(from) || destination.includes(from)
      : origin.includes(from) && destination.includes(to);
  }) : [];
  const best = retained ?? (result.status === "RANKED" && !manual ? result.recommended :
    pairs.length === 1 ? pairs[0] : matches.length === 1 ? matches[0] : undefined);
  const receiving = (id: string) => catalog.catalog.hubs.find(h => h.id === id)?.receivingFull === false
    ? "Đang tiếp nhận" : "Chưa rõ trạng thái";
  const visible: (Pair | RankedPair)[] = live ? best ? [best] : [] : pairs;
  return <>
    {canSearch && pairs.length > 0 && <>
      {!sender && publicLandmark(draft.sender.address) ? <PlacePicker key="sender" side="người gửi" address={draft.sender.address}
        lookup={canSearch} onConfirm={place => change("sender", place)} />
        : <PlacePicker key="buyer" side="người nhận" address={draft.buyer.address}
          lookup={canSearch} onConfirm={place => change("buyer", place)} />}
      <Text style={styles.meta}>Địa danh · © OpenStreetMap contributors (ODbL)</Text>
    </>}
    {live && (result.status === "RANKING_UNAVAILABLE" || manual) && !retained && pairs.length > 1 && <>
      {!manual && <Text style={styles.meta}>Chưa đủ hai vị trí để xếp hạng. Hãy xác nhận ghim hoặc tìm tuyến thủ công theo tên kho.</Text>}
      <Text style={styles.meta}>Có thể gõ không dấu, ví dụ Sóng Thần &gt; Đức Trọng.</Text>
      <TextInput accessibilityLabel="Tìm tuyến theo tên kho" style={styles.body} value={filter}
        placeholder="Tên kho hoặc nguồn > đích" onChangeText={setFilter} />
      {!!query && matches.length > 1 && matches.slice(0,5).map(pair => {
        const label = hubName(pair.sourceId,catalog) + " > " + hubName(pair.destinationId,catalog);
        return <ShopButton key={pair.sourceId + ":" + pair.destinationId} label={label} onPress={() => setFilter(label)} />;
      })}
      {!!query && !best && <Text style={styles.meta}>{matches.length ? "Hãy nhập tên cụ thể hơn." : "Không tìm thấy tuyến phù hợp."}</Text>}
      <ShopButton label="Thử lại danh mục" onPress={onRetry} />
    </>}
    {draft.selection && !usable && <ScreenMessage message="Cặp kho đã chọn cần xác minh lại." />}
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
    {visible.map((pair, index) => {
      const ranked = "accessMeters" in pair ? pair : undefined;
      const chosen = usable && pair.sourceId === draft.selection?.pair.sourceId && pair.destinationId === draft.selection?.pair.destinationId;
      const title = hubName(pair.sourceId, catalog) + " → " + hubName(pair.destinationId, catalog);
      return <ShopCard key={pair.sourceId + ":" + pair.destinationId}>
        {live && <>
          <Text style={styles.heading}>{retained ? "Cặp kho đã lưu" : (result.status === "RANKED" && !manual) || pairs.length === 1 ? "Phương án được đề xuất" : "Tuyến tìm thủ công"}</Text>
          <Text style={styles.meta}>{draft.editing?.relay ? "Qua kho trung chuyển " + hubName(draft.editing.relay, catalog) : "Tuyến trực tiếp có hiệu lực"}</Text>
          <Text style={styles.meta}>Gửi · {receiving(pair.sourceId)} · Nhận · {receiving(pair.destinationId)}</Text>
        </>}
        {!live && result.status === "RANKED" && <Text style={styles.badge}>{index === 0 ? "Đề xuất" : "Phương án thay thế"}</Text>}
        <ShopRoute source={hubName(pair.sourceId, catalog)} destination={hubName(pair.destinationId, catalog)} />
        {ranked && <>
          <Text style={styles.meta}>Người gửi → kho nguồn · {nf.format(ranked.sourceMeters / 1000)} km</Text>
          <Text style={styles.meta}>Kho đích → người nhận · {nf.format(ranked.destinationMeters / 1000)} km</Text>
          <Text style={styles.body}>Khoảng cách đường chim bay · Tổng khoảng cách địa lý {nf.format(ranked.accessMeters / 1000)} km</Text>
        </>}
        {live ? <ShopButton primary label="Xác nhận cặp kho và tiếp tục" onPress={() => onSelect(pair)} /> :
        <ShopButton label={chosen ? "Đã chọn" : "Chọn " + title} displayLabel={chosen ? "Đã chọn" : "Chọn tuyến"} onPress={() => onSelect(pair)} primary={chosen} disabled={chosen} />}
          {live && !manual && ranked && <ShopButton label={explain ? "Ẩn giải thích" : "Vì sao chọn cặp kho này?"} onPress={() => setExplain(v => !v)} />}
          {live && !manual && ranked && explain && <Text style={styles.meta}>Xếp theo tổng khoảng cách đường chim bay ở hai đầu trong các tuyến phù hợp. Không phải quãng đường xe chạy hoặc báo giá.</Text>}
      </ShopCard>;
    })}
    {live && !manual && result.status !== "INVALID_CATALOG" && buyer && <NetworkNotice catalog={catalog} pairs={pairs} pins={{ sender, buyer }} />}
    {live && !retained && pairs.length > 1 && result.status === "RANKED" &&
      <ShopButton label={manual ? "Quay lại cặp kho đề xuất" : "Tìm tuyến khác"} onPress={() => {setFilter("");setManual(!manual);}} />}
    {live && (!draft.editing || draft.editing.replaceAddresses) && <ShopButton label="Chỉnh vị trí" onPress={onEdit} />}
  </>;
}

function NetworkNotice({ catalog, pairs, pins }: { catalog: HubCatalog; pairs: Pair[]; pins: Pins }) {
  const gap = destinationGap(catalog, pairs, pins);
  if (!gap) return null;
  return <Text accessibilityRole="alert" style={styles.body}>
    Kho gần người nhận nhất · {gap.destination.name} ({nf.format(gap.destination.meters / 1000)} km).
    {gap.origin ? " Chưa có tuyến trực tiếp từ kho gần người gửi nhất (" + gap.origin.name + ") đến đây."
      : " Chưa có tuyến trực tiếp phù hợp đến kho này."}
    {pairs.length > 0 && " Hãy kiểm tra khoảng cách trước khi xác nhận."}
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
  const saved = draft.editing && !draft.editing.replaceAddresses ? draft.editing.requestedText : undefined;
  const packaging = new Map(draft.lines.map(line => [line.id, line.packageType]));
  return <>
    <ShopCard>
      <ShopHeading icon="pin" title={saved ? "Địa chỉ đã lưu · giữ nguyên" : "Địa chỉ đề xuất kho"} />
      <Text style={styles.body}>Gửi · {saved ? saved.sender || "Chưa cung cấp" : draft.sender.address}</Text>
      <Text style={styles.meta}>{draft.sender.contact} · {draft.sender.phone}</Text>
      <Text style={styles.body}>Người mua · {saved ? saved.buyer || "Chưa cung cấp" : draft.buyer.address}</Text>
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

export function foldHubName(value: string) {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/đ/g,"d").trim().replace(/\s+/g," ");
}
