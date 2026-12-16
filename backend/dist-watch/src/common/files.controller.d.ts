import { Response } from 'express';
import { AuthenticatedUser } from '../auth/branch-scope';
import { StorageService } from './services/storage.service';
import { CloudinaryService } from './services/cloudinary.service';
export declare class FilesController {
    private readonly storage;
    private readonly cloudinary;
    constructor(storage: StorageService, cloudinary: CloudinaryService);
    upload(file: Express.Multer.File, folder?: string): Promise<{
        url: string;
        publicId: string;
        format: string;
        bytes: number;
    }>;
    download(fileKey: string, expiresRaw: string, signature: string, req: {
        user: AuthenticatedUser;
    }, response: Response): Promise<Response<any, Record<string, any>>>;
}
