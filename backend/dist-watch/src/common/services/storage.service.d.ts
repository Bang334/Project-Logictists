import { ConfigService } from '@nestjs/config';
export type StorageFolder = 'products' | 'pod' | 'discrepancy';
export interface UploadFileResult {
    fileKey: string;
    checksum: string;
    sizeBytes: number;
    mimeType: string;
}
export interface StoredFile {
    buffer: Buffer;
    filename: string;
    mimeType: string;
    checksum: string;
    sizeBytes: number;
}
export declare class StorageService {
    private readonly config;
    private readonly storageRoot;
    private readonly signingSecret;
    private readonly maxFileBytes;
    constructor(config: ConfigService);
    uploadFile(fileBuffer: Buffer, filename: string, mimeType: string, folder?: StorageFolder): Promise<UploadFileResult>;
    getSignedDownloadUrl(fileKey: string, actorUserId: string, expiresInSeconds?: number): Promise<string>;
    downloadWithSignature(fileKey: string, actorUserId: string, expires: number, signature: string): Promise<StoredFile>;
    private validateContent;
    private sanitizeFilename;
    private resolveFilePath;
    private readMetadata;
    private sign;
}
