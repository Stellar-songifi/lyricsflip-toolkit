import { CreatePvpTables1760000000000 } from './1760000000000-CreatePvpTables';
import { AddSep10Redeemed1760000000001 } from './1760000000001-AddSep10Redeemed';
import { AddWagerInvariantChecks1760000000002 } from './1760000000002-AddWagerInvariantChecks';
import { CreatePvpWagerEvents1760000000002 } from './1760000000002-CreatePvpWagerEvents';
import { AddWagerNextAttemptAt1760000000003 } from './1760000000003-AddWagerNextAttemptAt';
import { AddWagerListIndexes1760000000004 } from './1760000000004-AddWagerListIndexes';
import { CreatePvpWagerAudit1760000000005 } from './1760000000005-CreatePvpWagerAudit';
import { AddWagerFailureCategory1760000000006 } from './1760000000006-AddWagerFailureCategory';

/** Migrations to add to the host app's TypeORM `migrations`. */
export const PVP_MIGRATIONS = [
  CreatePvpTables1760000000000,
  AddSep10Redeemed1760000000001,
  AddWagerInvariantChecks1760000000002,
  CreatePvpWagerEvents1760000000002,
  AddWagerNextAttemptAt1760000000003,
  AddWagerListIndexes1760000000004,
  CreatePvpWagerAudit1760000000005,
  AddWagerFailureCategory1760000000006,
];