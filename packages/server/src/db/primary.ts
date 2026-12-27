import { EntityManager, ObjectLiteral, QueryRunner, Repository, SelectQueryBuilder } from 'typeorm';

/** Repository methods that read; with replication on, TypeORM sends these to a replica. */
const READ_METHODS = new Set<string>([
  'find',
  'findBy',
  'findOne',
  'findOneBy',
  'findOneOrFail',
  'findOneByOrFail',
  'findAndCount',
  'findAndCountBy',
  'count',
  'countBy',
  'exist',
  'exists',
  'existsBy',
  'sum',
  'average',
  'minimum',
  'maximum',
]);

/** Query-builder methods that run the query. */
const EXECUTE_METHODS = new Set<string>([
  'getOne',
  'getOneOrFail',
  'getMany',
  'getCount',
  'getExists',
  'getManyAndCount',
  'getRawOne',
  'getRawMany',
  'getRawAndEntities',
  'execute',
]);

function isReplicated(repo: { manager: EntityManager }): boolean {
  return Boolean(
    (repo.manager?.connection?.driver as { isReplicated?: boolean } | undefined)?.isReplicated,
  );
}

function masterRunner(repo: { manager: EntityManager }): QueryRunner {
  return repo.manager.connection.createQueryRunner('master');
}

function bindBuilder<T extends ObjectLiteral>(
  builder: SelectQueryBuilder<T>,
  runner: QueryRunner,
): SelectQueryBuilder<T> {
  return new Proxy(builder, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof prop !== 'string' || typeof value !== 'function') return value;
      if (!EXECUTE_METHODS.has(prop)) return value;
      return async (...args: unknown[]) => {
        try {
          return await value.apply(receiver, args);
        } finally {
          if (!runner.isReleased) await runner.release();
        }
      };
    },
  });
}

/**
 * The same repository, but every read goes to the primary.
 *
 * With `replication` configured, TypeORM sends plain `find*`/`count` calls
 * made outside a transaction to a replica, which may lag. Code that reads its
 * own writes (the wager state machine, wallet links, settlement) must not see
 * a stale row, so it reads through this wrapper. Writes and transactions
 * already run on the primary and pass straight through.
 *
 * Without replication the repository is returned unchanged.
 */
export function primaryRepository<T extends ObjectLiteral>(repo: Repository<T>): Repository<T> {
  if (!isReplicated(repo)) return repo;

  return new Proxy(repo, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof prop !== 'string' || typeof value !== 'function') return value;

      if (READ_METHODS.has(prop)) {
        return async (...args: unknown[]) => {
          const runner = masterRunner(target);
          try {
            const bound = runner.manager.getRepository<T>(target.target) as unknown as Record<
              string,
              (...a: unknown[]) => unknown
            >;
            return await bound[prop](...args);
          } finally {
            await runner.release();
          }
        };
      }

      if (prop === 'createQueryBuilder') {
        return (alias?: string, queryRunner?: QueryRunner) => {
          if (queryRunner) return target.createQueryBuilder(alias, queryRunner);
          const runner = masterRunner(target);
          return bindBuilder(target.createQueryBuilder(alias, runner), runner);
        };
      }

      return value;
    },
  });
}
