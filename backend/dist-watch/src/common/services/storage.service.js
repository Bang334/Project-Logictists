"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.StorageService = void 0;
const common_1 = require("@nestjs/common");
const config_1 = require("@nestjs/config");
const crypto_1 = require("crypto");
const fs_1 = require("fs");
const path = require("path");
const MIME_SIGNATURES = {
    'image/jpeg': (buffer) => buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff,
    'image/png': (buffer) => buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')),
    'image/webp': (buffer) => buffer.length >= 12 &&
        buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
        buffer.subarray(8, 12).toString('ascii') === 'WEBP',
    'application/pdf': (buffer) => buffer.length >= 5 && buffer.subarray(0, 5).toString('ascii') === '%PDF-',
};
let StorageService = class StorageService {
    constructor(config) {
        this.config = config;
        this.storageRoot = path.resolve(this.config.get('STORAGE_ROOT') || path.join(process.cwd(), '.data', 'uploads'));
        this.signingSecret =
            this.config.get('STORAGE_SIGNING_SECRET') ||
                this.config.getOrThrow('JWT_SECRET');
        this.maxFileBytes = Number(this.config.get('STORAGE_MAX_FILE_BYTES') || 10_485_760);
        if (!Number.isInteger(this.maxFileBytes) || this.maxFileBytes <= 0) {
            throw new Error('STORAGE_MAX_FILE_BYTES phải là số nguyên dương');
        }
    }
    async uploadFile(fileBuffer, filename, mimeType, folder = 'products') {
        this.validateContent(fileBuffer, mimeType);
        const safeFilename = this.sanitizeFilename(filename);
        const fileKey = `${folder}/${(0, crypto_1.randomUUID)()}-${safeFilename}`;
        const targetPath = this.resolveFilePath(fileKey);
        const metadataPath = `${targetPath}.meta.json`;
        const temporarySuffix = `.tmp-${(0, crypto_1.randomUUID)()}`;
        const temporaryFilePath = `${targetPath}${temporarySuffix}`;
        const temporaryMetadataPath = `${metadataPath}${temporarySuffix}`;
        const checksum = (0, crypto_1.createHash)('sha256').update(fileBuffer).digest('hex');
        const metadata = {
            version: 1,
            fileKey,
            filename: safeFilename,
            mimeType,
            checksum,
            sizeBytes: fileBuffer.length,
            createdAt: new Date().toISOString(),
        };
        await fs_1.promises.mkdir(path.dirname(targetPath), { recursive: true });
        try {
            await fs_1.promises.writeFile(temporaryFilePath, fileBuffer, { flag: 'wx', mode: 0o600 });
            await fs_1.promises.writeFile(temporaryMetadataPath, JSON.stringify(metadata), {
                flag: 'wx',
                mode: 0o600,
            });
            await fs_1.promises.rename(temporaryFilePath, targetPath);
            await fs_1.promises.rename(temporaryMetadataPath, metadataPath);
        }
        catch (error) {
            await Promise.allSettled([
                fs_1.promises.unlink(temporaryFilePath),
                fs_1.promises.unlink(temporaryMetadataPath),
                fs_1.promises.unlink(targetPath),
                fs_1.promises.unlink(metadataPath),
            ]);
            throw error;
        }
        return { fileKey, checksum, sizeBytes: fileBuffer.length, mimeType };
    }
    async getSignedDownloadUrl(fileKey, actorUserId, expiresInSeconds = 900) {
        if (!Number.isInteger(expiresInSeconds) || expiresInSeconds < 1 || expiresInSeconds > 3600) {
            throw new common_1.BadRequestException('Thời hạn URL tải xuống phải từ 1 đến 3600 giây');
        }
        await this.readMetadata(fileKey);
        const expires = Math.floor(Date.now() / 1000) + expiresInSeconds;
        const signature = this.sign(fileKey, actorUserId, expires);
        const query = new URLSearchParams({ fileKey, expires: String(expires), signature });
        return `/files/download?${query.toString()}`;
    }
    async downloadWithSignature(fileKey, actorUserId, expires, signature) {
        if (!Number.isInteger(expires) || expires < Math.floor(Date.now() / 1000)) {
            throw new common_1.ForbiddenException('URL tải tệp đã hết hạn');
        }
        const expected = this.sign(fileKey, actorUserId, expires);
        const suppliedBuffer = Buffer.from(signature, 'hex');
        const expectedBuffer = Buffer.from(expected, 'hex');
        if (suppliedBuffer.length !== expectedBuffer.length ||
            !(0, crypto_1.timingSafeEqual)(suppliedBuffer, expectedBuffer)) {
            throw new common_1.ForbiddenException('Chữ ký tải tệp không hợp lệ');
        }
        const metadata = await this.readMetadata(fileKey);
        const buffer = await fs_1.promises.readFile(this.resolveFilePath(fileKey));
        const checksum = (0, crypto_1.createHash)('sha256').update(buffer).digest('hex');
        if (buffer.length !== metadata.sizeBytes || checksum !== metadata.checksum) {
            throw new common_1.ConflictException('Tệp lưu trữ không khớp metadata/checksum');
        }
        return {
            buffer,
            filename: metadata.filename,
            mimeType: metadata.mimeType,
            checksum,
            sizeBytes: buffer.length,
        };
    }
    validateContent(buffer, mimeType) {
        if (buffer.length === 0)
            throw new common_1.BadRequestException('Tệp tải lên không được rỗng');
        if (buffer.length > this.maxFileBytes) {
            throw new common_1.PayloadTooLargeException(`Tệp vượt giới hạn ${this.maxFileBytes} bytes`);
        }
        const signatureValidator = MIME_SIGNATURES[mimeType];
        if (!signatureValidator || !signatureValidator(buffer)) {
            throw new common_1.UnsupportedMediaTypeException('MIME type hoặc chữ ký nội dung tệp không hợp lệ');
        }
    }
    sanitizeFilename(filename) {
        const safe = path
            .basename(filename.normalize('NFKC'))
            .replace(/[^a-zA-Z0-9._-]+/g, '_')
            .replace(/^\.+/, '')
            .slice(0, 120);
        if (!safe)
            throw new common_1.BadRequestException('Tên tệp không hợp lệ');
        return safe;
    }
    resolveFilePath(fileKey) {
        if (!/^(products|pod|discrepancy)\/[a-zA-Z0-9._-]+$/.test(fileKey)) {
            throw new common_1.BadRequestException('File key không hợp lệ');
        }
        const resolved = path.resolve(this.storageRoot, ...fileKey.split('/'));
        if (!resolved.startsWith(`${this.storageRoot}${path.sep}`)) {
            throw new common_1.BadRequestException('File key nằm ngoài storage root');
        }
        return resolved;
    }
    async readMetadata(fileKey) {
        try {
            const content = await fs_1.promises.readFile(`${this.resolveFilePath(fileKey)}.meta.json`, 'utf8');
            const metadata = JSON.parse(content);
            if (metadata.version !== 1 ||
                metadata.fileKey !== fileKey ||
                typeof metadata.filename !== 'string' ||
                typeof metadata.mimeType !== 'string' ||
                !/^[a-f0-9]{64}$/.test(metadata.checksum) ||
                !Number.isInteger(metadata.sizeBytes)) {
                throw new Error('invalid metadata');
            }
            return metadata;
        }
        catch (error) {
            if (error instanceof common_1.BadRequestException)
                throw error;
            const code = error.code;
            if (code === 'ENOENT')
                throw new common_1.NotFoundException('Không tìm thấy tệp lưu trữ');
            throw new common_1.ConflictException('Metadata tệp lưu trữ bị hỏng');
        }
    }
    sign(fileKey, actorUserId, expires) {
        return (0, crypto_1.createHmac)('sha256', this.signingSecret)
            .update(`${fileKey}\n${actorUserId}\n${expires}`)
            .digest('hex');
    }
};
exports.StorageService = StorageService;
exports.StorageService = StorageService = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [config_1.ConfigService])
], StorageService);
//# sourceMappingURL=storage.service.js.map