import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsDivisibleBy,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { GameMode } from '../entities/game-session.entity';
import { IsEnum, IsInt, IsOptional, Max, Min } from 'class-validator';
import { GameMode, MAX_ROOM_MAX_PLAYERS, MIN_ROOM_MAX_PLAYERS } from '../entities/game-session.entity';

export class CreateSessionDto {
  @IsEnum(GameMode)
  mode: GameMode;

  @ApiPropertyOptional({
    description: 'Only serve lyrics of this genre (case-insensitive).',
    example: 'pop',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  genre?: string;

  @ApiPropertyOptional({ description: 'Only serve lyrics from this decade.', example: 2010 })
  @IsOptional()
  @IsInt()
  @IsDivisibleBy(10)
  decade?: number;
  /** Seats in a room, host included. Rooms only. */
  @IsOptional()
  @IsInt()
  @Min(MIN_ROOM_MAX_PLAYERS)
  @Max(MAX_ROOM_MAX_PLAYERS)
  maxPlayers?: number;
}
