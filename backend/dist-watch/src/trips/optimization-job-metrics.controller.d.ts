import { OptimizationJobMetricsService } from './optimization-job-metrics.service';
export declare class OptimizationJobMetricsController {
    private readonly metricsService;
    constructor(metricsService: OptimizationJobMetricsService);
    getMetrics(): Promise<import("./optimization-job-metrics.service").OptimizationJobMetricsSnapshot>;
}
