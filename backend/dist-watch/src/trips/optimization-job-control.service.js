"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var OptimizationJobControlService_1;
Object.defineProperty(exports, "__esModule", { value: true });
exports.OptimizationJobControlService = exports.OptimizerCompatibilityException = exports.OptimizationCancelledError = void 0;
exports.isOptimizationAbortError = isOptimizationAbortError;
exports.throwIfOptimizationAborted = throwIfOptimizationAborted;
const common_1 = require("@nestjs/common");
const axios_1 = require("axios");
class OptimizationCancelledError extends Error {
    constructor(message = 'Job tối ưu đã bị hủy') {
        super(message);
        this.name = 'OptimizationCancelledError';
    }
}
exports.OptimizationCancelledError = OptimizationCancelledError;
class OptimizerCompatibilityException extends common_1.ServiceUnavailableException {
    constructor() {
        super('Optimizer đang chạy phiên bản cũ. Cập nhật Optimizer rồi chạy lại.');
    }
}
exports.OptimizerCompatibilityException = OptimizerCompatibilityException;
function isOptimizationAbortError(error, signal) {
    if (signal?.aborted)
        return true;
    if (error instanceof OptimizationCancelledError)
        return true;
    if (typeof axios_1.default.isCancel === 'function' && axios_1.default.isCancel(error))
        return true;
    const candidate = error;
    return (candidate?.code === 'ERR_CANCELED' ||
        candidate?.name === 'AbortError' ||
        candidate?.name === 'CanceledError');
}
function throwIfOptimizationAborted(signal) {
    if (signal?.aborted) {
        throw new OptimizationCancelledError();
    }
}
let OptimizationJobControlService = OptimizationJobControlService_1 = class OptimizationJobControlService {
    constructor() {
        this.logger = new common_1.Logger(OptimizationJobControlService_1.name);
        this.activeControllers = new Map();
    }
    register(jobId) {
        const previous = this.activeControllers.get(jobId);
        if (previous && !previous.signal.aborted) {
            previous.abort();
        }
        const controller = new AbortController();
        this.activeControllers.set(jobId, controller);
        return controller;
    }
    unregister(jobId, controller) {
        if (this.activeControllers.get(jobId) === controller) {
            this.activeControllers.delete(jobId);
        }
    }
    abort(jobId) {
        const controller = this.activeControllers.get(jobId);
        if (!controller || controller.signal.aborted) {
            return false;
        }
        controller.abort();
        return true;
    }
    getSignal(jobId) {
        return this.activeControllers.get(jobId)?.signal;
    }
    async notifyPythonCancel(jobId) {
        const baseUrl = process.env.OPTIMIZER_URL || 'http://localhost:8000';
        try {
            await axios_1.default.post(`${baseUrl}/optimize-fleet/jobs/${encodeURIComponent(jobId)}/cancel`, undefined, { timeout: 1500 });
        }
        catch (error) {
            const code = error?.code;
            const status = error?.response?.status;
            if (code === 'ECONNREFUSED' || status === 404) {
                return;
            }
            this.logger.debug(`Không thể gửi tín hiệu hủy job ${jobId} tới optimizer: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
};
exports.OptimizationJobControlService = OptimizationJobControlService;
exports.OptimizationJobControlService = OptimizationJobControlService = OptimizationJobControlService_1 = __decorate([
    (0, common_1.Injectable)()
], OptimizationJobControlService);
//# sourceMappingURL=optimization-job-control.service.js.map