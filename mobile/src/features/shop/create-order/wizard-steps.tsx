import { StyleSheet, Text, TextInput, View } from "react-native";
import { driverTheme } from "../../../shared/theme/driver-theme";
import { ScreenMessage } from "../../../shared/components/ScreenMessage";
import { ShopButton, ShopCard, styles } from "../shop-ui";
import { addressIssues, limits, manifestTotals, normalizeLine } from "./draft";
import type { AddressInput, DraftLineInput, NormalizedLine, ShopDraft } from "./draft";
import { addressSamples, availablePairs, hubName, recommendForDraft } from "./hub-fixture";
import type { Pair } from "./hub-core";

const { colors, spacing, radius, type } = driverTheme;
const nf = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 3 });
export function Totals({ lines }: { lines: readonly NormalizedLine[] }) {
  const totals = manifestTotals(lines);
  return <View style={styles.timeline}>
    <Text accessibilityRole="header" style={styles.heading}>Tổng khai báo</Text>
    <Text style={styles.body}>{totals.quantity} kiện · {nf.format(totals.weightKg)} kg · {nf.format(totals.volumeM3)} m³</Text>
  </View>;
}

function Field({ label, value, onChange, error, keyboardType, maxLength }: {
  label: string; value: string; onChange: (value: string) => void; error?: string; maxLength: number;
  keyboardType?: "default" | "phone-pad" | "number-pad" | "decimal-pad";
}) {
  return <View style={local.field}>
    <Text style={styles.meta}>{label}</Text>
    <TextInput accessibilityLabel={label} value={value} onChangeText={onChange} style={[
      styles.input, error && local.invalid,
    ]} maxLength={maxLength} keyboardType={keyboardType ?? "default"} autoCorrect={false} />
    {Boolean(error) && <Text accessibilityRole="alert" style={local.error}>{error}</Text>}
  </View>;
}

export function AddressStep({ draft, showErrors, onChange }: {
  draft: ShopDraft; showErrors: boolean; onChange: (side: "sender" | "buyer", address: AddressInput) => void;
}) {
  return <>
    <Text style={styles.meta}>Hai địa chỉ chỉ dùng để đề xuất kho. Vận chuyển bắt đầu tại kho nguồn và kết thúc tại kho đích.</Text>
    {(["sender", "buyer"] as const).map(side => {
      const value = draft[side], issues = addressIssues(value);
      const title = side === "sender" ? "Địa chỉ gửi" : "Địa chỉ người mua";
      const sample = addressSamples[side].find(item => item.sampleId === value.sampleId && item.address === value.address.trim());
      return <ShopCard key={side}>
        <Text accessibilityRole="header" style={styles.heading}>{title}</Text>
        {addressSamples[side].map(item => <ShopButton key={item.sampleId}
          label={"Dùng mẫu " + item.address}
          onPress={() => onChange(side, { sampleId: item.sampleId, address: item.address, contact: item.contact, phone: item.phone })} />)}
        <Field label={title} value={value.address} onChange={address => onChange(side, { ...value, address, sampleId: undefined })}
          error={showErrors ? issues.address : undefined} maxLength={160} />
        <Field label={side === "sender" ? "Liên hệ người gửi" : "Liên hệ người mua"} value={value.contact}
          onChange={contact => onChange(side, { ...value, contact })} error={showErrors ? issues.contact : undefined} maxLength={80} />
        <Field label={side === "sender" ? "Điện thoại người gửi" : "Điện thoại người mua"} value={value.phone}
          onChange={phone => onChange(side, { ...value, phone })} error={showErrors ? issues.phone : undefined}
          maxLength={16} keyboardType="phone-pad" />
        <Text style={styles.meta}>{sample ? "Tọa độ từ bộ địa chỉ mẫu" : "Chưa xác minh tọa độ"}</Text>
      </ShopCard>;
    })}
  </>;
}

export function HubStep({ draft, result, usable, onSelect, onEdit, onRetry }: {
  draft: ShopDraft; result: ReturnType<typeof recommendForDraft>; usable: boolean;
  onSelect: (pair: Pair) => void; onEdit: () => void; onRetry: () => void;
}) {
  const pairs = availablePairs(result);
  return <>
    <Text style={styles.meta}>Cặp kho trực tiếp được lọc theo dữ liệu QA hiện có. Năng lực sẽ được kiểm tra lại sau khi khai kiện.</Text>
    {draft.selection && !usable && <ScreenMessage message="Cặp Hub đã chọn cần xác minh lại. Hãy chọn một cặp hợp lệ." />}
    {result.status === "NO_ELIGIBLE_PAIR" && <ShopCard>
      <Text style={styles.heading}>Chưa tìm thấy cặp kho phù hợp</Text>
      <Text style={styles.body}>Không có cặp kho trực tiếp hợp lệ trong bộ dữ liệu mẫu cho yêu cầu này.</Text>
      <ShopButton label="Sửa địa chỉ" onPress={onEdit} />
    </ShopCard>}
    {result.status === "INVALID_CATALOG" && <ShopCard>
      <ScreenMessage message="Danh mục Hub mẫu không đồng nhất. Vui lòng thử lại." />
      <ShopButton label="Thử lại danh mục" onPress={onRetry} />
    </ShopCard>}
    {result.status === "RANKING_UNAVAILABLE" && <ShopCard>
      <Text style={styles.heading}>Chưa xác minh tọa độ</Text>
      <Text style={styles.body}>Không thể xếp hạng theo khoảng cách. Bạn có thể chọn một cặp mẫu đã được xác minh hoặc sửa địa chỉ.</Text>
      <ShopButton label="Sửa địa chỉ" onPress={onEdit} />
    </ShopCard>}
    {pairs.map((pair, index) => {
      const chosen = usable && pair.sourceId === draft.selection?.pair.sourceId && pair.destinationId === draft.selection?.pair.destinationId;
      const title = hubName(pair.sourceId) + " → " + hubName(pair.destinationId);
      return <ShopCard key={pair.sourceId + ":" + pair.destinationId}>
        <Text style={styles.badge}>{result.status !== "RANKED" ? "Cặp hợp lệ · Chưa xếp hạng" : index === 0 ? "Đề xuất" : "Phương án thay thế"}</Text>
        <Text style={styles.heading}>{title}</Text>
        {"accessMeters" in pair && typeof pair.accessMeters === "number" &&
          <Text style={styles.meta}>Khoảng cách địa lý tiếp cận ước tính · {nf.format(pair.accessMeters / 1000)} km</Text>}
        <ShopButton label={chosen ? "Đã chọn" : "Chọn " + title} onPress={() => onSelect(pair)} primary={chosen} disabled={chosen} />
      </ShopCard>;
    })}
  </>;
}

const fields = [
  { key: "name", label: "Tên hàng", length: 80, keyboard: "default" },
  { key: "quantity", label: "Số lượng", length: 8, keyboard: "number-pad" },
  { key: "length", label: "Dài (cm)", length: 10, keyboard: "decimal-pad" },
  { key: "width", label: "Rộng (cm)", length: 10, keyboard: "decimal-pad" },
  { key: "height", label: "Cao (cm)", length: 10, keyboard: "decimal-pad" },
  { key: "weight", label: "Kg mỗi kiện", length: 10, keyboard: "decimal-pad" },
] as const;

export function PackageStep({ lines, manifest, showErrors, onChange, onRemove, onAdd, onSamples }: {
  lines: readonly DraftLineInput[]; manifest?: readonly NormalizedLine[]; showErrors: boolean;
  onChange: (line: DraftLineInput) => void; onRemove: (id: string) => void; onAdd: () => void; onSamples?: () => void;
}) {
  return <>
    <Text style={styles.meta}>Giới hạn khai báo · {limits.lines} dòng, {limits.quantity} kiện mỗi dòng, {limits.dimensionCm} cm mỗi chiều và {limits.weightKg} kg mỗi kiện.</Text>
    <ShopButton label="Thêm dòng khai báo" onPress={onAdd} disabled={lines.length >= limits.lines} />
    {!lines.length && onSamples && <ShopButton label="Nạp 3 dòng mẫu" onPress={onSamples} />}
    {showErrors && !lines.length && <ScreenMessage message="Thêm ít nhất một dòng khai báo." />}
    {lines.map((line, index) => {
      const issues = normalizeLine(line).issues;
      return <ShopCard key={line.id}>
        <Text accessibilityRole="header" style={styles.heading}>Dòng {index + 1}</Text>
        {fields.slice(0, 2).map(field => <Field key={field.key} label={field.label + ", dòng " + (index + 1)}
          value={line[field.key]} onChange={value => onChange({ ...line, [field.key]: value })}
          error={showErrors ? issues[field.key] : undefined} maxLength={field.length} keyboardType={field.keyboard} />)}
        <View style={local.fieldsGrid}>
          {fields.slice(2).map(field => <View key={field.key} style={local.numericField}>
            <Field label={field.label + ", dòng " + (index + 1)} value={line[field.key]}
              onChange={value => onChange({ ...line, [field.key]: value })}
              error={showErrors ? issues[field.key] : undefined} maxLength={field.length} keyboardType={field.keyboard} />
          </View>)}
        </View>
        <ShopButton label={"Xóa dòng " + (index + 1)} onPress={() => onRemove(line.id)} />
      </ShopCard>;
    })}
    {manifest && <Totals lines={manifest} />}
  </>;
}

export function ReviewStep({ draft, manifest, onEdit, locked }: {
  draft: ShopDraft; manifest?: readonly NormalizedLine[];
  onEdit: (step: "ADDRESS" | "HUBS" | "PACKAGES") => void; locked: boolean;
}) {
  return <>
    <ShopCard>
      <Text accessibilityRole="header" style={styles.heading}>Địa chỉ đề xuất kho</Text>
      <Text style={styles.body}>Gửi · {draft.sender.address}</Text>
      <Text style={styles.meta}>{draft.sender.contact} · {draft.sender.phone}</Text>
      <Text style={styles.body}>Người mua · {draft.buyer.address}</Text>
      <Text style={styles.meta}>{draft.buyer.contact} · {draft.buyer.phone}</Text>
      {!locked && <ShopButton label="Sửa địa chỉ" onPress={() => onEdit("ADDRESS")} />}
    </ShopCard>
    <ShopCard>
      <Text accessibilityRole="header" style={styles.heading}>Cặp Hub trực tiếp</Text>
      {draft.selection && <Text style={styles.body}>{hubName(draft.selection.pair.sourceId)} → {hubName(draft.selection.pair.destinationId)}</Text>}
      {!locked && <ShopButton label="Sửa cặp Hub" onPress={() => onEdit("HUBS")} />}
    </ShopCard>
    <ShopCard>
      <Text accessibilityRole="header" style={styles.heading}>Khai báo kiện hàng</Text>
      {manifest?.map(line => <View key={line.id}>
        <Text style={styles.body}>{line.name} · {line.quantity} kiện</Text>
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
