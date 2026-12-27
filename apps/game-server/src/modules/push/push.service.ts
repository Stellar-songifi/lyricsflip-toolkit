import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, MoreThan, Repository } from 'typeorm';
import { PushMessage, PushTransport } from './expo-push.client';
import { PushReceipt } from './push-receipt.entity';
import { PushToken } from './push-token.entity';

const EXPO_TOKEN = /^Expo(nent)?PushToken\[[A-Za-z0-9_-]+\]$/;

@Injectable()
export class PushService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(PushService.name);
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;

  constructor(
    @InjectRepository(PushToken) private readonly tokens: Repository<PushToken>,
    private readonly transport: PushTransport,
    @InjectRepository(PushReceipt) private readonly receipts?: Repository<PushReceipt>,
  ) {}

  onApplicationBootstrap(): void {
    if (process.env.PUSH_RECEIPT_SWEEP_ENABLED === 'false') return;
    const intervalSeconds = Number(process.env.PUSH_RECEIPT_SWEEP_INTERVAL_SECONDS ?? 60);
    const intervalMs = Math.max(1, intervalSeconds) * 1000;
    this.timer = setInterval(() => void this.sweepReceipts(), intervalMs);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running;
  }

  static isExpoToken(token: string): boolean {
    return EXPO_TOKEN.test(token);
  }

  /**
   * Registers a device for `userId`, moving it off any previous user.
   *
   * A single `INSERT ... ON CONFLICT ("token") DO UPDATE` keyed on the unique
   * token constraint: the row is never deleted first, so a failed reassignment
   * leaves the last committed registration intact, and concurrent registrations
   * of the same token collapse onto one row instead of racing.
   */
  async register(userId: string, token: string, platform: string): Promise<PushToken> {
    const result = await this.tokens
      .createQueryBuilder()
      .insert()
      .into(PushToken)
      .values({ userId, token, platform })
      .orUpdate(['userId', 'platform'], ['token'])
      .returning('*')
      .execute();
    const row = (result.raw as PushToken[] | undefined)?.[0];
    return row ?? this.tokens.create({ userId, token, platform });
  }

  async unregister(userId: string, token: string): Promise<void> {
    await this.tokens.delete({ userId, token });
  }

  /** Pushes to every device of `userId`. Never throws; forgets dead tokens. */
  async sendToUser(userId: string, title: string, body: string, data?: Record<string, unknown>): Promise<void> {
    const devices = await this.tokens.find({ where: { userId } });
    if (devices.length === 0) return;
    const messages: PushMessage[] = devices.map((d) => ({ to: d.token, title, body, data }));
    try {
      const tickets = await this.transport.send(messages);
      const dead = tickets.filter((t) => t.error === 'DeviceNotRegistered').map((t) => t.token);
      if (dead.length) await this.tokens.delete({ token: In(dead) });
      if (this.receipts) {
        const rows = tickets
          .filter((t) => t.receiptId)
          .map((t) => this.receipts!.create({ receiptId: t.receiptId as string, token: t.token }));
        if (rows.length) await this.receipts.save(rows);
      }
    } catch (err) {
      this.logger.warn(`Push to ${userId} failed: ${(err as Error).message}`);
    }
  }

  /**
   * Fetches pending receipts in oldest-first pages under a per-run budget and
   * prunes tokens reported dead. Unresolved rows are deferred to the back of
   * the queue so a stuck lookup cannot starve later ready receipts.
   */
  sweepReceipts(): Promise<void> {
    return this.running ??= this.runSweep().catch(err => { this.logger.warn(String(err)); }).finally(() => { this.running = null; });
  }

  private async runSweep(): Promise<void> {
    if (!this.receipts) return;
    const pageSize = Math.max(1, Number(process.env.PUSH_RECEIPT_PAGE_SIZE ?? 100));
    const budget = Math.max(1, Number(process.env.PUSH_RECEIPT_BUDGET ?? 500));
    const deferred: string[] = [];
    let fetched = 0;
    let cursor: { createdAt: Date; id: string } | null = null;

    while (fetched < budget) {
      const limit = Math.min(pageSize, budget - fetched);
      const page = await this.receipts.find({
        order: { createdAt: 'ASC', id: 'ASC' },
        take: limit,
        ...(cursor
          ? {
              where: [
                { createdAt: cursor.createdAt, id: MoreThan(cursor.id) },
                { createdAt: MoreThan(cursor.createdAt) },
              ],
            }
          : {}),
      });
      if (page.length === 0) break;
      fetched += page.length;
      const last = page[page.length - 1];
      cursor = { createdAt: last.createdAt, id: last.id };

      const byId = new Map(page.map((r) => [r.receiptId, r]));
      let results: Array<{ id: string; status: string; details?: { error?: string } }> = [];
      try {
        results = await this.transport.getReceipts([...byId.keys()]);
      } catch (err) {
        this.logger.warn(`Receipt fetch failed: ${(err as Error).message}`);
        deferred.push(...byId.keys());
        continue;
      }
      const deadTokens: string[] = [];
      const processed = new Set<string>();
      for (const r of results) {
        processed.add(r.id);
        if (r.details?.error === 'DeviceNotRegistered') {
          const row = byId.get(r.id);
          if (row) deadTokens.push(row.token);
        }
      }
      if (deadTokens.length) await this.tokens.delete({ token: In(deadTokens) });
      if (processed.size) await this.receipts.delete({ receiptId: In([...processed]) });
      for (const id of byId.keys()) if (!processed.has(id)) deferred.push(id);
      if (page.length < limit) break;
    }

    if (deferred.length) {
      // Re-stamp unresolved rows so they move behind fresh receipts next run.
      await this.receipts.update({ receiptId: In(deferred) }, { createdAt: new Date() });
    }
  }
}
