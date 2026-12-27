import { hasEnoughStake, isPotPastDeadline, walletPotView } from '../src/lib/escrow';
import { derivePotView, type OnChainPot } from '@lyricsflip-toolkit/sdk';

function pot(deadlineLedger: number): OnChainPot {
  return {
    token: 'C...TOKEN',
    playerA: 'G...A',
    playerB: 'G...B',
    stakeAmount: '100',
    playerAStaked: true,
    playerBStaked: true,
    status: 'staked',
    deadlineLedger,
  };
}

describe('isPotPastDeadline', () => {
  it('is true once the latest ledger is past the deadline', () => {
    expect(isPotPastDeadline(pot(10), 11)).toBe(true);
  });

  it('is false at or before the deadline', () => {
    expect(isPotPastDeadline(pot(10), 10)).toBe(false);
    expect(isPotPastDeadline(pot(10), 9)).toBe(false);
  });
});

describe('hasEnoughStake', () => {
  it('is true when the balance covers the stake', () => {
    expect(hasEnoughStake(100n, 100n)).toBe(true);
    expect(hasEnoughStake(150n, 100n)).toBe(true);
  });

  it('is false when the balance is short', () => {
    expect(hasEnoughStake(99n, 100n)).toBe(false);
    expect(hasEnoughStake(0n, 1n)).toBe(false);
  });
});

describe('derived pot view in the refund UI', () => {
  const playerA = 'G...A';
  const playerB = 'G...B';
  const base = pot(10);

  function snapshot(potView: ReturnType<typeof derivePotView>) {
    return { pot: base, pastDeadline: potView.pastDeadline, latestLedger: 11, view: potView };
  }

  it('shows A returned and B the remaining deposit when A claims first', () => {
    const view = derivePotView({ ...base, playerAStaked: false }, 11);
    const state = snapshot(view);
    expect(walletPotView(state, playerA)).toMatchObject({ depositState: 'returned' });
    expect(walletPotView(state, playerA)?.claimable).toBe(false);
    expect(walletPotView(state, playerB)).toMatchObject({ depositState: 'held' });
    expect(walletPotView(state, playerB)?.claimable).toBe(true);
    expect(view.remainingPot).toBe('100');
  });

  it('shows both players fully refunded when B claims last', () => {
    const view = derivePotView(
      { ...base, playerAStaked: false, playerBStaked: false, status: 'refunded' },
      11,
    );
    const state = snapshot(view);
    expect(walletPotView(state, playerA)).toMatchObject({ depositState: 'refunded' });
    expect(walletPotView(state, playerB)).toMatchObject({ depositState: 'refunded' });
    expect(view.fullyRefunded).toBe(true);
    expect(view.remainingPot).toBe('0');
  });
});

describe('independent escrow access (offline game API)', () => {
  const CONTRACT_ID = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM';
  const RPC_URL = 'https://soroban-testnet.stellar.org';
  const POT_ID = 'pot-1';

  const originalEnv = { ...process.env };

  afterEach(() => {
    jest.resetModules();
    jest.restoreAllMocks();
    process.env = { ...originalEnv };
  });

  function loadEscrowContextModule() {
    jest.resetModules();
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require('../src/lib/escrow') as typeof import('../src/lib/escrow');
  }

  it('reads a pot from a reachable RPC fixture without calling the game API', async () => {
    process.env.EXPO_PUBLIC_PVP_ESCROW_CONTRACT_ID = CONTRACT_ID;
    process.env.EXPO_PUBLIC_SOROBAN_RPC_URL = RPC_URL;
    process.env.EXPO_PUBLIC_STELLAR_NETWORK_PASSPHRASE = 'Test SDF Network ; September 2015';

    const gameApiFetch = jest.fn(() => {
      throw new Error('game API is offline');
    });
    global.fetch = gameApiFetch as unknown as typeof fetch;

    const fixturePot = pot(42);
    const readPot = jest.fn().mockResolvedValue(fixturePot);

    jest.doMock('@lyricsflip-toolkit/sdk', () => {
      const actual = jest.requireActual('@lyricsflip-toolkit/sdk');
      return {
        ...actual,
        SorobanRpc: jest.fn().mockImplementation(() => ({ server: { getLatestLedger: async () => ({ sequence: 41 }) } })),
        PvpEscrowClient: jest.fn().mockImplementation(() => ({
          getPot: readPot,
        })),
      };
    });

    const { getEscrowContext } = loadEscrowContextModule();
    const context = await getEscrowContext({} as never);

    expect(context.contractId).toBe(CONTRACT_ID);
    expect(context.rpcUrl).toBe(RPC_URL);

    const result = await context.client.getPot(POT_ID);
    expect(result).toEqual(fixturePot);
    expect(readPot).toHaveBeenCalledWith(POT_ID);

    const snapshot = await loadEscrowContextModule().getPotSnapshot({} as never, POT_ID);
    expect(snapshot.pot).toEqual(fixturePot);
    expect(readPot).toHaveBeenCalledTimes(2);

    expect(gameApiFetch).not.toHaveBeenCalled();
  });

  it('rejects with actionable setup guidance when the contract id is missing', async () => {
    delete process.env.EXPO_PUBLIC_PVP_ESCROW_CONTRACT_ID;
    process.env.EXPO_PUBLIC_SOROBAN_RPC_URL = RPC_URL;
    process.env.EXPO_PUBLIC_STELLAR_NETWORK_PASSPHRASE = 'Test SDF Network ; September 2015';

    const gameApiFetch = jest.fn(() => {
      throw new Error('game API is offline');
    });
    global.fetch = gameApiFetch as unknown as typeof fetch;

    const { getEscrowContext } = loadEscrowContextModule();

    await expect(getEscrowContext({} as never)).rejects.toThrow(
      /EXPO_PUBLIC_PVP_ESCROW_CONTRACT_ID/,
    );
    await expect(getEscrowContext({} as never)).rejects.toThrow(
      /\.env\.example|testnet|contract/i,
    );

    expect(gameApiFetch).not.toHaveBeenCalled();
  });
});