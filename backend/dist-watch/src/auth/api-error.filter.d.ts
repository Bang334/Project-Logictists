import { ArgumentsHost, ExceptionFilter } from '@nestjs/common';
export declare class ApiErrorFilter implements ExceptionFilter {
    private readonly logger;
    catch(error: unknown, host: ArgumentsHost): void;
}
