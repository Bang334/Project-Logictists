export declare class AssignmentQuery {
    page: number;
    limit: number;
    status?: string;
    from?: string;
    to?: string;
}
export declare class AssignmentResponseDto {
    expectedVersion: number;
    expectedTripVersion: number;
}
export declare class AssignmentReasonDto extends AssignmentResponseDto {
    reason: string;
}
export declare class RejectAssignmentDto extends AssignmentReasonDto {
}
export declare class FailedDeliveryDto extends AssignmentReasonDto {
}
