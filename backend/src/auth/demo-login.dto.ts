import { IsIn } from 'class-validator';

export const DEMO_ACCOUNTS = {
  ADMIN: 'admin',
  BRANCH_DISPATCH_LEAD: 'hcm_lead',
  TRANSPORT_DISPATCHER: 'hcm_transport',
  WAREHOUSE_OPERATOR: 'hcm_warehouse',
} as const;
export type DemoRole = keyof typeof DEMO_ACCOUNTS;

export class DemoLoginDto {
  @IsIn(Object.keys(DEMO_ACCOUNTS))
  role!: DemoRole;
}
