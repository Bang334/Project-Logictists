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
var PrismaService_1;
Object.defineProperty(exports, "__esModule", { value: true });
exports.PrismaService = void 0;
exports.isTransientDbError = isTransientDbError;
const common_1 = require("@nestjs/common");
const client_1 = require("@prisma/client");
const RETRYABLE_READ_ACTIONS = new Set([
    'findUnique',
    'findUniqueOrThrow',
    'findFirst',
    'findFirstOrThrow',
    'findMany',
    'count',
    'aggregate',
    'groupBy',
]);
const TRANSIENT_DB_CODES = new Set(['P1001', 'P1002', 'P1008', 'P1017', 'P2024']);
const TRANSIENT_DB_PATTERN = /Server has closed the connection|ConnectionReset|ECONNRESET|ETIMEDOUT|Can't reach database server/i;
const RETRY_DELAYS_MS = [200, 500];
function isTransientDbError(error) {
    if (!error || typeof error !== 'object')
        return false;
    const code = error.code;
    if (typeof code === 'string' && TRANSIENT_DB_CODES.has(code))
        return true;
    const message = error.message;
    return typeof message === 'string' && TRANSIENT_DB_PATTERN.test(message);
}
let PrismaService = PrismaService_1 = class PrismaService extends client_1.PrismaClient {
    constructor() {
        super();
        this.logger = new common_1.Logger(PrismaService_1.name);
        this.$use(async (params, next) => {
            const canRetry = !params.runInTransaction && RETRYABLE_READ_ACTIONS.has(params.action);
            if (!canRetry) {
                return next(params);
            }
            for (let attempt = 0;; attempt++) {
                try {
                    return await next(params);
                }
                catch (error) {
                    if (attempt >= RETRY_DELAYS_MS.length || !isTransientDbError(error)) {
                        throw error;
                    }
                    const delayMs = RETRY_DELAYS_MS[attempt];
                    this.logger.warn(`Mất kết nối DB tạm thời ở ${params.model ?? 'query'}.${params.action}, thử lại sau ${delayMs}ms (lần ${attempt + 1}/${RETRY_DELAYS_MS.length})`);
                    await new Promise((resolve) => setTimeout(resolve, delayMs));
                }
            }
        });
    }
    async onModuleInit() {
        await this.$connect();
    }
    async onModuleDestroy() {
        await this.$disconnect();
    }
};
exports.PrismaService = PrismaService;
exports.PrismaService = PrismaService = PrismaService_1 = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [])
], PrismaService);
//# sourceMappingURL=prisma.service.js.map