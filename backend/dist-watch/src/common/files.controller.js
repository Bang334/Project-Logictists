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
var __param = (this && this.__param) || function (paramIndex, decorator) {
    return function (target, key) { decorator(target, key, paramIndex); }
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.FilesController = void 0;
const common_1 = require("@nestjs/common");
const passport_1 = require("@nestjs/passport");
const platform_express_1 = require("@nestjs/platform-express");
const client_1 = require("@prisma/client");
const access_1 = require("../auth/access");
const roles_decorator_1 = require("../auth/roles.decorator");
const roles_guard_1 = require("../auth/roles.guard");
const storage_service_1 = require("./services/storage.service");
const cloudinary_service_1 = require("./services/cloudinary.service");
let FilesController = class FilesController {
    constructor(storage, cloudinary) {
        this.storage = storage;
        this.cloudinary = cloudinary;
    }
    async upload(file, folder) {
        if (!file) {
            throw new common_1.BadRequestException('Vui lòng chọn tệp ảnh để tải lên');
        }
        const targetFolder = (folder?.trim() || 'tms/products').replace(/^\/+|\/+$/g, '');
        if (!/^tms\/[a-z0-9_-]+$/i.test(targetFolder)) {
            throw new common_1.BadRequestException('Thư mục lưu trữ không hợp lệ');
        }
        const result = await this.cloudinary.uploadBuffer(file.buffer, file.originalname, targetFolder);
        return {
            url: result.url,
            publicId: result.publicId,
            format: result.format,
            bytes: result.bytes,
        };
    }
    async download(fileKey, expiresRaw, signature, req, response) {
        const file = await this.storage.downloadWithSignature(fileKey, req.user.id, Number(expiresRaw), signature);
        response.setHeader('Content-Type', file.mimeType);
        response.setHeader('Content-Length', String(file.sizeBytes));
        response.setHeader('ETag', `"sha256-${file.checksum}"`);
        response.setHeader('Content-Disposition', `inline; filename="${file.filename.replace(/["\\]/g, '_')}"`);
        return response.send(file.buffer);
    }
};
exports.FilesController = FilesController;
__decorate([
    (0, common_1.Post)('upload'),
    (0, roles_decorator_1.Roles)(client_1.Role.ADMIN, client_1.Role.STAFF, client_1.Role.DISPATCHER),
    (0, common_1.UseInterceptors)((0, platform_express_1.FileInterceptor)('file', {
        limits: { fileSize: 10 * 1024 * 1024 },
    })),
    __param(0, (0, common_1.UploadedFile)()),
    __param(1, (0, common_1.Query)('folder')),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], FilesController.prototype, "upload", null);
__decorate([
    (0, common_1.Get)('download'),
    (0, access_1.RequirePermission)('authenticated'),
    __param(0, (0, common_1.Query)('fileKey')),
    __param(1, (0, common_1.Query)('expires')),
    __param(2, (0, common_1.Query)('signature')),
    __param(3, (0, common_1.Req)()),
    __param(4, (0, common_1.Res)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [String, String, String, Object, Object]),
    __metadata("design:returntype", Promise)
], FilesController.prototype, "download", null);
exports.FilesController = FilesController = __decorate([
    (0, common_1.Controller)('files'),
    (0, common_1.UseGuards)((0, passport_1.AuthGuard)('jwt'), roles_guard_1.RolesGuard),
    (0, roles_decorator_1.Roles)(client_1.Role.ADMIN, client_1.Role.STAFF, client_1.Role.DISPATCHER, client_1.Role.DRIVER, client_1.Role.CUSTOMER),
    __metadata("design:paramtypes", [storage_service_1.StorageService,
        cloudinary_service_1.CloudinaryService])
], FilesController);
//# sourceMappingURL=files.controller.js.map