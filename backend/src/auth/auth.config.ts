import { ConfigService } from '@nestjs/config';

const DEFAULT_ACCESS_TTL_SECONDS = 28_800; // 8 hours

function parseDurationSeconds(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim().replace(/^["']|["']$/g, '');
  const match = /^(\d+)\s*([smhd])?$/i.exec(trimmed);
  if (!match) return undefined;
  const amount = Number(match[1]);
  if (!Number.isSafeInteger(amount) || amount <= 0) return undefined;
  const unit = (match[2] ?? 's').toLowerCase();
  const multiplier = unit === 'd' ? 86_400 : unit === 'h' ? 3_600 : unit === 'm' ? 60 : 1;
  return amount * multiplier;
}

export function authConfig(config: ConfigService) {
  const secret = config.get<string>('JWT_SECRET');
  if (!secret || Buffer.byteLength(secret) < 32) throw new Error('JWT_SECRET phải được cấu hình riêng, tối thiểu 32 bytes');
  const integer = (name: string, fallback: number) => {
    const value = Number(config.get<string>(name) ?? fallback);
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${name} phải là số nguyên dương`);
    return value;
  };
  const fallbackTtl = parseDurationSeconds(config.get<string>('JWT_EXPIRES_IN')) ?? DEFAULT_ACCESS_TTL_SECONDS;
  return {
    secret,
    ttl: integer('AUTH_ACCESS_TTL_SECONDS', fallbackTtl),
    window: integer('AUTH_LOGIN_WINDOW_SECONDS', 900),
    limit: integer('AUTH_LOGIN_MAX_ATTEMPTS', 10),
    ipLimit: integer('AUTH_LOGIN_IP_MAX_ATTEMPTS', 100),
  };
}
