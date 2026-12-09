import { IsISO8601, IsUUID } from 'class-validator';

export class ApproveHubVehicleUseDto {
  @IsUUID()
  locationId!: string;

  @IsISO8601({ strict: true })
  warehousePresentSince!: string;
}
