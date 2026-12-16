import { ConfigService } from '@nestjs/config';
export interface CloudinaryUploadResponse {
    url: string;
    publicId: string;
    bytes: number;
    format: string;
}
export declare class CloudinaryService {
    private readonly config;
    private readonly logger;
    private readonly isConfigured;
    constructor(config: ConfigService);
    uploadBuffer(buffer: Buffer, filename: string, folder?: string): Promise<CloudinaryUploadResponse>;
    deleteFile(publicId: string): Promise<boolean>;
}
