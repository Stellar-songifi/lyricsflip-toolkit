import { IsEnum, IsInt, IsOptional, Max, Min } from 'class-validator';
import { GameMode, MAX_ROOM_MAX_PLAYERS, MIN_ROOM_MAX_PLAYERS } from '../entities/game-session.entity';

export class CreateSessionDto {
  @IsEnum(GameMode)
  mode: GameMode;

  /** Seats in a room, host included. Rooms only. */
  @IsOptional()
  @IsInt()
  @Min(MIN_ROOM_MAX_PLAYERS)
  @Max(MAX_ROOM_MAX_PLAYERS)
  maxPlayers?: number;
}
