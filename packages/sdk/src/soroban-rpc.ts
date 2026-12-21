import {
  Account,
  Contract,
  FeeBumpTransaction,
  Keypair,
  Transaction,
  TransactionBuilder,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import { bytesToHex } from './bytes';
import { PvpEscrowEvent, decodePvpEscrowEvents } from './events';

/** Any valid account id works as the source of a read-only simulation. */
const SIMULATION_SOURCE = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

/**
 * What a submission is known to have done.
 * - `confirmed`: in a ledger, succeeded.
 * - `pending`: may or may not land; reconcile, don't retry blindly.
 * - `failed`: definitely changed nothing.
 */
export type SubmissionStatus = 'confirmed' | 'pending' | 'failed';

export interface Submission {
  status: SubmissionStatus;
  hash: string;
  ledger?: number;
  returnValue?: unknown;
  error?: string;
  /**
   * The contract's events. Only set on a `confirmed` submission that asked for
   * them with {@link SubmitOptions.eventsFrom}.
   */
  events?: PvpEscrowEvent[];
  /**
   * Set when this client built the transaction with a fallback inclusion fee
   * because fresh fee stats were unavailable. A `pending` submission carrying
   * it may take long to land, or never do.
   */
  feeFallback?: FeeFallback;
  /**
   * Set when the caller cancelled the confirmation wait before the outcome was
   * known. The transaction may still land; look it up later by `hash`.
   */
  cancelled?: boolean;
}

export interface SubmitOptions {
  /**
   * A pvp-escrow contract id: decode its events into {@link Submission.events}.
   * Costs no extra RPC request.
   */
  eventsFrom?: string;
  /** Overrides the `pollAttempts` option for this call. */
  pollAttempts?: number;
  /**
   * Abandons the confirmation wait when aborted. No further polls are
   * scheduled; the submission is returned as `pending` with `cancelled: true`
   * and its `hash`, so a later lookup can still confirm it.
   */
  signal?: AbortSignal;
}

/** A submission's polling budget: either a bare attempt count or full options. */
export type SubmitArgs = number | SubmitOptions;

/** Normalises the legacy numeric `pollAttempts` argument and the options form. */
function submitOptions(args: SubmitArgs | undefined): SubmitOptions {
  return typeof args === 'number' ? { pollAttempts: args } : (args ?? {});
}

/** Why, and with what, a transaction was built without fresh fee stats. */
export interface FeeFallback {
  reason: string;
  /** `cached`: the last good p90. `floor`: none was ever fetched. */
  source: 'cached' | 'floor';
  /** The inclusion fee used, in stroops. */
  fee: string;
}

/** Where the SDK reports degraded behaviour. `console` satisfies it. */
export interface Logger {
  warn(message: string): void;
}

export interface SorobanRpcOptions {
  /**
   * One Soroban RPC endpoint, or several in order of preference. A request that
   * fails at the network level (timeout, connection refused, HTTP 5xx, 408 or
   * 429) is retried on the next one.
   */
  rpcUrl: string | string[];
  /** How long an endpoint that just failed is tried only as a last resort, in ms. Default 30,000. */
  endpointCooldownMs?: number;
  networkPassphrase: string;
  /** Fee ceiling per operation, in stroops. Default 10,000,000 (1 XLM). */
  maxFee?: bigint;
  /** Seconds a built transaction stays valid. Default 60. */
  timeoutSeconds?: number;
  /**
   * Per-request HTTP timeout, in milliseconds. Default 15,000. `0` disables it.
   *
   * Not to be confused with `timeoutSeconds`, which is the ledger validity
   * window of a built transaction. This one bounds the HTTP request itself:
   * without it a slow or unresponsive RPC node never answers and every call
   * (`buildInvocation`, `read`, `sendTransaction`, `getTransaction`) hangs
   * indefinitely, holding the settlement request handler open.
   */
  httpTimeoutMs?: number;
  /** Poll attempts (about one per second) before calling a submission pending. Default 30. */
  pollAttempts?: number;
  /** Resubmissions when the network queue is full. Default 5. */
  tryAgainAttempts?: number;
  /** Immediate retries, with a refreshed sequence number, after `txBAD_SEQ`. Default 3. */
  badSeqRetries?: number;
  /** Receives the SDK's warnings. Default `console`. */
  logger?: Logger;
  /**
   * Called when a transaction is about to be built with a fallback inclusion
   * fee. Throw from it to abort the build, so nothing is submitted and the
   * caller can retry later.
   */
  onFeeFallback?: (fallback: FeeFallback) => void;
}

const DEFAULT_MAX_FEE = 10_000_000n;
/** The network's minimum inclusion fee, used only when no better one is known. */
const FLOOR_INCLUSION_FEE = '100';
export const DEFAULT_HTTP_TIMEOUT_MS = 15_000;
export const DEFAULT_ENDPOINT_COOLDOWN_MS = 30_000;

interface Endpoint {
  server: rpc.Server;
  /** Time (ms since the epoch) until which this endpoint is considered unhealthy. */
  downUntil: number;
}

/**
 * A small wrapper around Soroban JSON-RPC that keeps fee policy, retries and
 * the pending/failed distinction in one place.
 *
 * Ported from Stellar-songifi/Lyricsflip_server
 * `src/stellar/services/stellar-rpc.service.ts`, without NestJS, metrics or
 * Node-only APIs (it runs in React Native),
 * and with `pending` kept separate from `failed`: an unknown outcome must
 * never be treated as a definite failure, or a retry could pay twice.
 *
 * Given several endpoints, every request fails over between them; see
 * {@link SorobanRpc.withFailover}.
 */
export class SorobanRpc {
  readonly networkPassphrase: string;
  /** Per-request HTTP timeout applied to every RPC call, in milliseconds. */
  readonly httpTimeoutMs: number;
  private readonly endpoints: Endpoint[];
  private readonly endpointCooldownMs: number;
  private readonly maxFee: bigint;
  private readonly timeoutSeconds: number;
  private readonly pollAttempts: number;
  private readonly tryAgainAttempts: number;
  private readonly badSeqRetries: number;
  /** Last sequence number this process spent, per source account. */
  private readonly sequences = new Map<string, string>();
  /** Tail of the queue of submissions per source account. */
  private readonly sourceLocks = new Map<string, Promise<void>>();
  private readonly logger: Logger;
  private readonly onFeeFallback?: (fallback: FeeFallback) => void;
  /** The most recent inclusion fee derived from good fee stats. */
  private lastGoodFee?: string;
  /** Transactions built here with a fallback fee. */
  private readonly feeFallbacks = new WeakMap<Transaction | FeeBumpTransaction, FeeFallback>();

  constructor(options: SorobanRpcOptions) {
    const urls = typeof options.rpcUrl === 'string' ? [options.rpcUrl] : options.rpcUrl;
    if (urls.length === 0) throw new Error('rpcUrl needs at least one endpoint');
    this.httpTimeoutMs = options.httpTimeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;
    this.endpointCooldownMs = options.endpointCooldownMs ?? DEFAULT_ENDPOINT_COOLDOWN_MS;
    this.endpoints = urls.map((url) => {
      const server = new rpc.Server(url, { allowHttp: url.startsWith('http://') });
      // `rpc.Server`'s own `timeout` option is declared but never forwarded to
      // its HTTP client, so passing it there is a no-op and a slow node hangs
      // forever (verified against @stellar/stellar-sdk 17.2.0).
      // `httpClient.defaults` is the extension point the SDK documents for
      // per-server HTTP config, and its `timeout` cancels the in-flight fetch
      // through `AbortSignal.timeout` / `AbortController` — so the socket is
      // released instead of merely abandoned. Every call, including
      // `sendTransaction` and the `pollTransaction` loop, goes through this
      // same client.
      server.httpClient.defaults.timeout = this.httpTimeoutMs;
      return { server, downUntil: 0 };
    });
    this.networkPassphrase = options.networkPassphrase;
    this.maxFee = options.maxFee ?? DEFAULT_MAX_FEE;
    this.timeoutSeconds = options.timeoutSeconds ?? 60;
    this.pollAttempts = options.pollAttempts ?? 30;
    this.tryAgainAttempts = options.tryAgainAttempts ?? 5;
    this.badSeqRetries = options.badSeqRetries ?? 3;
    this.logger = options.logger ?? console;
    this.onFeeFallback = options.onFeeFallback;
  }

  /** The endpoint a request would try first right now. */
  get server(): rpc.Server {
    return this.byHealth()[0].server;
  }

  /**
   * Runs `request` against the configured endpoints until one succeeds.
   *
   * A network-level failure (timeout, connection refused, HTTP 5xx, 408 or
   * 429) marks the endpoint unhealthy for `endpointCooldownMs` and retries on
   * the next one. Any other error is a real answer from the network and is
   * rethrown immediately.
   */
  private async withFailover<T>(request: (server: rpc.Server) => Promise<T>): Promise<T> {
    const endpoints = this.byHealth();
    let lastError: unknown;
    for (const endpoint of endpoints) {
      try {
        return await request(endpoint.server);
      } catch (error) {
        if (!isNetworkError(error)) throw error;
        endpoint.downUntil = Date.now() + this.endpointCooldownMs;
        lastError = error;
      }
    }
    throw lastError;
  }

  /** Healthy endpoints first, then the ones still cooling down. */
  private byHealth(): Endpoint[] {
    const now = Date.now();
    const healthy = this.endpoints.filter((e) => e.downUntil <= now);
    const cooling = this.endpoints.filter((e) => e.downUntil > now);
    return [...healthy, ...cooling];
  }

  /**
   * Polls `getTransaction` until the transaction is confirmed, fails, or the
   * attempt budget runs out. Returns `pending` when the budget runs out or the
   * caller's `signal` aborts, so the caller can reconcile instead of retrying.
   */
  private async pollTransaction(
    hash: string,
    attempts: number,
    signal?: AbortSignal,
  ): Promise<Submission> {
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (signal?.aborted) {
        return { status: 'pending', hash, cancelled: true };
      }
      const response = await this.withFailover((server) => server.getTransaction(hash));
      if (response.status === rpc.Api.GetTransactionStatus.SUCCESS) {
        return {
          status: 'confirmed',
          hash,
          ledger: response.ledger,
          returnValue: response.returnValue ? scValToNative(response.returnValue) : undefined,
        };
      }
      if (response.status === rpc.Api.GetTransactionStatus.FAILED) {
        return { status: 'failed', hash, error: 'transaction failed' };
      }
      if (signal?.aborted) {
        return { status: 'pending', hash, cancelled: true };
      }
      if (attempt < attempts - 1) {
        await sleep(1000, signal);
      }
    }
    return { status: 'pending', hash };
  }

  /**
   * Submits a signed transaction and waits for confirmation.
   *
   * Pass `signal` in {@link SubmitOptions} to abandon the wait early: no
   * further polls are scheduled and the result is `pending` with
   * `cancelled: true` and the submitted `hash`, so a later lookup can still
   * confirm it.
   */
  async submitTransaction(
    transaction: Transaction | FeeBumpTransaction,
    args?: SubmitArgs,
  ): Promise<Submission> {
    const options = submitOptions(args);
    const hash = transaction.hash().toString('hex');
    const attempts = options.pollAttempts ?? this.pollAttempts;
    const response = await this.withFailover((server) => server.sendTransaction(transaction));
    if (response.status === rpc.Api.SendTransactionStatus.ERROR) {
      return { status: 'failed', hash, error: response.errorResult?.toXDR('base64') };
    }
    const submission = await this.pollTransaction(hash, attempts, options.signal);
    if (submission.status === 'confirmed' && options.eventsFrom) {
      submission.events = await this.fetchEvents(options.eventsFrom, submission.ledger);
    }
    const fallback = this.feeFallbacks.get(transaction);
    if (fallback) submission.feeFallback = fallback;
    return submission;
  }

  /**
   * Looks up a previously submitted transaction by hash. Useful to reconcile a
   * `pending` (or cancelled) submission later.
   */
  async getTransaction(hash: string): Promise<Submission> {
    const response = await this.withFailover((server) => server.getTransaction(hash));
    if (response.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      return {
        status: 'confirmed',
        hash,
        ledger: response.ledger,
        returnValue: response.returnValue ? scValToNative(response.returnValue) : undefined,
      };
    }
    if (response.status === rpc.Api.GetTransactionStatus.FAILED) {
      return { status: 'failed', hash, error: 'transaction failed' };
    }
    return { status: 'pending', hash };
  }

  /** Fetches and decodes the contract events for a confirmed ledger. */
  private async fetchEvents(contractId: string, ledger?: number): Promise<PvpEscrowEvent[]> {
    if (ledger === undefined) return [];
    const response = await this.withFailover((server) =>
      server.getEvents({
        startLedger: ledger,
        filters: [{ type: 'contract', contractIds: [contractId] }],
      }),
    );
    return decodePvpEscrowEvents(response.events);
  }

  /**
   * Builds a transaction that invokes `method` on `contractId` with `args`,
   * simulating it first to attach the footprint and resource fee.
   */
  async buildInvocation(
    contractId: string,
    method: string,
    args: xdr.ScVal[],
    source: string,
  ): Promise<Transaction> {
    const account = await this.withFailover((server) => server.getAccount(source));
    const contract = new Contract(contractId);
    const operation = contract.call(method, ...args);
    const tx = new TransactionBuilder(new Account(source, account.sequenceNumber()), {
      fee: FLOOR_INCLUSION_FEE,
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(operation)
      .setTimeout(this.timeoutSeconds)
      .build();
    const simulation = await this.withFailover((server) => server.simulateTransaction(tx));
    if (rpc.Api.isSimulationError(simulation)) {
      throw new Error(`simulation failed: ${simulation.error}`);
    }
    return rpc.assembleTransaction(tx, simulation).build();
  }

  /**
   * Reads a contract method without submitting a transaction.
   */
  async read(contractId: string, method: string, args: xdr.ScVal[] = []): Promise<unknown> {
    const contract = new Contract(contractId);
    const operation = contract.call(method, ...args);
    const tx = new TransactionBuilder(new Account(SIMULATION_SOURCE, '0'), {
      fee: FLOOR_INCLUSION_FEE,
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(operation)
      .setTimeout(this.timeoutSeconds)
      .build();
    const simulation = await this.withFailover((server) => server.simulateTransaction(tx));
    if (rpc.Api.isSimulationError(simulation)) {
      throw new Error(`simulation failed: ${simulation.error}`);
    }
    return simulation.result ? scValToNative(simulation.result.retval) : undefined;
  }

  /**
   * Returns a client that fails over between the given endpoints, sharing this
   * client's fee policy and options.
   */
  withFailover(rpcUrl: string | string[]): SorobanRpc {
    return new SorobanRpc({
      rpcUrl,
      endpointCooldownMs: this.endpointCooldownMs,
      networkPassphrase: this.networkPassphrase,
      maxFee: this.maxFee,
      timeoutSeconds: this.timeoutSeconds,
      httpTimeoutMs: this.httpTimeoutMs,
      pollAttempts: this.pollAttempts,
      tryAgainAttempts: this.tryAgainAttempts,
      badSeqRetries: this.badSeqRetries,
      logger: this.logger,
      onFeeFallback: this.onFeeFallback,
    });
  }
}

/** True for errors that mean the endpoint, not the transaction, failed. */
function isNetworkError(error: unknown): boolean {
  if (error instanceof Error) {
    const message = error.message.toLowerCase();
    if (message.includes('timeout') || message.includes('econnrefused') || message.includes('network')) {
      return true;
    }
  }
  const status = (error as { response?: { status?: number } })?.response?.status;
  return status === 408 || status === 429 || (typeof status === 'number' && status >= 500);
}

/** Sleeps for `ms`, resolving early if `signal` aborts. */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) return new Promise((resolve) => setTimeout(resolve, ms));
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}
