import { ValidatorConstraintInterface } from 'class-validator';
export declare class NewPasswordBytes implements ValidatorConstraintInterface {
    validate(value: unknown): boolean;
    defaultMessage(): string;
}
export declare class CreateUserDto {
    username: string;
    fullName: string;
    password: string;
    roleCode: 'DISPATCHER';
    branchIds: string[];
}
export declare class ListUsersDto {
    page: number;
    pageSize: number;
    search?: string;
    status?: 'active' | 'locked';
    branchId?: string;
}
