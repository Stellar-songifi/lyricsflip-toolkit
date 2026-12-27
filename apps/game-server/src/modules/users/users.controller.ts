import {
  Body,
  ClassSerializerInterceptor,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Query,
  SerializeOptions,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Matches, Max, Min } from 'class-validator';
import { UsersService } from './users.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUserId } from '../auth/decorators/current-user.decorator';
import { LEVEL_THRESHOLDS } from './entities/user.entity';
import { PublicUserDto } from './dto/public-user.dto';

class UpdateMeDto {
  @IsString()
  @Matches(/^[a-z0-9_]{3,20}$/, { message: 'username must be 3-20 lowercase letters, digits or _' })
  username: string;
}

class LeaderboardQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;
}

@ApiTags('users')
@Controller('users')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get('leaderboard')
  @ApiOkResponse({ type: [PublicUserDto] })
  @UseInterceptors(ClassSerializerInterceptor)
  @SerializeOptions({ type: PublicUserDto })
  getLeaderboard(@Query() query: LeaderboardQueryDto) {
    return this.usersService.getLeaderboard(query.limit);
  }

  /**
   * The signed-in player's own placement, for showing a separate row when they
   * fall outside the visible top list. Ties share a rank (see
   * `UsersService.getPersonalRank`).
   */
  @Get('leaderboard/me')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  async myLeaderboardRank(@CurrentUserId() userId: string) {
    const { rank, user } = await this.usersService.getPersonalRank(userId);
    return {
      rank,
      id: user.id,
      username: user.username,
      level: user.level,
      xp: user.xp,
      correctGuesses: user.correctGuesses,
      gamesPlayed: user.gamesPlayed,
    };
  }

  /** The signed-in player, with the XP needed for their next level. */
  @Get('me')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  async me(@CurrentUserId() userId: string) {
    const user = await this.usersService.findById(userId);
    const next = LEVEL_THRESHOLDS.find((t) => t.minXp > user.xp) ?? null;
    return { ...user, nextLevel: next ? { level: next.level, minXp: next.minXp } : null };
  }

  @Patch('me')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  updateMe(@CurrentUserId() userId: string, @Body() dto: UpdateMeDto) {
    return this.usersService.rename(userId, dto.username);
  }

  @Get(':id')
  @ApiOkResponse({ type: PublicUserDto })
  @UseInterceptors(ClassSerializerInterceptor)
  @SerializeOptions({ type: PublicUserDto })
  getById(@Param('id', ParseUUIDPipe) id: string) {
    return this.usersService.findById(id);
  }
}
