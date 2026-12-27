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
  /** Confirmation was stopped locally. The transaction may still land. */
  cancelled?: boolean;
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
}

export interface SubmitOptions {
  /** Stop confirmation polling without cancelling the transaction. */
  signal?: AbortSignal;
  /**
   * A pvp-escrow contract id: decode its events into {@link Submission.events}.
   * Costs no extra RPC request.
   */
  eventsFrom?: string;
  /** Overrides the `pollAttempts` option for this call. */
  pollAttempts?: number;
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

interface HealthEvent {
  /** Zero-based endpoint index, keeping URL credentials out of telemetry. */
  endpoint: number;
  elapsedMs: number;
}

export interface SorobanRpcOptions {
  onEndpointSwitch?: (event: { from: number; to: number; elapsedMs: number }) => void;
  onEndpointCooldown?: (event: HealthEvent) => void;
  onEndpointRecovery?: (event: HealthEvent) => void;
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

  private readonly observers: Pick<SorobanRpcOptions,
    'onEndpointSwitch' | 'onEndpointCooldown' | 'onEndpointRecovery'>;

  constructor(options: SorobanRpcOptions) {
    const { onEndpointSwitch, onEndpointCooldown, onEndpointRecovery } = options;
    this.observers = { onEndpointSwitch, onEndpointCooldown, onEndpointRecovery };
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
   * Runs `request` against the configured endpoints until one answers. Healthy
   * endpoints come first, in the order given; one that just failed is skipped
   * for `endpointCooldownMs`, and tried only if all the others fail too.
   *
   * Only network-level failures move on to the next endpoint. An answer from a
   * node, including an RPC or simulation error, is returned or thrown as is.
   * `request` may run more than once, so it must be safe to repeat.
   *
   * @param onEndpointFailure - Called each time an endpoint fails.
   */
  async withFailover<T>(
    request: (server: rpc.Server) => Promise<T>,
    onEndpointFailure?: () => void,
  ): Promise<T> {
    let lastError: unknown;
    const started = Date.now();
    let previous: number | undefined;
    for (const endpoint of this.byHealth()) {
      const index = this.endpoints.indexOf(endpoint);
      const elapsed = () => Date.now() - started;
      if (previous !== undefined) {
        const from = previous;
        observe(() => this.observers.onEndpointSwitch?.({ from, to: index, elapsedMs: elapsed() }));
      }
      try {
        const result = await request(endpoint.server);
        if (endpoint.downUntil) {
          endpoint.downUntil = 0;
          observe(() => this.observers.onEndpointRecovery?.({ endpoint: index, elapsedMs: elapsed() }));
        }
        return result;
      } catch (err) {
        if (!isEndpointFailure(err)) throw err;
        endpoint.downUntil = Date.now() + this.endpointCooldownMs;
        previous = index;
        observe(() => this.observers.onEndpointCooldown?.({ endpoint: index, elapsedMs: elapsed() }));
        lastError = err;
        onEndpointFailure?.();
      }
    }
    throw lastError;
  }

  private byHealth(): Endpoint[] {
    const now = Date.now();
    // The sort is stable, so healthy endpoints keep their configured order.
    return [...this.endpoints].sort(
      (a, b) => Math.max(a.downUntil, now) - Math.max(b.downUntil, now),
    );
  }

  /**
   * Builds `contractId.method(args)` from `source` and simulates it, so the
   * transaction carries the footprint, resource fee and auth entries.
   * Throws if simulation fails; nothing has been submitted at that point.
   */
  async buildInvocation(
    source: string | Account,
    contractId: string,
    method: string,
    args: xdr.ScVal[],
    timeoutSeconds = this.timeoutSeconds,
  ): Promise<Transaction> {
    const account =
      typeof source === 'string'
        ? await this.withFailover((server) => server.getAccount(source))
        : source;
    const { fee, fallback } = await this.inclusionFee();
    const transaction = new TransactionBuilder(account, {
      fee,
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(new Contract(contractId).call(method, ...args))
      .setTimeout(timeoutSeconds)
      .build();
    // Not `prepareTransaction`: it throws away the diagnostic events that say
    // which contract error a failed simulation hit.
    let prepared: Transaction;
    try {
      const simulation = await this.withFailover(server => server.simulateTransaction(transaction, undefined, undefined, true));
      if (rpc.Api.isSimulationError(simulation)) {
        throw new SimulationError(method, contractId, simulation.error, simulation.events);
      }
      prepared = rpc.assembleTransaction(transaction, simulation).build();
    } catch (err) {
      if (err instanceof SimulationError) throw err;
      throw new SimulationError(method, contractId, err);
    }
    if (fallback) this.feeFallbacks.set(prepared, fallback);
    return prepared;
  }

  /** Simulates a read-only call and returns its decoded result. Costs nothing. */
  async read(contractId: string, method: string, args: xdr.ScVal[]): Promise<unknown> {
    const source = new Account(SIMULATION_SOURCE, '0');
    const transaction = new TransactionBuilder(source, {
      fee: this.maxFee.toString(),
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(new Contract(contractId).call(method, ...args))
      .setTimeout(this.timeoutSeconds)
      .build();
    const simulation = await this.withFailover((server) => server.simulateTransaction(transaction));
    if (rpc.Api.isSimulationError(simulation)) {
      throw new SimulationError(method, contractId, simulation.error, simulation.events);
    }
    if (!rpc.Api.isSimulationSuccess(simulation) || !simulation.result) {
      throw new SimulationError(method, contractId, 'no return value');
    }
    return scValToNative(simulation.result.retval);
  }

  /**
   * Builds, signs and submits a transaction from `signer`'s account without
   * two concurrent calls colliding on its sequence number (#59).
   *
   * Calls for the same account are serialised from building until the network
   * has *accepted* the transaction, using a locally tracked sequence number;
   * waiting for the ledger happens outside the lock, so throughput isn't
   * limited by confirmation time. A `txBAD_SEQ` rejection (another process, or
   * a stale cache) refreshes the sequence from the network and retries at
   * once, up to `badSeqRetries` times, instead of surfacing as a failure.
   */
  async submitSequenced(
    signer: Keypair,
    build: (account: Account) => Promise<Transaction>,
    args: SubmitArgs = {},
  ): Promise<Submission> {
    const options = submitOptions(args);
    const source = signer.publicKey();
    let built: Transaction | undefined;
    type Queued = { done: Submission } | { hash: string };
    const queued = await this.withSourceLock<Queued>(source, async () => {
      for (let attempt = 0; ; attempt++) {
        const cached =
          this.sequences.get(source) ??
          (await this.withFailover((server) => server.getAccount(source))).sequenceNumber();
        // TransactionBuilder bumps the account it is given; hand it a copy.
        const transaction = await build(new Account(source, cached));
        built = transaction;
        transaction.sign(signer);
        const hash = hashHex(transaction);
        let sent: rpc.Api.SendTransactionResponse;
        let unanswered = false;
        try {
          sent = await this.sendWithBackoff(transaction, () => (unanswered = true));
        } catch (err) {
          // Unknown whether it reached the network: the sequence may be spent.
          this.sequences.delete(source);
          return { done: { status: 'pending', hash, error: `Submission error: ${message(err)}` } };
        }
        if (unanswered && isRejection(sent)) {
          // An endpoint that never answered may have accepted it, so this
          // rejection proves nothing: don't rebuild or report it failed.
          this.sequences.delete(source);
          return { hash };
        }
        if (sent.status === 'ERROR') {
          this.sequences.delete(source); // nothing was consumed, or our view is stale
          if (isBadSeq(sent) && attempt < this.badSeqRetries) continue;
          return {
            done: {
              status: 'failed',
              hash,
              error: `Rejected by the network: ${sent.errorResult?.toXDR('base64') ?? 'no result'}`,
            },
          };
        }
        if (sent.status === 'TRY_AGAIN_LATER') {
          this.sequences.delete(source);
          return { done: { status: 'failed', hash, error: 'Network queue full (TRY_AGAIN_LATER)' } };
        }
        // Accepted: the sequence is spent whether or not the transaction succeeds.
        this.sequences.set(source, transaction.sequence);
        return { hash };
      }
    });
    const submission = 'done' in queued ? queued.done : await this.waitFor(queued.hash, options);
    return this.withFeeFallback(submission, built);
  }

  /** Runs `task` after every earlier task for `source` has finished. */
  private async withSourceLock<T>(source: string, task: () => Promise<T>): Promise<T> {
    const previous = this.sourceLocks.get(source) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => (release = resolve));
    const chained = previous.then(() => current);
    this.sourceLocks.set(source, chained);
    await previous;
    try {
      return await task();
    } finally {
      release();
      if (this.sourceLocks.get(source) === chained) this.sourceLocks.delete(source);
    }
  }

  private async sendWithBackoff(
    transaction: Transaction,
    onEndpointFailure: () => void,
  ): Promise<rpc.Api.SendTransactionResponse> {
    for (let attempt = 0; ; attempt++) {
      // Resending the same signed envelope is safe: it can only apply once.
      const sent = await this.withFailover(
        (server) => server.sendTransaction(transaction),
        onEndpointFailure,
      );
      if (sent.status !== 'TRY_AGAIN_LATER' || attempt >= this.tryAgainAttempts) return sent;
      await sleep(500 * 2 ** attempt);
    }
  }

  /** Signs with `signers` and submits. */
  async signAndSubmit(
    transaction: Transaction,
    signers: Keypair[],
    args: SubmitArgs = {},
  ): Promise<Submission> {
    for (const signer of signers) transaction.sign(signer);
    return this.submit(transaction, args);
  }

  /**
   * Submits a signed transaction and waits for it to reach a ledger.
   * `sendTransaction` only queues; a queued transaction can still fail, so
   * this polls before reporting anything as confirmed.
   *
   * @param args - A `pollAttempts` override, or options carrying it plus `eventsFrom`.
   */
  async submit(
    transaction: Transaction | FeeBumpTransaction,
    args: SubmitArgs = {},
  ): Promise<Submission> {
    return this.withFeeFallback(await this.sendAndWait(transaction, submitOptions(args)), transaction);
  }

  private async sendAndWait(
    transaction: Transaction | FeeBumpTransaction,
    options: SubmitOptions,
  ): Promise<Submission> {
    const hash = hashHex(transaction);
    let sent: rpc.Api.SendTransactionResponse;
    let unanswered = false;
    for (let attempt = 0; ; attempt++) {
      try {
        sent = await this.withFailover(
          (server) => server.sendTransaction(transaction),
          () => (unanswered = true),
        );
      } catch (err) {
        // The request may have reached the network before failing.
        return { status: 'pending', hash, error: `Submission error: ${message(err)}` };
      }
      // TRY_AGAIN_LATER means the queue was full and the transaction was
      // not accepted; back off and resend.
      if (sent.status !== 'TRY_AGAIN_LATER' || attempt >= this.tryAgainAttempts) break;
      await sleep(500 * 2 ** attempt);
    }
    // If an endpoint never answered, it may have accepted the transaction, so
    // another one rejecting it doesn't prove it failed.
    if (isRejection(sent) && !unanswered) {
      return {
        status: 'failed',
        hash,
        error:
          sent.status === 'TRY_AGAIN_LATER'
            ? 'Network queue full (TRY_AGAIN_LATER)'
            : `Rejected by the network: ${sent.errorResult?.toXDR('base64') ?? 'no result'}`,
      };
    }
    // PENDING, DUPLICATE (this exact transaction is already in flight), or unknown.
    return this.waitFor(hash, options);
  }

  /**
   * Polls a submitted transaction; `pending` if it isn't visible yet.
   *
   * @param args - A `pollAttempts` override, or options carrying it plus `eventsFrom`.
   */
  async waitFor(hash: string, args: SubmitArgs = {}): Promise<Submission> {
    const options = submitOptions(args);
    const attempts = options.pollAttempts ?? this.pollAttempts;
    const { signal } = options;
    if (signal) {
      for (let i = 0; i < attempts && !signal.aborted; i++) {
        const result = await this.lookup(hash, options);
        if (result.status !== 'pending') return result;
        if (i + 1 < attempts && !signal.aborted) await pausePolling(signal);
      }
      return signal.aborted ? { status: 'pending', hash, cancelled: true } : { status: 'pending', hash };
    }
    try {
      // Poll each endpoint in turn: a node that times out mid-poll must not
      // stop the next one from confirming the same hash.
      const result = await this.withFailover((server) =>
        server.pollTransaction(hash, {
          attempts,
          sleepStrategy: rpc.LinearSleepStrategy,
        }),
      );
      return this.withEvents(toSubmission(hash, result), result, options);
    } catch (err) {
      return { status: 'pending', hash, error: `Could not confirm: ${message(err)}` };
    }
  }

  /** Looks a transaction up once, for reconciliation. */
  async lookup(hash: string, options: SubmitOptions = {}): Promise<Submission> {
    try {
      // Capture the selected endpoint's response once, then reuse the polling
      // decoder so event-enabled lookups return the requested events instead
      // of exiting early after failover.
      const result = await this.withFailover((server) => server.getTransaction(hash));
      return this.withEvents(toSubmission(hash, result), result, options);
    } catch (err) {
      return { status: 'pending', hash, error: `Lookup failed: ${message(err)}` };
    }
  }

  /**
   * The pvp-escrow events of a transaction, given its hash (one `getTransaction`
   * request) or a `getTransaction` result already in hand (none). Pass
   * `contractId` to ignore other contracts. A failed transaction has no events;
   * a hash the node can't find throws, since its events are unknown.
   */
  async transactionEvents(
    source: string | rpc.Api.GetTransactionResponse,
    contractId?: string,
  ): Promise<PvpEscrowEvent[]> {
    const result = typeof source === 'string' ? await this.server.getTransaction(source) : source;
    if (result.status === rpc.Api.GetTransactionStatus.NOT_FOUND) {
      throw new Error('Transaction not found, so its events are unknown');
    }
    return decodePvpEscrowEvents(result, contractId);
  }

  /** Decoding must never change what is known about the transaction itself. */
  private withEvents(
    submission: Submission,
    result: rpc.Api.GetTransactionResponse,
    { eventsFrom }: SubmitOptions,
  ): Submission {
    if (eventsFrom === undefined || submission.status !== 'confirmed') return submission;
    try {
      return { ...submission, events: decodePvpEscrowEvents(result, eventsFrom) };
    } catch (err) {
      this.logger.warn(`Could not decode the events of ${submission.hash}: ${message(err)}`);
      return submission;
    }
  }

  private withFeeFallback(submission: Submission, transaction?: Transaction | FeeBumpTransaction): Submission {
    const feeFallback = transaction && this.feeFallbacks.get(transaction);
    return feeFallback ? { ...submission, feeFallback } : submission;
  }

  /**
   * Wraps a player-signed `inner` transaction in a fee-bump paid by
   * `feeSource` (#60), so the player needs no XLM for fees. The inner
   * transaction is unchanged, so its signatures and checks
   * (`assertIsStake`) still apply. Returns the signed fee-bump and the most it
   * can cost, in stroops.
   *
   * Only the server builds fee-bumps: `fromXdr` keeps refusing fee-bump
   * envelopes sent by clients.
   */
  sponsorFee(inner: Transaction, feeSource: Keypair): { transaction: FeeBumpTransaction; maxFee: bigint } {
    // The fee-bump's per-operation rate must cover the inner rate, including
    // the Soroban resource fee, so bid the inner fee per operation.
    const transaction = TransactionBuilder.buildFeeBumpTransaction(
      feeSource,
      inner.fee,
      inner,
      this.networkPassphrase,
    );
    transaction.sign(feeSource);
    const fallback = this.feeFallbacks.get(inner);
    if (fallback) this.feeFallbacks.set(transaction, fallback);
    return { transaction, maxFee: BigInt(transaction.fee) };
  }

  /** Deserialises an envelope a wallet signed and returned. */
  fromXdr(envelope: string): Transaction {
    const parsed = TransactionBuilder.fromXDR(envelope, this.networkPassphrase);
    if (!(parsed instanceof Transaction)) {
      throw new Error('Fee-bump envelopes are not accepted here');
    }
    return parsed;
  }

  /**
   * p90 of recent Soroban inclusion fees, capped at `maxFee`. If the stats are
   * unavailable it warns, and uses the last good value or else the floor.
   */
  private async inclusionFee(): Promise<{ fee: string; fallback?: FeeFallback }> {
    let reason: string;
    try {
      const stats = await this.withFailover((server) => server.getFeeStats());
      const p90 = BigInt(stats.sorobanInclusionFee.p90);
      if (p90 > 0n) {
        this.lastGoodFee = (p90 < this.maxFee ? p90 : this.maxFee).toString();
        return { fee: this.lastGoodFee };
      }
      reason = `the reported p90 inclusion fee is ${p90}`;
    } catch (err) {
      reason = `getFeeStats failed: ${message(err)}`;
    }
    const fallback: FeeFallback = {
      reason,
      source: this.lastGoodFee === undefined ? 'floor' : 'cached',
      fee: this.lastGoodFee ?? FLOOR_INCLUSION_FEE,
    };
    const using = fallback.source === 'cached' ? 'the last known-good fee' : 'the minimum fee';
    this.logger.warn(`Inclusion fee fallback (${reason}): using ${using}, ${fallback.fee} stroops`);
    this.onFeeFallback?.(fallback);
    return { fee: fallback.fee, fallback };
  }
}

export class SimulationError extends Error {
  /**
   * The contract error code decoded from the simulation's diagnostic events.
   * `null`: they show the failure was not a contract error. `undefined`: there
   * were no error events to decode.
   */
  readonly contractErrorCode: number | null | undefined;

  constructor(method: string, contractId: string, cause: unknown, events: xdr.DiagnosticEvent[] = []) {
    super(`Simulation of ${method} on ${contractId} failed: ${message(cause)}`);
    this.name = 'SimulationError';
    this.contractErrorCode = decodeContractErrorCode(events);
  }
}

/**
 * Reads the error a simulation failed with from its diagnostic events (oldest
 * first). The host publishes an `error` event, with the `SCError` as its second
 * topic, in each frame the failure passes through; the last one is what the
 * call as a whole failed with, so an error a contract caught earlier is ignored.
 */
export function decodeContractErrorCode(events: xdr.DiagnosticEvent[]): number | null | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const [name, value] = events[i].event.body.v0.topics;
    if (name?.type !== 'scvSymbol' || value?.type !== 'scvError') continue;
    if (scValToNative(name) !== 'error') continue;
    return value.error.type === 'sceContract' ? value.error.contractCode : null;
  }
  return undefined;
}

/** Hex hash; `Transaction.hash()` is a Uint8Array with no radix `toString`. */
export function hashHex(transaction: Transaction | FeeBumpTransaction): string {
  return bytesToHex(transaction.hash());
}

function toSubmission(hash: string, result: rpc.Api.GetTransactionResponse): Submission {
  if (result.status === rpc.Api.GetTransactionStatus.SUCCESS) {
    return {
      status: 'confirmed',
      hash,
      ledger: result.ledger,
      returnValue: result.returnValue ? scValToNative(result.returnValue) : undefined,
    };
  }
  if (result.status === rpc.Api.GetTransactionStatus.FAILED) {
    return { status: 'failed', hash, ledger: result.ledger, error: 'Transaction failed on-chain' };
  }
  return { status: 'pending', hash, error: 'Not visible on the network yet' };
}

/**
 * True when `err` means the endpoint didn't answer properly (timeout,
 * connection failure, HTTP 5xx, 408 or 429), so another one is worth trying.
 * A JSON-RPC error or a failed simulation is an answer, and returns false.
 */
export function isEndpointFailure(err: unknown): boolean {
  const error = err as { isAxiosError?: boolean; response?: { status?: number } } | null;
  const status = error?.response?.status;
  if (status !== undefined) return status >= 500 || status === 408 || status === 429;
  // The SDK's HTTP client marks its own errors; a bare `TypeError` is what
  // `fetch` throws when no connection could be made.
  if (error?.isAxiosError) return true;
  return err instanceof TypeError && /fetch|network/i.test(err.message);
}

function isRejection(sent: rpc.Api.SendTransactionResponse): boolean {
  return sent.status === 'ERROR' || sent.status === 'TRY_AGAIN_LATER';
}

/** True when the network rejected a transaction for a stale sequence number. */
export function isBadSeq(sent: rpc.Api.SendTransactionResponse): boolean {
  const result = sent.errorResult?.result as { type?: string } | undefined;
  return result?.type === 'txBadSeq';
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function observe(notify: () => void): void {
  try {
    notify();
  } catch {
    // Telemetry must never cause a transaction to be retried.
  }
}

function pausePolling(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(finish, 1000);
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    }
    signal.addEventListener('abort', finish, { once: true });
  });
}
