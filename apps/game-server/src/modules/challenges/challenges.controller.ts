import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { ChallengesService } from './challenges.service';
import { CreateChallengeDto } from './dto/create-challenge.dto';
import { RematchDto } from './dto/rematch.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUserId } from '../auth/decorators/current-user.decorator';

@ApiTags('challenges')
@ApiBearerAuth()
@UseGuards(ThrottlerGuard, JwtAuthGuard)
@Controller('challenges')
export class ChallengesController {
  constructor(private readonly challengesService: ChallengesService) {}

  @Post()
  create(@CurrentUserId() userId: string, @Body() dto: CreateChallengeDto) {
    return this.challengesService.create(userId, dto.stakeAmount, dto.opponentUsername);
  }

  /** A new challenge to the opponent of a finished match, at the same stake. */
  @Post('rematch')
  rematch(@CurrentUserId() userId: string, @Body() dto: RematchDto) {
    return this.challengesService.rematch(dto.sessionId, userId);
  }

  /** The host's live outgoing invitations, for resuming or cancelling them. */
  @Get()
  listOutgoing(@CurrentUserId() userId: string) {
    return this.challengesService.listOutgoing(userId);
  }

  @Get(':code')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  getByCode(@Param('code') code: string) {
    return this.challengesService.getByCode(code);
  }

  @Post(':code/accept')
  accept(@Param('code') code: string, @CurrentUserId() userId: string) {
    return this.challengesService.accept(code, userId);
  }

  @Post(':code/cancel')
  cancel(@Param('code') code: string, @CurrentUserId() userId: string) {
    return this.challengesService.cancel(code, userId);
  }
}
