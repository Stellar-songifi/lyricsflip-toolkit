import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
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

/** Trims surrounding whitespace, leaving internal spacing and non-Latin text intact. */
const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/**
 * Trims each alias and removes duplicates that differ only by case or
 * surrounding whitespace. Blank entries are kept so validation rejects them.
 */
const normalizeAliases = ({ value }: { value: unknown }) => {
  if (!Array.isArray(value)) return value;
  const seen = new Set<string>();
  const aliases: unknown[] = [];
  for (const alias of value) {
    const trimmed = typeof alias === 'string' ? alias.trim() : alias;
    if (typeof trimmed === 'string' && trimmed) {
      const key = trimmed.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
    }
    aliases.push(trimmed);
  }
  return aliases;
};

export class CreateLyricDto {
  @ApiProperty()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  snippet: string;

  @ApiProperty()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  artist: string;

  @ApiProperty()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title: string;

  @ApiProperty({ example: 'Pop' })
  @Transform(trim)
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
  @Transform(normalizeAliases)
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  @MaxLength(200, { each: true })
  aliases?: string[];
}
