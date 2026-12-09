export const DEMO_ROLES = ['ADMIN', 'BRANCH_DISPATCH_LEAD', 'TRANSPORT_DISPATCHER', 'WAREHOUSE_OPERATOR'] as const;
export type DemoRole = typeof DEMO_ROLES[number];
export interface DemoAccount { role: DemoRole; username: string }
export function parseDemoAccounts(value: unknown): DemoAccount[] {
  if (!Array.isArray(value)) throw new Error('Danh sách demo không hợp lệ');
  const seen = new Set<string>();
  return value.map((item: unknown) => {
    if (!item || typeof item !== 'object' || !('role' in item) ||
      !DEMO_ROLES.some(role => role === item.role) || !('username' in item) ||
      typeof item.username !== 'string' || !item.username.trim() || seen.has(String(item.role))) {
      throw new Error('Tài khoản demo không hợp lệ');
    }
    seen.add(String(item.role));
    return { role: item.role as DemoRole, username: item.username };
  });
}
