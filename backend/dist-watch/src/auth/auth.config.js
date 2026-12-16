"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.authConfig = authConfig;
const DEFAULT_ACCESS_TTL_SECONDS = 28_800;
function parseDurationSeconds(raw) {
    if (!raw)
        return undefined;
    const trimmed = raw.trim().replace(/^["']|["']$/g, '');
    const match = /^(\d+)\s*([smhd])?$/i.exec(trimmed);
    if (!match)
        return undefined;
    const amount = Number(match[1]);
    if (!Number.isSafeInteger(amount) || amount <= 0)
        return undefined;
    const unit = (match[2] ?? 's').toLowerCase();
    const multiplier = unit === 'd' ? 86_400 : unit === 'h' ? 3_600 : unit === 'm' ? 60 : 1;
    return amount * multiplier;
}
function authConfig(config) {
    const secret = config.get('JWT_SECRET');
    if (!secret || Buffer.byteLength(secret) < 32)
        throw new Error('JWT_SECRET phải được cấu hình riêng, tối thiểu 32 bytes');
    const integer = (name, fallback) => {
        const value = Number(config.get(name) ?? fallback);
        if (!Number.isSafeInteger(value) || value <= 0)
            throw new Error(`${name} phải là số nguyên dương`);
        return value;
    };
    const fallbackTtl = parseDurationSeconds(config.get('JWT_EXPIRES_IN')) ?? DEFAULT_ACCESS_TTL_SECONDS;
    return {
        secret,
        ttl: integer('AUTH_ACCESS_TTL_SECONDS', fallbackTtl),
        window: integer('AUTH_LOGIN_WINDOW_SECONDS', 900),
        limit: integer('AUTH_LOGIN_MAX_ATTEMPTS', 10),
        ipLimit: integer('AUTH_LOGIN_IP_MAX_ATTEMPTS', 100),
    };
}
//# sourceMappingURL=auth.config.js.map