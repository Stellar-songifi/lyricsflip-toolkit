import { describe, it, expect, vi } from 'vitest';
import { SorobanRpcClient } from './soroban-rpc';

/**
 * LF-103: Preserve ambiguity through failover and restart.
 *
 * A submission can lose an endpoint response and then receive a rejection
 * elsewhere. Recovery must rely on a stable hash and a confirmation path that
 * works across client instances, without re-sending the transaction.
 */

describe('SorobanRpcClient ambiguity across failover and restart', () => {
  const TX_HASH = 'a'.repeat(64);

  /**
   * Scripted multi-endpoint fixture with a lost acknowledgement.
   *
   * - Endpoint A accepts the send but the response is lost (network error).
   * - Endpoint B rejects the send (e.g. duplicate / already-seen).
   * - Lookup on either endpoint returns the original hash as confirmed.
   */
  function createLostAckFixture() {
    const sendCalls: Array<{ endpoint: string; tx: unknown }> = [];
    const lookupCalls: Array<{ endpoint: string; hash: string }> = [];

    const endpoints = [
      {
        url: 'https://rpc-a.example',
        sendTransaction: vi.fn(async (tx: unknown) => {
          sendCalls.push({ endpoint: 'a', tx });
          // Acknowledgement is lost after the node accepted the tx.
          throw new Error('ECONNRESET: lost acknowledgement');
        }),
        getTransaction: vi.fn(async (hash: string) => {
          lookupCalls.push({ endpoint: 'a', hash });
          return { status: 'SUCCESS', hash };
        }),
      },
      {
        url: 'https://rpc-b.example',
        sendTransaction: vi.fn(async (tx: unknown) => {
          sendCalls.push({ endpoint: 'b', tx });
          // Failover endpoint rejects the duplicate submission.
          throw new Error('txBadSeq: transaction already submitted');
        }),
        getTransaction: vi.fn(async (hash: string) => {
          lookupCalls.push({ endpoint: 'b', hash });
          return { status: 'SUCCESS', hash };
        }),
      },
    ];

    return { endpoints, sendCalls, lookupCalls };
  }

  /**
   * Minimal test host that persists the returned hash so a fresh client can
   * resume through lookup after a restart.
   */
  function createTestHost() {
    const store = new Map<string, string>();
    return {
      persistHash(key: string, hash: string) {
        store.set(key, hash);
      },
      loadHash(key: string): string | undefined {
        return store.get(key);
      },
    };
  }

  it('reports pending on ambiguous delivery and confirms the original hash from a fresh client without re-sending', async () => {
    const fixture = createLostAckFixture();
    const host = createTestHost();

    const firstClient = new SorobanRpcClient({
      endpoints: fixture.endpoints.map((e) => e.url),
      // Inject the scripted endpoints so the client uses the fixture.
      transport: {
        sendTransaction: async (url: string, tx: unknown) => {
          const ep = fixture.endpoints.find((e) => e.url === url)!;
          return ep.sendTransaction(tx);
        },
        getTransaction: async (url: string, hash: string) => {
          const ep = fixture.endpoints.find((e) => e.url === url)!;
          return ep.getTransaction(hash);
        },
      },
    } as any);

    // First client submits; delivery is ambiguous (lost ack + rejection).
    const result = await firstClient.submitTransaction({ hash: TX_HASH } as any);

    // Acceptance: first client reports pending on ambiguous delivery.
    expect(result.status).toBe('pending');
    expect(result.hash).toBe(TX_HASH);

    // Persist the returned hash in the test host.
    host.persistHash('tx', result.hash);

    const sendsAfterFirst = fixture.sendCalls.length;

    // Fresh client instance resumes through lookup only.
    const freshClient = new SorobanRpcClient({
      endpoints: fixture.endpoints.map((e) => e.url),
      transport: {
        sendTransaction: async (url: string, tx: unknown) => {
          const ep = fixture.endpoints.find((e) => e.url === url)!;
          return ep.sendTransaction(tx);
        },
        getTransaction: async (url: string, hash: string) => {
          const ep = fixture.endpoints.find((e) => e.url === url)!;
          return ep.getTransaction(hash);
        },
      },
    } as any);

    const persistedHash = host.loadHash('tx')!;
    const confirmed = await freshClient.getTransaction(persistedHash);

    // Acceptance: fresh client confirms the original hash with no additional send.
    expect(confirmed.hash).toBe(TX_HASH);
    expect(confirmed.status).toBe('SUCCESS');
    expect(fixture.sendCalls.length).toBe(sendsAfterFirst);
    expect(fixture.lookupCalls.some((c) => c.hash === TX_HASH)).toBe(true);
  });
});
