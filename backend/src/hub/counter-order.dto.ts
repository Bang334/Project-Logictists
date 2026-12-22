import { OmitType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { Equals, IsBoolean, IsInt, IsOptional, IsUUID, Matches, Max, Min, ValidateNested } from 'class-validator';
import { ConfirmHubServiceDto, CreateHubOrderDto, HubRequestedPointDto, IntakeDecisionDto } from './hub.dto';

export function counterPhone(value: string) {
  return value.trim().replace(/^\+84/, '0');
}

export const counterPhonePattern = /^0[1-9]\d{8,9}$/;
export const counterServiceConfirmedEvent = 'HUB_COUNTER_SERVICE_CONFIRMED';

export class CounterCustomerQueryDto {
  @Transform(({ value }) => typeof value === 'string' ? counterPhone(value) : value)
  @Matches(counterPhonePattern)
  phone!: string;
}

export class CreateCounterOrderDto extends OmitType(CreateHubOrderDto, [
  'sourceLocationId', 'customerId', 'requestedAddresses', 'pickupServiceDurationMinutes', 'deliveryServiceDurationMinutes',
] as const) {
  @IsOptional() @IsUUID()
  customerId?: string;

  @IsOptional() @ValidateNested() @Type(() => HubRequestedPointDto)
  recipientAddress?: HubRequestedPointDto;

  @IsOptional() @IsInt() @Min(0) @Max(1440)
  pickupServiceDurationMinutes?: number;

  @IsOptional() @IsInt() @Min(0) @Max(1440)
  deliveryServiceDurationMinutes?: number;

  @IsOptional() @IsBoolean()
  createAccount?: boolean;

  @IsOptional() @Equals(true)
  customerIdentityVerified?: true;

  @IsOptional() @Equals(true)
  packagesVerified?: true;
}

export class ConfirmCounterOrderDto extends ConfirmHubServiceDto {
  @Equals(true)
  customerAgreed!: true;
}

export class CounterIntakeDecisionDto extends IntakeDecisionDto {
  @Equals(true)
  customerAgreed!: true;
}
