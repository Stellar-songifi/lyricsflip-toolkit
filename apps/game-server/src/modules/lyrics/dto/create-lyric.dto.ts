import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsDivisibleBy,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { Difficulty } from '../entities/lyric.entity';

export class CreateLyricDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  snippet: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  artist: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title: string;

  @ApiProperty({ example: 'Pop' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  genre: string;

  @ApiProperty({ example: 2010 })
  @IsInt()
  @IsDivisibleBy(10)
  @Min(1900)
  @Max(2100)
  decade: number;

  @ApiPropertyOptional({ enum: Difficulty, default: Difficulty.MEDIUM })
  @ValidateIf((_, value) => value !== undefined)
  @IsEnum(Difficulty)
  difficulty?: Difficulty;

  @ApiPropertyOptional({
    type: [String],
    description: 'Alternate title or artist names that score as correct.',
    example: ['Tupac'],
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  @MaxLength(200, { each: true })
  aliases?: string[];
}
