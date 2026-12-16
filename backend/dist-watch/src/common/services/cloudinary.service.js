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
var CloudinaryService_1;
Object.defineProperty(exports, "__esModule", { value: true });
exports.CloudinaryService = void 0;
const common_1 = require("@nestjs/common");
const config_1 = require("@nestjs/config");
const cloudinary_1 = require("cloudinary");
const stream_1 = require("stream");
let CloudinaryService = CloudinaryService_1 = class CloudinaryService {
    constructor(config) {
        this.config = config;
        this.logger = new common_1.Logger(CloudinaryService_1.name);
        const cloudName = this.config.get('CLOUDINARY_CLOUD_NAME');
        const apiKey = this.config.get('CLOUDINARY_API_KEY');
        const apiSecret = this.config.get('CLOUDINARY_API_SECRET');
        if (cloudName && apiKey && apiSecret) {
            cloudinary_1.v2.config({
                cloud_name: cloudName,
                api_key: apiKey,
                api_secret: apiSecret,
                secure: true,
            });
            this.isConfigured = true;
            this.logger.log(`Cloudinary đã được cấu hình với cloud_name: ${cloudName}`);
        }
        else {
            this.isConfigured = false;
            this.logger.warn('Chưa cấu hình CLOUDINARY credentials trong môi trường');
        }
    }
    async uploadBuffer(buffer, filename, folder = 'tms/products') {
        if (!this.isConfigured) {
            throw new common_1.BadRequestException('Dịch vụ Cloudinary chưa được cấu hình');
        }
        if (!buffer || buffer.length === 0) {
            throw new common_1.BadRequestException('Tệp rỗng hoặc không hợp lệ');
        }
        const cleanFilename = filename
            .replace(/\.[^/.]+$/, '')
            .replace(/[^a-zA-Z0-9_-]/g, '_');
        return new Promise((resolve, reject) => {
            const uploadStream = cloudinary_1.v2.uploader.upload_stream({
                folder,
                public_id: `${cleanFilename}_${Date.now()}`,
                resource_type: 'auto',
                overwrite: true,
            }, (error, result) => {
                if (error || !result) {
                    this.logger.error('Lỗi upload lên Cloudinary:', error);
                    return reject(new common_1.BadRequestException(error?.message || 'Không thể upload ảnh lên Cloudinary'));
                }
                resolve({
                    url: result.secure_url,
                    publicId: result.public_id,
                    bytes: result.bytes,
                    format: result.format,
                });
            });
            const readableStream = new stream_1.Readable();
            readableStream.push(buffer);
            readableStream.push(null);
            readableStream.pipe(uploadStream);
        });
    }
    async deleteFile(publicId) {
        if (!this.isConfigured)
            return false;
        try {
            const res = await cloudinary_1.v2.uploader.destroy(publicId);
            return res.result === 'ok';
        }
        catch (err) {
            this.logger.error(`Lỗi khi xóa tệp ${publicId} trên Cloudinary:`, err);
            return false;
        }
    }
};
exports.CloudinaryService = CloudinaryService;
exports.CloudinaryService = CloudinaryService = CloudinaryService_1 = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [config_1.ConfigService])
], CloudinaryService);
//# sourceMappingURL=cloudinary.service.js.map