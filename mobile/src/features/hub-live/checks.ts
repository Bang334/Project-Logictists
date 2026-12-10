export function ensure(condition: unknown, code: string): asserts condition {
  if (!condition) throw new Error(code);
}
export function object(value: unknown): Record<string, unknown> {
  ensure(typeof value === "object" && value !== null && !Array.isArray(value), "OBJECT_REQUIRED");
  return value as Record<string, unknown>;
}
export function text(value: unknown): string {
  ensure(typeof value === "string" && value.trim().length, "TEXT_REQUIRED");
  return value;
}
export function integer(value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  ensure(typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max, "INTEGER_RANGE");
  return value;
}
export function finite(value: unknown, max: number): number {
  ensure(typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= max, "NUMBER_RANGE");
  return value;
}
export function choices<const T extends readonly string[]>(value: unknown, allowed: T): T[number] {
  ensure(typeof value === "string" && allowed.includes(value), "UNKNOWN_ENUM");
  return value;
}
export function time(value: unknown): string {
  const iso = text(value);
  ensure(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(iso) &&
    Number.isFinite(Date.parse(iso)), "INVALID_TIMESTAMP");
  return iso;
}
export function nullable<T>(value: unknown, read: (value: unknown) => T): T | null {
  return value === null ? null : read(value);
}
export function list<T>(value: unknown, read: (value: unknown) => T): T[] {
  ensure(Array.isArray(value), "ARRAY_REQUIRED");
  return value.map(read);
}
export function unique<T>(values: T[], identity: (value: T) => string): T[] {
  ensure(new Set(values.map(identity)).size === values.length, "DUPLICATE_ID");
  return values;
}
export function page<T extends { id: string }>(value: unknown, read: (value: unknown) => T) {
  const dto = object(value);
  const size = integer(dto.pageSize, 1, 100), total = integer(dto.total);
  const items = unique(list(dto.items, read), item => item.id);
  ensure(items.length <= size && items.length <= total, "INVALID_PAGE");
  return { items, total, page: integer(dto.page, 1, 100000), pageSize: size };
}
export const tripStatuses = ["DRAFT", "PLANNED", "DISPATCHED", "IN_PROGRESS", "COMPLETED", "CANCELLED"] as const;
export const stopTypes = ["PICKUP", "DELIVERY", "DEPOT_START", "DEPOT_END"] as const;
export const stopStatuses = ["PENDING", "ARRIVED", "COMPLETED", "SKIPPED"] as const;
