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
}
