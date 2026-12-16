import { ConfigService } from '@nestjs/config';
export declare function authConfig(config: ConfigService): {
    secret: string;
    ttl: number;
    window: number;
    limit: number;
    ipLimit: number;
};
