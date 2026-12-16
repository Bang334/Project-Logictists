import { CreateOrderDto } from './create-order.dto';
export declare class UpdateOrderDto extends CreateOrderDto {
    version: number;
}
export declare class ConfirmOrderDto {
    version: number;
    acceptedProtectionFeeVnd?: number;
}
