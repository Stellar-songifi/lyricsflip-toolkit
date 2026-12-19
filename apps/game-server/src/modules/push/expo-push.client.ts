import { Injectable, Logger } from '@nestjs/common';

export const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';
const BATCH = 100; // Expo accepts up to 100 messages per request

export interface PushMessage {
  to: string;
  title: string;
  body: string;
  /** Delivered to the app; `url` is a deep link the app opens on tap. */
  data?: Record<string, unknown>;
}

export interface PushTicket {
  token: string;
  ok: boolean;
  /** Expo receipt id used to fetch delivery status later. */
  receiptId?: string;
  /** `DeviceNotRegistered` means the token is dead and should be forgotten. */
  error?: string;
}

/**
 * A receipt lookup result. Only entries the provider actually answered for are
 * present; ids missing from the response are still unknown and must be kept.
 */
export interface PushReceiptResult {
  id: string;
  status: string;
  details?: { error?: string };
}

/** Sends pushes. Swappable so tests and local runs never reach Expo. */
export abstract class PushTransport {
  abstract send(messages: PushMessage[]): Promise<PushTicket[]>;
  async getReceipts(receiptIds: string[]): Promise<PushReceiptResult[]> {
    return receiptIds.map((id) => ({ id, status: 'ok' }));
  }
}

/** Delivers through Expo's push service (no credentials needed for Expo push tokens). */
@Injectable()
export class ExpoPushTransport extends PushTransport {
  private readonly logger = new Logger(ExpoPushTransport.name);

  constructor(private readonly accessToken?: string) {
    super();
  }

  async getReceipts(receiptIds: string[]): Promise<PushReceiptResult[]> {
    if (receiptIds.length === 0) return [];
    const out: PushReceiptResult[] = [];
    for (let i = 0; i < receiptIds.length; i += BATCH) {
      const batch = receiptIds.slice(i, i + BATCH);
      try {
        const res = await fetch('https://exp.host/--/api/v2/push/getReceipts', {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ ids: batch }),
        });
        if (!res.ok) {
          this.logger.warn(`Expo receipt lookup failed with HTTP ${res.status}; keeping ${batch.length} receipt(s)`);
          continue;
        }
        const json = (await res.json()) as { data?: Record<string, { status: string; details?: { error?: string } }> };
        for (const id of batch) {
          const r = json.data?.[id];
          // Absent ids are still unknown: leave them out so the sweeper keeps them.
          if (!r) continue;
          out.push({ id, status: r.status, details: r.details });
        }
      } catch (err) {
        this.logger.warn(`Expo receipt lookup failed: ${(err as Error).message}; keeping ${batch.length} receipt(s)`);
      }
    }
    return out;
  }

  async send(messages: PushMessage[]): Promise<PushTicket[]> {
    const tickets: PushTicket[] = [];
    for (let i = 0; i < messages.length; i += BATCH) {
      const batch = messages.slice(i, i + BATCH);
      try {
        const res = await fetch(EXPO_PUSH_URL, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json',
            ...(this.accessToken ? { authorization: `Bearer ${this.accessToken}` } : {}),
          },
          body: JSON.stringify(batch.map((m) => ({ ...m, sound: 'default' }))),
        });
        const json = (await res.json()) as { data?: Array<{ status: string; id?: string; details?: { error?: string } }> };
        batch.forEach((m, idx) => {
          const t = json.data?.[idx];
          tickets.push({ token: m.to, ok: t?.status === 'ok', receiptId: t?.id, error: t?.details?.error });
        });
      } catch (err) {
        this.logger.warn(`Expo push failed: ${(err as Error).message}`);
        batch.forEach((m) => tickets.push({ token: m.to, ok: false, error: 'NetworkError' }));
      }
    }
    return tickets;
  }
}

/** Records messages instead of sending them. Used when push is disabled. */
export class RecordingPushTransport extends PushTransport {
  readonly sent: PushMessage[] = [];

  async getReceipts(receiptIds: string[]): Promise<Array<{ id: string; status: string; details?: { error?: string } }>> {
    if (receiptIds.length === 0) return [];
    const out: Array<{ id: string; status: string; details?: { error?: string } }> = [];
    for (let i = 0; i < receiptIds.length; i += BATCH) {
      const batch = receiptIds.slice(i, i + BATCH);
      try {
        const res = await fetch('https://exp.host/--/api/v2/push/getReceipts', {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ ids: batch }),
        });
        const json = (await res.json()) as { data?: Record<string, { status: string; details?: { error?: string } }> };
        for (const id of batch) {
          const r = json.data?.[id];
          out.push({ id, status: r?.status ?? 'error', details: r?.details });
        }
      } catch {
        batch.forEach((id) => out.push({ id, status: 'error' }));
      }
    }
    return out;
  }

  async send(messages: PushMessage[]): Promise<PushTicket[]> {
    this.sent.push(...messages);
    return messages.map((m) => ({ token: m.to, ok: true }));
  }
}
