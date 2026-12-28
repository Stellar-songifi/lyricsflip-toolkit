import 'reflect-metadata';
// Only the stroop helpers are needed; skip loading the RPC client.
jest.mock('@lyricsflip-toolkit/sdk', () => jest.requireActual('../../sdk/src/amount'));
import { WagerService } from '../src/wager/wager.service';
import { Wager, WagerStatus } from '../src/wager/wager.entity';

/**
 * A replicated repository double: `update` writes the primary, and reads go to
 * a replica that never catches up unless they run on a 'master' query runner.
 */
function replicatedWagers(initial: Partial<Wager>) {
  const primary = new Map<string, Partial<Wager>>([[initial.id as string, { ...initial }]]);
  const replica = new Map(primary); // a snapshot that never sees later writes
  const reads = { primary: 0, replica: 0 };

  const matches = (row: Partial<Wager>, where: Record<string, unknown>) =>
    Object.entries(where).every(
      ([key, value]) =>
        typeof value === 'object' && value !== null // IsNull()
          ? row[key as keyof Wager] == null
          : row[key as keyof Wager] === value,
    );
  const reader = (store: Map<string, Partial<Wager>>, counter: 'primary' | 'replica') => ({
    findOne: async ({ where }: { where: Record<string, unknown> }) => {
      reads[counter]++;
      const row = [...store.values()].find((r) => matches(r, where));
      return row ? ({ ...row } as Wager) : null;
    },
  });

  const repo = {
    target: Wager,
    ...reader(replica, 'replica'),
    update: async (where: Record<string, unknown>, set: Partial<Wager>) => {
      const row = [...primary.values()].find((r) => matches(r, where));
      if (row) Object.assign(row, set);
      return { affected: row ? 1 : 0 };
    },
    manager: {
      connection: {
        driver: { isReplicated: true },
        createQueryRunner: (mode: 'master' | 'slave') => ({
          isReleased: false,
          release: async () => undefined,
          manager: {
            getRepository: () =>
              mode === 'master' ? reader(primary, 'primary') : reader(replica, 'replica'),
          },
        }),
      },
    },
  };
  return { repo, primary, reads };
}

describe('WagerService with a lagging read replica (issue #35)', () => {
  it('reads its own writes from the primary, so transitions use fresh state', async () => {
    const { repo, primary, reads } = replicatedWagers({
      id: 'w1',
      playerAId: 'a',
      playerBId: 'b',
      status: WagerStatus.PENDING,
      acceptedAt: null as never,
    });
    const events: string[] = [];
    const insert = jest.fn().mockResolvedValue({});
    const service = new WagerService(
      repo as never,
      repo as never,
      { ...repo, insert } as never,
      {} as never,
      {} as never,
      { onEvent: (e: { type: string }) => void events.push(e.type) } as never,
    );

    const cancelled = await service.cancel('w1', 'a');
    expect(cancelled.status).toBe(WagerStatus.CANCELLED);
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({ wagerId: 'w1', type: 'wager.cancelled' }));
    expect(primary.get('w1')?.status).toBe(WagerStatus.CANCELLED);

    // The replica still says pending; a second cancel must see the real state.
    const again = await service.cancel('w1', 'b');
    expect(again.status).toBe(WagerStatus.CANCELLED);
    expect(events).toEqual(['wager.cancelled']);
    expect(reads.replica).toBe(0);
  });
});
