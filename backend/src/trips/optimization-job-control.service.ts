import { ConflictException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import axios from 'axios';

export class OptimizationCancelledError extends Error {
  constructor(message = 'Job tối ưu đã bị hủy') {
    super(message);
    this.name = 'OptimizationCancelledError';
  }
}

export class InvalidOptimizerResultException extends ServiceUnavailableException {}

export class OptimizerExecutionFailedException extends ServiceUnavailableException {}
// The optimizer accepted the POST. A failed status read must never replay that POST.
export class OptimizerTrackingLostException extends OptimizerExecutionFailedException {}

export class OptimizerCompatibilityException extends ServiceUnavailableException {
  constructor() {
    super('Optimizer đang chạy phiên bản cũ. Cập nhật Optimizer rồi chạy lại.');
  }
}

export function isOptimizationAbortError(
  error: unknown,
  signal?: AbortSignal,
): boolean {
  if (signal?.aborted) return true;
  if (error instanceof OptimizationCancelledError) return true;
  if (typeof axios.isCancel === 'function' && axios.isCancel(error)) return true;
  const candidate = error as { code?: unknown; name?: unknown } | undefined;
  return (
    candidate?.code === 'ERR_CANCELED' ||
    candidate?.name === 'AbortError' ||
    candidate?.name === 'CanceledError'
  );
}

export function throwIfOptimizationAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new OptimizationCancelledError();
  }
}

@Injectable()
export class OptimizationJobControlService {
  private readonly logger = new Logger(OptimizationJobControlService.name);
  private readonly activeControllers = new Map<string, AbortController>();
  private readonly stopRequestedJobs = new Set<string>();

  register(jobId: string): AbortController {
    const previous = this.activeControllers.get(jobId);
    if (previous && !previous.signal.aborted) {
      previous.abort();
    }
    this.stopRequestedJobs.delete(jobId);
    const controller = new AbortController();
    this.activeControllers.set(jobId, controller);
    return controller;
  }

  unregister(jobId: string, controller: AbortController): void {
    if (this.activeControllers.get(jobId) === controller) {
      this.activeControllers.delete(jobId);
      this.stopRequestedJobs.delete(jobId);
    }
  }

  abort(jobId: string): boolean {
    const controller = this.activeControllers.get(jobId);
    if (!controller || controller.signal.aborted) {
      return false;
    }
    controller.abort();
    return true;
  }

  requestStop(jobId: string): void {
    this.stopRequestedJobs.add(jobId);
  }

  isStopRequested(jobId: string): boolean {
    return this.stopRequestedJobs.has(jobId);
  }

  getSignal(jobId: string): AbortSignal | undefined {
    return this.activeControllers.get(jobId)?.signal;
  }

  async notifyPythonStop(jobId: string): Promise<boolean> {
    const baseUrl = process.env.OPTIMIZER_URL || 'http://localhost:8000';
    try {
      await axios.post(
        `${baseUrl}/optimize-fleet/jobs/${encodeURIComponent(jobId)}/stop`,
        undefined,
        { timeout: 2500 },
      );
      return true;
    } catch (error) {
      const code = (error as { code?: unknown })?.code;
      const status = (error as { response?: { status?: number } })?.response?.status;
      const detail = (error as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail;
      if (status === 409) {
        throw new ConflictException(
          typeof detail === 'string' ? detail : 'Chưa có phương án hợp lệ đã kiểm định để dừng và lấy kết quả.',
        );
      }
      if (code === 'ECONNREFUSED' || status === 404) {
        return false;
      }
      this.logger.debug(
        `Không thể gửi tín hiệu dừng & lấy nghiệm job ${jobId} tới optimizer: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return false;
    }
  }

  async notifyPythonCancel(jobId: string): Promise<void> {
    const baseUrl = process.env.OPTIMIZER_URL || 'http://localhost:8000';
    try {
      await axios.post(
        `${baseUrl}/optimize-fleet/jobs/${encodeURIComponent(jobId)}/cancel`,
        undefined,
        { timeout: 1500 },
      );
    } catch (error) {
      const code = (error as { code?: unknown; response?: { status?: number } })?.code;
      const status = (error as { response?: { status?: number } })?.response?.status;
      if (code === 'ECONNREFUSED' || status === 404) {
        return;
      }
      this.logger.debug(
        `Không thể gửi tín hiệu hủy job ${jobId} tới optimizer: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}
