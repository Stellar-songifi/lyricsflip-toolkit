import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createClient, RedisClientType } from 'redis';
import { AppConfig } from '../../config/configuration';

export interface RefreshTokenRecord {
  tokenHash: string;
  userId: string;
  familyId: string;
  expiresAt: number;
  revoked: boolean;
}

const KEY_PREFIX = 'auth:refresh:';
const SWEEP_INTERVAL_MS = 60_000;

/**
 * Shared, expiring storage for refresh-token records.
 *
 * Records live in Redis when `REDIS_URL` is configured so that a session
 * issued by one API instance can be resumed by another. Without Redis the
 * store falls back to a process-local map (single-instance only).
 *
 * Expiry is enforced twice: Redis key TTLs drop records on their own, and a
 * periodic sweep removes expired entries without touching newer sessions.
 */
@Injectable()
export class RefreshSessionStore implements OnModuleDestroy {
  private readonly memory = new Map<string, RefreshTokenRecord>();
  private readonly redis: RedisClientType | null;
  private sweepTimer: NodeJS.Timeout | null = null;

  constructor(configService: ConfigService<AppConfig, true>) {
    const redisUrl = configService.get('redisUrl' as keyof AppConfig, { infer: true }) as
      | string
      | undefined;
    this.redis = redisUrl ? createClient({ url: redisUrl }) : null;
    if (this.redis) {
      void this.redis.connect().catch(() => undefined);
    }
    this.sweepTimer = setInterval(() => void this.sweepExpired(), SWEEP_INTERVAL_MS);
    this.sweepTimer.unref?.();
  }

  async get(tokenHash: string): Promise<RefreshTokenRecord | null> {
    if (this.redis) {
      const raw = await this.redis.get(KEY_PREFIX + tokenHash);
      if (!raw) {
        return null;
      }
      const record = JSON.parse(raw) as RefreshTokenRecord;
      if (record.expiresAt <= Date.now()) {
        await this.redis.del(KEY_PREFIX + tokenHash);
        return null;
      }
      return record;
    }
    const record = this.memory.get(tokenHash) ?? null;
    if (record && record.expiresAt <= Date.now()) {
      this.memory.delete(tokenHash);
      return null;
    }
    return record;
  }

  async set(record: RefreshTokenRecord): Promise<void> {
    const ttlMs = Math.max(1, record.expiresAt - Date.now());
    if (this.redis) {
      await this.redis.set(KEY_PREFIX + record.tokenHash, JSON.stringify(record), {
        PX: ttlMs,
      });
      return;
    }
    this.memory.set(record.tokenHash, record);
  }

  async revoke(tokenHash: string): Promise<void> {
    const record = await this.get(tokenHash);
    if (!record) {
      return;
    }
    record.revoked = true;
    await this.set(record);
  }

  /** Removes expired records only; newer sessions are left untouched. */
  async sweepExpired(): Promise<void> {
    const now = Date.now();
    if (this.redis) {
      const keys = await this.redis.keys(KEY_PREFIX + '*');
      for (const key of keys) {
        const raw = await this.redis.get(key);
        if (!raw) {
          continue;
        }
        const record = JSON.parse(raw) as RefreshTokenRecord;
        if (record.expiresAt <= now) {
          await this.redis.del(key);
        }
      }
      return;
    }
    for (const [key, record] of this.memory) {
      if (record.expiresAt <= now) {
        this.memory.delete(key);
      }
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
    if (this.redis) {
      await this.redis.quit().catch(() => undefined);
    }
  }
}
