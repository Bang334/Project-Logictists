import type { Pair } from "./hub-core";

export interface AddressInput {
  readonly address: string;
  readonly contact: string;
  readonly phone: string;
  readonly sampleId?: string;
}
export interface DraftLineInput {
  readonly id: string;
  readonly name: string;
  readonly packageType?: string;
  readonly quantity: string;
  readonly length: string;
  readonly width: string;
  readonly height: string;
  readonly weight: string;
}
export interface HubSelection {
  readonly pair: Pair;
  readonly version: string;
  readonly addressesKey: string;
}
export interface ShopDraft {
  readonly draftId: string;
  readonly editing?: { id: string; number: string; version: number; note?: string; relay?: string; branchId?: string };
  readonly shopId: string;
  readonly sender: AddressInput;
  readonly buyer: AddressInput;
  readonly selection?: HubSelection;
  readonly lines: readonly DraftLineInput[];
  readonly pickupMinutes?: string;
  readonly deliveryMinutes?: string;
}

export function serviceMinutes(input?: string) {
  return input !== undefined && /^\d{1,4}$/.test(input) && Number(input) <= 1440 ? Number(input) : undefined;
}

export const limits = { lines: 10, quantity: 20, dimensionCm: 300, weightKg: 100 } as const;
export const emptyAddress: AddressInput = { address: "", contact: "", phone: "" };

export function blankLine(id: string): DraftLineInput {
  return { id, name: "", quantity: "", length: "", width: "", height: "", weight: "" };
}

export const sampleLines: readonly Omit<DraftLineInput, "id">[] = [
  { name: "Thùng quần áo", quantity: "1", length: "60", width: "40", height: "40", weight: "18" },
  { name: "Giày thể thao", quantity: "1", length: "50", width: "35", height: "30", weight: "12,5" },
  { name: "Ví da và thắt lưng", quantity: "1", length: "40", width: "30", height: "25", weight: "18" },
];

export function setDraftLine(lines: readonly DraftLineInput[], input: DraftLineInput) {
  return lines.some(item => item.id === input.id)
    ? lines.map(item => item.id === input.id ? input : item)
    : [...lines, input];
}

export function addressIssues(input: AddressInput) {
  return {
    address: input.address.trim().length >= 5 && input.address.trim().length <= 160 ? ""
      : "Nhập địa chỉ từ 5 đến 160 ký tự.",
    contact: input.contact.trim().length >= 2 && input.contact.trim().length <= 80 ? ""
      : "Nhập tên liên hệ từ 2 đến 80 ký tự.",
    phone: /^\+?[0-9]{9,15}$/.test(input.phone.trim()) ? "" : "Nhập số điện thoại từ 9 đến 15 chữ số.",
  };
}

export const validAddress = (input: AddressInput) => Object.values(addressIssues(input)).every(issue => !issue);

function scaledNumber(input: string, decimalPlaces: number, max: number) {
  const parts = /^(\d{1,3})(?:[.,](\d{1,3}))?$/.exec(input.trim());
  if (!parts || (parts[2]?.length ?? 0) > decimalPlaces) return undefined;
  const scale = 10 ** decimalPlaces;
  const amount = Number(parts[1]) * scale + Number((parts[2] ?? "").padEnd(decimalPlaces, "0"));
  return amount > 0 && amount <= max * scale ? amount : undefined;
}

export function normalizeLine(input: DraftLineInput) {
  const name = input.name.trim();
  const quantity = scaledNumber(input.quantity, 0, limits.quantity);
  const lengthMm = scaledNumber(input.length, 1, limits.dimensionCm);
  const widthMm = scaledNumber(input.width, 1, limits.dimensionCm);
  const heightMm = scaledNumber(input.height, 1, limits.dimensionCm);
  const weightG = scaledNumber(input.weight, 3, limits.weightKg);
  const issues = {
    name: input.id.trim() && name && name.length <= 80 ? "" : "Nhập tên dòng, tối đa 80 ký tự.",
    quantity: quantity ? "" : "Nhập số nguyên từ 1 đến 20.",
    length: lengthMm ? "" : "Nhập chiều dài dương, tối đa 300 cm, 1 chữ số thập phân.",
    width: widthMm ? "" : "Nhập chiều rộng dương, tối đa 300 cm, 1 chữ số thập phân.",
    height: heightMm ? "" : "Nhập chiều cao dương, tối đa 300 cm, 1 chữ số thập phân.",
    weight: weightG ? "" : "Nhập khối lượng dương tối đa 100 kg, 3 chữ số thập phân.",
  };
  const line = !issues.name && quantity && lengthMm && widthMm && heightMm && weightG ? {
    id: input.id, name, quantity, dimensionsMm: [lengthMm, widthMm, heightMm] as const, weightG,
  } : undefined;
  return { issues, line };
}

export type NormalizedLine = NonNullable<ReturnType<typeof normalizeLine>["line"]>;

export function normalizeManifest(lines: readonly DraftLineInput[]) {
  if (!lines.length || lines.length > limits.lines || new Set(lines.map(line => line.id)).size !== lines.length) return;
  const manifest: NormalizedLine[] = [];
  for (const input of lines) {
    const { line } = normalizeLine(input);
    if (!line) return;
    manifest.push(line);
  }
  return manifest;
}

export function manifestTotals(lines: readonly NormalizedLine[]) {
  let quantity = 0, weightG = 0, volumeMm3 = 0;
  for (const line of lines) {
    const [l, w, h] = line.dimensionsMm;
    quantity += line.quantity;
    weightG += line.quantity * line.weightG;
    volumeMm3 += line.quantity * l * w * h;
  }
  return { quantity, weightKg: weightG / 1000, volumeM3: volumeMm3 / 1_000_000_000 };
}
