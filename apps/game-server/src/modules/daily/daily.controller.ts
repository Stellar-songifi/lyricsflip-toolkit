import { Body, Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUserId } from '../auth/decorators/current-user.decorator';
import {
  DAILY_LEADERBOARD_DEFAULT_LIMIT,
  DAILY_LEADERBOARD_MAX_LIMIT,
  DailyService,
} from './daily.service';

class DailyGuessDto {
  @IsUUID()
  lyricId: string;

  @IsString()
  @MaxLength(200)
  guess: string;

  /** The UTC day the client was showing; a mismatch means the day rolled over. */
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date: string;
}

/**
 * `limit` is optional; anything that is not an integer in [1, 100] is rejected
 * with a 400 by the global ValidationPipe. Omitted means the default (20).
 */
class DailyLeaderboardQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(DAILY_LEADERBOARD_MAX_LIMIT)
  limit?: number = DAILY_LEADERBOARD_DEFAULT_LIMIT;
}

@ApiTags('daily')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('daily')
export class DailyController {
  constructor(private readonly daily: DailyService) {}

  @Get()
  today(@CurrentUserId() userId: string) {
    return this.daily.view(userId);
  }

  @Post('guess')
  guess(@CurrentUserId() userId: string, @Body() dto: DailyGuessDto) {
    return this.daily.guess(userId, dto.lyricId, dto.guess, dto.date);
  }

  @Get('leaderboard')
  leaderboard(@Query() query: DailyLeaderboardQueryDto) {
    return this.daily.leaderboard(undefined, query.limit);
  }
}
