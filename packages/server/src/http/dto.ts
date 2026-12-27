import {
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import { WagerStatus } from '../wager/wager.entity';
import { ApiProperty, ApiPropertyOptional } from './swagger';

export class SubmitStakeDto {
  /** The signed stake envelope; omit in mock or custodial mode. */
  @ApiPropertyOptional({ description: 'Signed stake envelope XDR (base64). Omit in mock or custodial mode.', maxLength: 20_000 })
  @IsOptional()
  @IsString()
  @MaxLength(20_000)
  signedTransactionXdr?: string;
}

export class SubmitStakeAuthDto {
  @ApiProperty({
    description: "The player's signed `SorobanAuthorizationEntry` for `stake(potId, player)` (base64 XDR).",
    maxLength: 20_000,
  })
  @IsString()
  @MaxLength(20_000)
  signedAuthEntryXdr: string;
}

export class WalletChallengeDto {
  @ApiProperty({ description: 'The Stellar account (G...) to link.', maxLength: 64 })
  @IsString()
  @MaxLength(64)
  address: string;
}

export class WalletVerifyDto {
  /** A classic account (G...) or a contract account (C...). */
  @ApiProperty({ description: 'The Stellar account (G...) being linked.', maxLength: 64 })
  @IsString()
  @MaxLength(64)
  address: string;

  /** Classic accounts: the signed SEP-10 challenge transaction. */
  @IsOptional()
  @IsString()
  @MaxLength(20_000)
  signedTransactionXdr?: string;

  /** Contract accounts: the signed SEP-45 `authorization_entries` (#61). */
  @IsOptional()
  @ApiProperty({ description: 'The challenge transaction, signed by the account (base64 XDR).', maxLength: 20_000 })
  @IsString()
  @MaxLength(20_000)
  authorizationEntries?: string;
}

/** Query of `GET /wagers`. */
export class ListWagersDto {
  @ApiPropertyOptional({
    enum: WagerStatus,
    isArray: true,
    description: 'Only these statuses. Repeat the parameter for several.',
  })
  @IsOptional()
  @IsEnum(WagerStatus, { each: true })
  status?: WagerStatus | WagerStatus[];

  @ApiPropertyOptional({ description: 'Only the wager for this match.', maxLength: 128 })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  matchId?: string;

  @ApiPropertyOptional({ type: Number, minimum: 1, maximum: 100, default: 50 })
  @IsOptional()
  @Matches(/^([1-9][0-9]?|100)$/, { message: 'limit must be a whole number from 1 to 100' })
  limit?: string;

  @ApiPropertyOptional({ description: '`nextCursor` from the previous page.', maxLength: 200 })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  cursor?: string;
}

/** Query of `GET /ops/wagers/:id/audit`. */
export class ListAuditDto {
  @ApiPropertyOptional({ type: Number, minimum: 1, maximum: 100, default: 50 })
  @IsOptional()
  @Matches(/^([1-9][0-9]?|100)$/, { message: 'limit must be a whole number from 1 to 100' })
  limit?: string;

  @ApiPropertyOptional({ description: '`nextCursor` from the previous page.', maxLength: 200 })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  cursor?: string;
}

export class SubmitClaimRefundDto {
  /** The signed `claim_refund` envelope; omit in mock mode. */
  @ApiPropertyOptional({ description: 'Signed claim_refund envelope XDR (base64). Omit in mock mode.', maxLength: 20_000 })
  @IsOptional()
  @IsString()
  @MaxLength(20_000)
  signedTransactionXdr?: string;
}

export class OperatorActionDto {
  @ApiProperty({ description: 'Why the action is being taken; kept in the audit trail.', maxLength: 1_000 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(1_000)
  reason: string;
}

export class MarkResolvedDto extends OperatorActionDto {
  @ApiProperty({ description: 'Hash of the transaction that settled the pot.', maxLength: 128 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  txHash: string;
}
