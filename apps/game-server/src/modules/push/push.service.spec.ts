import { PushService } from './push.service';
import { PushTransport } from './expo-push.client';

describe('PushService', () => {
  function setup(tickets: Array<{ token: string; ok: boolean; error?: string }>) {
    const repo = {
      find: jest.fn().mockResolvedValue([
        { token: 'ExponentPushToken[a]' },
        { token: 'ExponentPushToken[b]' },
      ]),
      delete: jest.fn(),
    };
    const transport: PushTransport = { getReceipts: jest.fn().mockResolvedValue([]), send: jest.fn().mockResolvedValue(tickets) };
    return { repo, transport, service: new PushService(repo as never, transport) };
  }

  it('forgets tokens Expo reports as unregistered', async () => {
    const { repo, service } = setup([
      { token: 'ExponentPushToken[a]', ok: true },
      { token: 'ExponentPushToken[b]', ok: false, error: 'DeviceNotRegistered' },
    ]);
    await service.sendToUser('u', 'LyricsFlip', 'hi');
    expect(repo.delete).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(repo.delete.mock.calls[0][0])).toContain('ExponentPushToken[b]');
  });

  it('never throws when delivery fails', async () => {
    const { transport, service } = setup([]);
    (transport.send as jest.Mock).mockRejectedValue(new Error('down'));
    await expect(service.sendToUser('u', 't', 'b')).resolves.toBeUndefined();
  });

  it('recognises Expo push tokens', () => {
    expect(PushService.isExpoToken('ExponentPushToken[xYz-_1]')).toBe(true);
    expect(PushService.isExpoToken('ExpoPushToken[abc]')).toBe(true);
    expect(PushService.isExpoToken('fcm:abc')).toBe(false);
  });
});

/**
 * `register` is one atomic upsert keyed on the unique token constraint, so the
 * fake repository below models the table itself: a Map keyed by token, with an
 * `INSERT ... ON CONFLICT DO UPDATE` that either commits or throws.
 */
describe('PushService.register (issue #325)', () => {
  type Row = { id: string; userId: string; token: string; platform: string };

  function setup(options: { failNextWrite?: boolean } = {}) {
    const table = new Map<string, Row>();
    let nextId = 0;
    let failNextWrite = options.failNextWrite ?? false;

    const repo = {
      create: jest.fn((input: Partial<Row>) => ({ ...input })),
      delete: jest.fn(async () => {
        throw new Error('register must not delete before saving');
      }),
      save: jest.fn(async () => {
        throw new Error('register must not use a read-then-save');
      }),
      createQueryBuilder: jest.fn(() => {
        let values: Partial<Row> = {};
        let conflictColumns: string[] = [];
        let updateColumns: string[] = [];
        const qb = {
          insert: () => qb,
          into: () => qb,
          values: (v: Partial<Row>) => {
            values = v;
            return qb;
          },
          orUpdate: (columns: string[], conflict: string[]) => {
            updateColumns = columns;
            conflictColumns = conflict;
            return qb;
          },
          returning: () => qb,
          execute: async () => {
            if (failNextWrite) {
              failNextWrite = false;
              throw new Error('connection lost mid-upsert');
            }
            const key = values.token as string;
            const existing = table.get(key);
            if (existing) {
              // ON CONFLICT ("token") DO UPDATE SET ...
              expect(conflictColumns).toEqual(['token']);
              for (const column of updateColumns) {
                (existing as Record<string, unknown>)[column] = (values as Record<string, unknown>)[column];
              }
              return { raw: [{ ...existing }] };
            }
            const row: Row = {
              id: `row-${++nextId}`,
              userId: values.userId as string,
              token: key,
              platform: values.platform as string,
            };
            table.set(key, row);
            return { raw: [{ ...row }] };
          },
        };
        return qb;
      }),
    };

    const transport: PushTransport = { getReceipts: jest.fn().mockResolvedValue([]), send: jest.fn().mockResolvedValue([]) };
    const service = new PushService(repo as never, transport);
    return {
      service,
      repo,
      table,
      failNextWrite: () => {
        failNextWrite = true;
      },
    };
  }

  it('registering the same device twice yields one row', async () => {
    const { service, table } = setup();
    const token = 'ExponentPushToken[twice]';

    await service.register('user-a', token, 'ios');
    await service.register('user-a', token, 'ios');

    expect(table.size).toBe(1);
    expect(table.get(token)).toMatchObject({ userId: 'user-a', token, platform: 'ios' });
  });

  it('moves a device to a new owner without ever deleting the row', async () => {
    const { service, repo, table } = setup();
    const token = 'ExponentPushToken[move]';

    await service.register('user-a', token, 'ios');
    const moved = await service.register('user-b', token, 'android');

    expect(repo.delete).not.toHaveBeenCalled();
    expect(table.size).toBe(1);
    expect(moved).toMatchObject({ userId: 'user-b', platform: 'android' });
    expect(table.get(token)).toMatchObject({ userId: 'user-b', platform: 'android' });
  });

  it('a failed reassignment leaves the last committed registration intact', async () => {
    const { service, table, failNextWrite } = setup();
    const token = 'ExponentPushToken[keep]';

    await service.register('user-a', token, 'ios');
    failNextWrite();

    await expect(service.register('user-b', token, 'android')).rejects.toThrow(/connection lost/);
    expect(table.size).toBe(1);
    expect(table.get(token)).toMatchObject({ userId: 'user-a', platform: 'ios' });
  });

  it('concurrent registration of one token collapses onto a single row', async () => {
    const { service, table } = setup();
    const token = 'ExponentPushToken[race]';

    const results = await Promise.all([
      service.register('user-a', token, 'ios'),
      service.register('user-b', token, 'android'),
      service.register('user-c', token, 'ios'),
    ]);

    expect(table.size).toBe(1);
    expect(results).toHaveLength(3);
    expect(table.get(token)?.userId).toBe('user-c');
  });

  it('a rolled-back upsert leaves no partial row behind', async () => {
    const { service, table, failNextWrite } = setup();
    const token = 'ExponentPushToken[rollback]';

    failNextWrite();
    await expect(service.register('user-a', token, 'ios')).rejects.toThrow(/connection lost/);
    expect(table.size).toBe(0);

    await service.register('user-a', token, 'ios');
    expect(table.size).toBe(1);
  });
});
