import { ServiceUnavailableException } from '@nestjs/common';
export declare class OptimizationCancelledError extends Error {
    constructor(message?: string);
}
export declare class OptimizerCompatibilityException extends ServiceUnavailableException {
    constructor();
}
export declare function isOptimizationAbortError(error: unknown, signal?: AbortSignal): boolean;
export declare function throwIfOptimizationAborted(signal?: AbortSignal): void;
export declare class OptimizationJobControlService {
    private readonly logger;
    private readonly activeControllers;
    register(jobId: string): AbortController;
    unregister(jobId: string, controller: AbortController): void;
    abort(jobId: string): boolean;
    getSignal(jobId: string): AbortSignal | undefined;
    notifyPythonCancel(jobId: string): Promise<void>;
}
