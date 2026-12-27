import { CreatePvpTables1760000000000 } from './1760000000000-CreatePvpTables';
import { AddSep10Redeemed1760000000001 } from './1760000000001-AddSep10Redeemed';
import { AddWagerInvariantChecks1760000000002 } from './1760000000002-AddWagerInvariantChecks';
import { CreatePvpWagerEvents1760000000002 } from './1760000000002-CreatePvpWagerEvents';
import { AddWagerNextAttemptAt1760000000003 } from './1760000000003-AddWagerNextAttemptAt';
import { AddWagerListIndexes1760000000004 } from './1760000000004-AddWagerListIndexes';
import { CreatePvpWagerAudit1760000000005 } from './1760000000005-CreatePvpWagerAudit';
import { AddWagerFailureCategory1760000000006 } from './1760000000006-AddWagerFailureCategory';
import { AddWagerAuditCursorIndex1760000000007 } from './1760000000007-AddWagerAuditCursorIndex';

/** Migrations to add to the host app's TypeORM `migrations`.
 *
 * Timestamp convention: every future migration MUST use a distinct
 * timestamp greater than all existing ones (next: 1760000000008, then
 * increment by one per migration) and be appended in timestamp order.
 * `AddWagerInvariantChecks1760000000002` and
 * `CreatePvpWagerEvents1760000000002` historically share 1760000000002;
 * hosts may have either applied first, so that pair must never be
 * renamed or re-timestamped. Upgrade fixtures covering each partial
 * history live in `test/migrations-upgrade.spec.ts` (issue #361).
 */
export const PVP_MIGRATIONS = [
  CreatePvpTables1760000000000,
  AddSep10Redeemed1760000000001,
  AddWagerInvariantChecks1760000000002,
  CreatePvpWagerEvents1760000000002,
  AddWagerNextAttemptAt1760000000003,
  AddWagerListIndexes1760000000004,
  CreatePvpWagerAudit1760000000005,
  AddWagerFailureCategory1760000000006,
  AddWagerAuditCursorIndex1760000000007,
];