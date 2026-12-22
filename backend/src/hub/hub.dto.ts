import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsDefined, IsEmail, IsEnum, IsIn, IsISO8601, IsInt, IsNotEmpty, IsNumber, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { OrderStatus, PackageStatus, TransportReviewStatus, WarehousePackageCondition, WarehouseReceiptResult, WarehouseReceiptType } from '@prisma/client';
import { CreateOrderItemDto } from '../orders/dto/create-order.dto';

export class HubContactDto {
  @IsString() @IsNotEmpty() @MaxLength(150) name!: string;
  @IsString() @IsNotEmpty() @MaxLength(50) phone!: string;
  @IsOptional() @IsEmail() @MaxLength(254) email?: string;
}
export class HubRequestedPointDto {
  @IsString() @Matches(/\S/) @MaxLength(500) address!: string;
  @IsNumber() @Min(-90) @Max(90) latitude!: number;
  @IsNumber() @Min(-180) @Max(180) longitude!: number;
}
export class HubRequestedAddressesDto {
  @IsDefined() @ValidateNested() @Type(() => HubRequestedPointDto) sender!: HubRequestedPointDto;
  @IsDefined() @ValidateNested() @Type(() => HubRequestedPointDto) recipient!: HubRequestedPointDto;
}
export class CreateHubOrderDto {
  @IsOptional() @ValidateNested() @Type(() => HubRequestedAddressesDto) requestedAddresses?: HubRequestedAddressesDto;
  @IsOptional() @IsUUID() relayLocationId?: string | null;
  @IsUUID() customerId!: string;
  @IsUUID() sourceLocationId!: string;
  @IsUUID() destinationLocationId!: string;
  @IsDefined() @ValidateNested() @Type(() => HubContactDto) sender!: HubContactDto;
  @IsDefined() @ValidateNested() @Type(() => HubContactDto) recipient!: HubContactDto;
  @IsInt() @Min(0) @Max(1440) pickupServiceDurationMinutes!: number;
  @IsInt() @Min(0) @Max(1440) deliveryServiceDurationMinutes!: number;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => CreateOrderItemDto) items!: CreateOrderItemDto[];
  @IsOptional() @IsString() @MaxLength(5000) notes?: string;
}
export class HubVersionDto { @IsInt() @Min(1) version!: number; }
export class ConfirmWarehousePaymentDto extends HubVersionDto {
  @IsInt() @Min(0) @Max(999999999) amountVnd!: number;
}
export class HubCancelDto extends HubVersionDto {
  @IsString() @Matches(/\S/) @MaxLength(2000) reason!: string;
}
export class HubTimestampDto {
  @IsISO8601({ strict: true }) @Matches(/(Z|[+-]\d{2}:\d{2})$/) expectedUpdatedAt!: string;
}
export class VehicleCheckInDto extends HubTimestampDto {}
export class WarehouseReceivingDto extends HubTimestampDto {
  @IsBoolean() full!: boolean;
}
export class WarehouseFreightTariffDto extends HubTimestampDto {
  @IsString() @Matches(/\S/) @MaxLength(100) referenceTripNumber!: string;
  @IsInt() @Min(1) @Max(100000) referenceLoadKg!: number;
  @IsInt() @Min(0) @Max(999999999) minimumVnd!: number;
  @IsInt() @Min(1) @Max(5000) volumetricKgPerM3!: number;
}
export class HubVehicleDoorDto extends VehicleCheckInDto {
  @IsInt() @Min(1) @Max(2147483647) rearDoorWidthMm!: number;
  @IsInt() @Min(1) @Max(2147483647) rearDoorHeightMm!: number;
}
export class HubBranchRegionDto extends VehicleCheckInDto {
  // Foundation seeds use stable ids such as hub-region-north, rather than UUIDs.
  @IsString() @Matches(/\S/) @MaxLength(100) regionId!: string;
}
export class HubWarehouseProvinceDto extends VehicleCheckInDto {
  @IsString() @Matches(/\S/) @MaxLength(20) provinceCode!: string;
}
export class UpdateHubOrderDto extends CreateHubOrderDto { @IsInt() @Min(1) version!: number; }
export class HubWarehouseQuoteDto extends HubVersionDto {
  @IsOptional() @IsUUID() sourceReplacementId?: string;
  @IsOptional() @IsUUID() destinationReplacementId?: string;
}
export class ReviewHubOrderDto extends HubWarehouseQuoteDto {
  @IsEnum(TransportReviewStatus) decision!: TransportReviewStatus;
  @IsOptional() @IsString() @MaxLength(2000) note?: string;
  @IsOptional() @IsInt() @Min(0) @Max(999999999) estimatedAmountVnd?: number;
  @IsOptional() @IsInt() @Min(0) @Max(999999999) expectedAutomaticAmountVnd?: number;
}
export class ConfirmHubServiceDto extends HubVersionDto {
  @IsInt() @Min(0) @Max(999999999) acceptedProtectionFeeVnd!: number;
  @IsOptional() @IsInt() @Min(0) @Max(999999999) acceptedEstimatedAmountVnd?: number;
}
export class HubPageDto {
  @IsOptional() @IsUUID() branchId?: string;
  @Type(() => Number) @IsInt() @Min(1) @Max(100000) page = 1;
  @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize = 25;
}
export class WarehouseQueryDto extends HubPageDto {
  @IsOptional() @IsString() @MaxLength(150) search?: string;
}
export class WarehouseInboundQueryDto extends HubPageDto {
  @IsOptional() @IsIn(['handoff']) view?: 'handoff';
  @IsOptional() @IsString() @MaxLength(100) orderNumber?: string;
}
export class WarehouseVehiclesQueryDto extends HubPageDto {
  @IsOptional() @IsIn(['roster', 'parked', 'parking-overview']) view?: 'roster' | 'parked' | 'parking-overview';
}
export class WarehouseVehicleLookupDto {
  @IsString() @MaxLength(50) @Matches(/^(?=.*[a-z0-9])[a-z0-9 .-]+$/i) plateNumber!: string;
}
export class WarehouseStopsQueryDto extends HubPageDto {
  @IsOptional() @IsIn(['today']) view?: 'today';
  @IsOptional() @IsIn(['trip']) pageBy?: 'trip';
  @IsOptional() @IsString() @Matches(/\S/) @MaxLength(150) packageCode?: string;
}
export class WarehouseDestinationOrderQueryDto {
  @IsString() @Matches(/\S/) @MaxLength(100) orderNumber!: string;
  @IsOptional() @IsIn(['temporary']) view?: 'temporary';
}
export class WarehouseDestinationOrdersQueryDto extends HubPageDto {
  @IsOptional() @IsString() @Matches(/\S/) @MaxLength(100) orderNumber?: string;
  @IsOptional() @IsIn(['temporary']) view?: 'temporary';
}
export class WarehouseReceiptsQueryDto extends HubPageDto {
  @IsOptional() @IsString() @MaxLength(80) receiptNumber?: string;
  @IsOptional() @IsUUID() orderId?: string;
}
export class WarehouseInventoryQueryDto extends HubPageDto {
  @IsOptional() @IsString() @MaxLength(150) packageCode?: string;
}
export class HubOrderQueryDto extends HubPageDto {
  @IsOptional() @IsIn(['FULL']) warehouseReceiving?: 'FULL';
  @IsOptional() @IsString() @MaxLength(150) search?: string;
  @IsOptional() @IsEnum(OrderStatus) status?: OrderStatus;
  @IsOptional() @IsEnum(TransportReviewStatus) reviewStatus?: TransportReviewStatus;
  @IsOptional() @IsEnum(PackageStatus) packageStatus?: PackageStatus;
  @IsOptional() @IsUUID() sourceLocationId?: string;
  @IsOptional() @IsUUID() destinationLocationId?: string;
  @IsOptional() @IsUUID() customerId?: string;
  @IsOptional() @IsUUID() sourceBranchId?: string;
  @IsOptional() @IsISO8601({ strict: true }) @Matches(/(Z|[+-]\d{2}:\d{2})$/) createdFrom?: string;
  @IsOptional() @IsISO8601({ strict: true }) @Matches(/(Z|[+-]\d{2}:\d{2})$/) createdTo?: string;
}
export class HubRouteQueryDto extends HubPageDto {
  @IsOptional() @IsIn(['current', 'all', 'inactive', 'scheduled', 'expired']) status?: 'current' | 'all' | 'inactive' | 'scheduled' | 'expired';
  @IsOptional() @IsUUID() sourceLocationId?: string;
  @IsOptional() @IsUUID() destinationLocationId?: string;
}
export class UpdateServiceRouteDto extends VehicleCheckInDto {
  @IsOptional() @IsBoolean() active?: boolean;
  @IsOptional() @IsISO8601({ strict: true }) @Matches(/(Z|[+-]\d{2}:\d{2})$/) effectiveFrom?: string;
  @IsOptional() @IsISO8601({ strict: true }) @Matches(/(Z|[+-]\d{2}:\d{2})$/) effectiveTo?: string | null;
  @IsString() @Matches(/\S/) @MaxLength(2000) reason!: string;
}
class WarehouseDetailsDto {
  @IsString() @Matches(/\S/) @MaxLength(200) name!: string;
  @IsString() @Matches(/\S/) @MaxLength(1000) address!: string;
  @IsNumber() @Min(-90) @Max(90) latitude!: number;
  @IsNumber() @Min(-180) @Max(180) longitude!: number;
  @IsString() @Matches(/^([01]\d|2[0-3]):[0-5]\d$/) workStartTime!: string;
  @IsString() @Matches(/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/) workEndTime!: string;
}
export class CreateWarehouseDto extends WarehouseDetailsDto {
  @IsUUID() branchId!: string;
  @IsString() @Matches(/^[A-Z0-9_-]{2,40}$/) code!: string;
  @IsString() @IsNotEmpty() @MaxLength(20) provinceCode!: string;
}
export class UpdateWarehouseDto extends WarehouseDetailsDto {
  @IsISO8601({ strict: true }) @Matches(/(Z|[+-]\d{2}:\d{2})$/) expectedUpdatedAt!: string;
}
export class CreateServiceRouteDto {
  @IsUUID() sourceLocationId!: string;
  @IsUUID() destinationLocationId!: string;
  @IsISO8601({ strict: true }) @Matches(/(Z|[+-]\d{2}:\d{2})$/) effectiveFrom!: string;
  @IsOptional() @IsISO8601({ strict: true }) @Matches(/(Z|[+-]\d{2}:\d{2})$/) effectiveTo?: string;
}
export class ReceiptPackageDto {
  @IsUUID() packageId!: string;
  @IsEnum(WarehouseReceiptResult) result!: WarehouseReceiptResult;
  @IsOptional() @IsEnum(WarehousePackageCondition) condition?: WarehousePackageCondition;
  @IsOptional() @IsInt() @Min(1) @Max(2147483647) measuredLengthMm?: number;
  @IsOptional() @IsInt() @Min(1) @Max(2147483647) measuredWidthMm?: number;
  @IsOptional() @IsInt() @Min(1) @Max(2147483647) measuredHeightMm?: number;
  @IsOptional() @IsString() @Matches(/^[1-9][0-9]{0,18}$/) measuredWeightG?: string;
  @IsOptional() @IsString() @MaxLength(2000) discrepancyReason?: string;
}
export class IntakeExtraDto {
  @IsUUID() orderId!: string;
  @IsString() @Matches(/\S/) @MaxLength(500) description!: string;
  @IsInt() @Min(1) @Max(2147483647) lengthMm!: number;
  @IsInt() @Min(1) @Max(2147483647) widthMm!: number;
  @IsInt() @Min(1) @Max(2147483647) heightMm!: number;
  @IsString() @Matches(/^[1-9][0-9]{0,15}$/) weightG!: string;
  @IsIn(['GOOD', 'DAMAGED']) condition!: 'GOOD' | 'DAMAGED';
  @IsIn(['STANDARD', 'FRAGILE', 'FROZEN']) cargoKind!: 'STANDARD' | 'FRAGILE' | 'FROZEN';
}
export class IntakeQuoteDto extends HubVersionDto {
  @IsInt() @Min(0) @Max(999999999) amountVnd!: number;
}
export class IntakeDecisionDto extends HubVersionDto {
  @IsIn(['ACCEPT', 'ACCEPT_REMAINING', 'SUPPLEMENT', 'CANCEL']) decision!: 'ACCEPT' | 'ACCEPT_REMAINING' | 'SUPPLEMENT' | 'CANCEL';
  @IsOptional() @IsInt() @Min(0) @Max(999999999) acceptedAmountVnd?: number;
}
export class ConfirmSourceDamageDto extends HubVersionDto {
  @IsInt() @Min(1) @Max(999999999) acceptedAmountVnd!: number;
}
export class CreateWarehouseReceiptDto {
  @IsEnum(WarehouseReceiptType) receiptType!: WarehouseReceiptType;
  @IsOptional() @IsBoolean() visitDraft?: boolean;
  @IsOptional() @IsUUID() tripStopId?: string;
  @IsOptional() @IsString() @MaxLength(150) handedOverByName?: string;
  @IsOptional() @IsString() @MaxLength(2000) notes?: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @ArrayUnique((item: ReceiptPackageDto) => item.packageId)
  @ValidateNested({ each: true }) @Type(() => ReceiptPackageDto) items!: ReceiptPackageDto[];
  @IsOptional() @IsArray() @ArrayMaxSize(50)
  @ValidateNested({ each: true }) @Type(() => IntakeExtraDto) intakeExtras?: IntakeExtraDto[];
}
export class ConfirmWarehouseReceiptDto extends HubVersionDto {}
export class UpdateWarehouseReceiptDto extends CreateWarehouseReceiptDto { @IsInt() @Min(1) version!: number; }
export class LoadWarehouseStopDto {
  @IsInt() @Min(1) expectedTripVersion!: number;
  @IsOptional() @IsBoolean() visit?: boolean;
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayUnique() @IsUUID(undefined, { each: true })
  checkedTaskIds?: string[];
}
