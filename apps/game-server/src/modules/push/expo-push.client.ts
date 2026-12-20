import { Injectable, Logger } from '@nestjs/common';

export const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';
export const EXPO_RECEIPTS_URL = 'https://exp.host/--/api/v2/push/getReceipts';
const BATCH = 100; // Expo accepts up to 100 messages per request
/** Default per-request deadline for Expo calls, in milliseconds. */
export const DEFAULT_EXPO_TIMEOUT_MS = 10_000;

/** How an Expo HTTP failure is classified. */
export type ExpoFailureKind = 'timeout' | 'network' | 'http' | 'parse';

export class ExpoRequestError extends Error {
  constructor(
    readonly kind: ExpoFailureKind,
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'ExpoRequestError';
  }
}

/** Runs `fn` with an AbortController that fires after `timeoutMs` (0 disables). */
async function withDeadline<T>(timeoutMs: number, fn: (signal?: AbortSignal) => Promise<T>): Promise<T> {
  if (timeoutMs <= 0) return fn(undefined);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fn(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

/** POSTs JSON to Expo and classifies transport, timeout, HTTP and parse failures. */
async function postExpo<T>(url: string, body: unknown, headers: Record<string, string>, timeoutMs: number): Promise<T> {
  let res: Response;
  try {
    res = await withDeadline(timeoutMs, (signal) =>
      fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json', ...headers },
        body: JSON.stringify(body),
        signal,
      }),
    );
  } catch (err) {
    const aborted = (err as { name?: string })?.name === 'AbortError';
    throw new ExpoRequestError(
      aborted ? 'timeout' : 'network',
      aborted ? `Expo request timed out after ${timeoutMs}ms` : `Expo request failed: ${(err as Error).message}`,
    );
  }
  if (!res.ok) {
    throw new ExpoRequestError('http', `Expo responded HTTP ${res.status}`, res.status);
  }
  try {
    return (await res.json()) as T;
  } catch (err) {
    throw new ExpoRequestError('parse', `Expo returned invalid JSON: ${(err as Error).message}`);
  }
}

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

  constructor(
    private readonly accessToken?: string,
    private readonly timeoutMs: number = DEFAULT_EXPO_TIMEOUT_MS,
  ) {
    super();
  }

  async getReceipts(receiptIds: string[]): Promise<PushReceiptResult[]> {
    if (receiptIds.length === 0) return [];
    const out: PushReceiptResult[] = [];
    for (let i = 0; i < receiptIds.length; i += BATCH) {
      const batch = receiptIds.slice(i, i + BATCH);
      try {
        const json = await postExpo<{ data?: Record<string, { status: string; details?: { error?: string } }> }>(
          EXPO_RECEIPTS_URL,
          { ids: batch },
          {},
          this.timeoutMs,
        );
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
        const json = await postExpo<{ data?: Array<{ status: string; id?: string; details?: { error?: string } }> }>(
          EXPO_PUSH_URL,
          batch.map((m) => ({ ...m, sound: 'default' })),
          this.accessToken ? { authorization: `Bearer ${this.accessToken}` } : {},
          this.timeoutMs,
        );
        batch.forEach((m, idx) => {
          const t = json.data?.[idx];
          tickets.push({ token: m.to, ok: t?.status === 'ok', receiptId: t?.id, error: t?.details?.error });
        });
      } catch (err) {
        const kind = err instanceof ExpoRequestError ? err.kind : 'network';
        this.logger.warn(`Expo push failed (${kind}): ${(err as Error).message}`);
        const error = kind === 'timeout' ? 'Timeout' : kind === 'http' ? 'HttpError' : 'NetworkError';
        batch.forEach((m) => tickets.push({ token: m.to, ok: false, error }));
      }
    }
    return tickets;
  }
}

/** Records messages instead of sending them. Used when push is disabled. */
export class RecordingPushTransport extends PushTransport {
  readonly sent: PushMessage[] = [];

  /** Recording mode never polls Expo: receipts are reported as delivered. */
  async getReceipts(receiptIds: string[]): Promise<Array<{ id: string; status: string; details?: { error?: string } }>> {
    return receiptIds.map((id) => ({ id, status: 'ok' }));
  }

  async send(messages: PushMessage[]): Promise<PushTicket[]> {
    this.sent.push(...messages);
    return messages.map((m) => ({ token: m.to, ok: true }));
  }
}
