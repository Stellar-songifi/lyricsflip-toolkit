import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { PushMessage, PushTransport } from './expo-push.client';
import { PushReceipt } from './push-receipt.entity';
import { PushToken } from './push-token.entity';

const EXPO_TOKEN = /^Expo(nent)?PushToken\[[A-Za-z0-9_-]+\]$/;

@Injectable()
export class PushService {
  private readonly logger = new Logger(PushService.name);

  constructor(
    @InjectRepository(PushToken) private readonly tokens: Repository<PushToken>,
    private readonly transport: PushTransport,
    @InjectRepository(PushReceipt) private readonly receipts?: Repository<PushReceipt>,
  ) {}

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

  /** Fetches pending receipts and prunes tokens reported dead. */
  async sweepReceipts(): Promise<void> {
    if (!this.receipts) return;
    const pending = await this.receipts.find();
    if (pending.length === 0) return;
    const ids = pending.map((r) => r.receiptId);
    let results: Array<{ id: string; status: string; details?: { error?: string } }> = [];
    try {
      results = await this.transport.getReceipts(ids);
    } catch (err) {
      this.logger.warn(`Receipt fetch failed: ${(err as Error).message}`);
      return;
    }
    const deadTokens: string[] = [];
    const processed = new Set<string>();
    for (const r of results) {
      // A receipt that came back as an error (timeout, HTTP failure, ...) is left
      // pending so the next sweep retries it.
      if (r.status === 'error') continue;
      processed.add(r.id);
      if (r.details?.error === 'DeviceNotRegistered') {
        const row = pending.find((p) => p.receiptId === r.id);
        if (row) deadTokens.push(row.token);
      }
    }
    if (deadTokens.length) await this.tokens.delete({ token: In(deadTokens) });
    if (processed.size) await this.receipts.delete({ receiptId: In([...processed]) });
  }
}
