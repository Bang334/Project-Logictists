import { Response } from 'express';
import { PrismaService } from '../../prisma/prisma.service';
export declare class HealthController {
    private readonly prisma;
    constructor(prisma: PrismaService);
    checkLiveness(res: Response): Promise<Response<any, Record<string, any>>>;
    checkReadiness(res: Response): Promise<Response<any, Record<string, any>>>;
}
