import { ApiProperty } from '@nestjs/swagger';
import { GameMode, GameSessionStatus } from '../entities/game-session.entity';

/**
 * A game session as the HTTP routes and the `/game` socket namespace return it.
 * Documented so `totalRounds` — the round the session finishes at — shows up in
 * Swagger; clients need it to render "round N of M".
 */
export class GameSessionResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ enum: GameMode, enumName: 'GameMode' })
  mode: GameMode;

  @ApiProperty({ enum: GameSessionStatus, enumName: 'GameSessionStatus' })
  status: GameSessionStatus;

  @ApiProperty({ type: [String], format: 'uuid' })
  playerIds: string[];

  @ApiProperty({ type: Number, nullable: true, description: 'Seats in a room; null otherwise.' })
  maxPlayers: number | null;

  @ApiProperty({ nullable: true, format: 'uuid' })
  currentLyricId: string | null;

  @ApiProperty({ description: 'The round being played.', example: 1 })
  currentRound: number;

  @ApiProperty({
    description: 'Rounds this session runs for; it finishes once `currentRound` reaches it.',
    example: 10,
  })
  totalRounds: number;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Genre filter this session plays with; null means any genre.',
    example: 'pop',
  })
  genre: string | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Decade filter this session plays with; null means any decade.',
    example: 2010,
  })
  decade: number | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  currentLyricShownAt: Date | null;

  @ApiProperty({
    description:
      'True when the requesting player has answered the current round and is waiting for others.',
    example: false,
  })
  answered?: boolean;

  @ApiProperty({
    type: Object,
    additionalProperties: { type: 'number' },
    description: 'Points per player id.',
    example: { '7f3c1b9e-0a5d-4a4e-9a2b-2c1f4f6d8e01': 120 },
  })
  scores: Record<string, number>;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt: Date;
}

/** A room in its lobby with a free seat, as `GET /game/rooms` lists it. */
export class OpenRoomResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ format: 'uuid' })
  hostUserId: string;

  @ApiProperty()
  hostUsername: string;

  @ApiProperty({ type: String, nullable: true })
  genre: string | null;

  @ApiProperty({ type: Number, nullable: true })
  decade: number | null;

  @ApiProperty({ example: 2 })
  playerCount: number;

  @ApiProperty({ example: 8 })
  maxPlayers: number;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt: Date;
}

/** A past session as `GET /game/history` returns it. */
export class MatchHistoryEntryDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ enum: GameMode, enumName: 'GameMode' })
  mode: GameMode;

  @ApiProperty({ enum: GameSessionStatus, enumName: 'GameSessionStatus' })
  status: GameSessionStatus;

  @ApiProperty({ type: [String], format: 'uuid' })
  playerIds: string[];

  @ApiProperty({ type: Number, nullable: true, description: 'Seats in a room; null otherwise.' })
  maxPlayers: number | null;

  @ApiProperty({ nullable: true, format: 'uuid' })
  currentLyricId: string | null;

  @ApiProperty({ description: 'The round being played.', example: 1 })
  currentRound: number;

  @ApiProperty({
    description: 'Rounds this session runs for; it finishes once `currentRound` reaches it.',
    example: 10,
  })
  totalRounds: number;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Genre filter this session plays with; null means any genre.',
    example: 'pop',
  })
  genre: string | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Decade filter this session plays with; null means any decade.',
    example: 2010,
  })
  decade: number | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  currentLyricShownAt: Date | null;

  @ApiProperty({
    type: Object,
    additionalProperties: { type: 'number' },
    description: 'Points per player id.',
    example: { '7f3c1b9e-0a5d-4a4e-9a2b-2c1f4f6d8e01': 120 },
  })
  scores: Record<string, number>;

  @ApiProperty({
    type: Object,
    additionalProperties: { type: 'number' },
    description: 'Consecutive-correct count per player id.',
    example: { '7f3c1b9e-0a5d-4a4e-9a2b-2c1f4f6d8e01': 2 },
  })
  currentStreak: Record<string, number>;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt: Date;

  @ApiProperty({
    enum: ['win', 'loss', 'draw', 'completed', 'cancelled'],
    description: "The caller's outcome. `completed` is a finished session with no opponent.",
  })
  result: string;

  @ApiProperty({ description: "The caller's points.", example: 120 })
  score: number;
}
/** One page of open rooms, as `GET /game/rooms` returns it. */
export class OpenRoomsPageResponseDto {
  @ApiProperty({ type: [OpenRoomResponseDto] })
  rooms: OpenRoomResponseDto[];

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Pass as `cursor` to fetch the next page; null on the last page.',
  })
  nextCursor: string | null;
}

export class MatchHistoryPageDto {
  @ApiProperty({ type: [MatchHistoryEntryDto] })
  items: MatchHistoryEntryDto[];

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Pass as `cursor` for the next page; `null` on the last page.',
  })
  nextCursor: string | null;
}
