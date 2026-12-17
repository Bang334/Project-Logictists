import { Transform } from 'class-transformer';
import { IsString, Length, Matches, Validate } from 'class-validator';
import { BcryptPasswordLength } from './login.dto';

const trim = ({ value }: { value: unknown }) => typeof value === 'string' ? value.trim() : value;

export class RegisterCustomerDto {
  @Transform(trim) @Matches(/^[a-zA-Z0-9][a-zA-Z0-9._-]{2,99}$/)
  username!: string;

  @IsString() @Length(12, 72) @Matches(/\S/) @Validate(BcryptPasswordLength)
  password!: string;

  @Transform(trim) @IsString() @Length(1, 150) @Matches(/^[^\p{Cc}]+$/u)
  fullName!: string;

  @Transform(trim) @Matches(/^(?:0|\+84)[1-9][0-9]{8,9}$/)
  phone!: string;
}
