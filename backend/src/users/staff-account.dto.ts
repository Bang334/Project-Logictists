import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  Validate,
} from 'class-validator';
import { ASSIGNABLE_WEB_ROLES } from '../auth/access';
import { NewPasswordBytes } from './users.dto';

const roles = [...ASSIGNABLE_WEB_ROLES, 'DRIVER'] as const;
const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class StaffProfileQuery {
  @IsIn(roles) roleCode!: (typeof roles)[number];
  @IsOptional() @IsUUID() branchId?: string;
  @IsOptional() @IsString() @MaxLength(100) search?: string;
  @Type(() => Number) @IsInt() @Min(1) @Max(100000) page = 1;
}

export class StaffIdentity {
  @IsIn(roles) roleCode!: (typeof roles)[number];
  @IsUUID() branchId!: string;
  @IsOptional() @IsUUID() locationId?: string;
  @Transform(trim) @IsString() @Length(1, 200) fullName!: string;
}

export class StaffAccountDto extends StaffIdentity {
  @IsIn(['existing', 'new']) mode!: 'existing' | 'new';
  @IsOptional() @IsUUID() employeeId?: string;
  @IsOptional() @IsInt() @Min(1) employeeVersion?: number;
  @IsOptional() @IsUUID() driverId?: string;
  @IsOptional() @Transform(trim) @Matches(/^[0-9]{12}$/) citizenId?: string;
  @IsOptional() @Transform(trim) @Matches(/^(?:0|\+84)[1-9][0-9]{8,9}$/) phone?: string;
  @IsOptional() @Transform(trim) @IsString() @Length(1, 80) licenseNumber?: string;
  @IsOptional() @Transform(trim) @IsString() @Length(1, 30) licenseClass?: string;
  @IsOptional() @Matches(/^\d{4}-\d\d-\d\d$/) @IsISO8601({ strict: true }) licenseExpiry?: string;
  @IsOptional() @IsString() @Validate(NewPasswordBytes) password?: string;
}
