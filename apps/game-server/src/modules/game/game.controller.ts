import { BadRequestException, Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { GameService } from './game.service';
import { CreateSessionDto } from './dto/create-session.dto';
import { SubmitGuessDto } from './dto/submit-guess.dto';
import { GameSessionResponseDto, MatchHistoryPageDto, MatchHistoryEntryDto, OpenRoomsPageResponseDto } from './dto/game-session.dto';
import { HistoryQueryDto } from './dto/history-query.dto';
import { GameMode } from './entities/game-session.entity';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUserId } from '../auth/decorators/current-user.decorator';

@ApiTags('game')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('game')
export class GameController {
  constructor(private readonly gameService: GameService) {}

  /**
   * Solo and room sessions. Head-to-head matches start from a challenge. The
   * session's length is `ROUNDS_PER_SESSION` unless a game mode overrides it.
   */
  @Post('sessions')
  @ApiOkResponse({ type: GameSessionResponseDto })
  createSession(@CurrentUserId() userId: string, @Body() dto: CreateSessionDto) {
    if (dto.mode === GameMode.HEAD_TO_HEAD) {
      throw new BadRequestException('Start a head-to-head match with POST /challenges');
    }
    return this.gameService.createSession(userId, dto.mode, {
      genre: dto.genre,
      decade: dto.decade,
    });
    return this.gameService.createSession(userId, dto.mode, { maxPlayers: dto.maxPlayers });
  }

  @Post('sessions/:id/join')
  @ApiOkResponse({ type: GameSessionResponseDto })
  joinSession(@Param('id', ParseUUIDPipe) id: string, @CurrentUserId() userId: string) {
    return this.gameService.joinSession(id, userId);
  }

  /** Closes a room's lobby and starts play. Host only. */
  @Post('sessions/:id/start')
  @ApiOkResponse({ type: GameSessionResponseDto })
  startRoom(@Param('id', ParseUUIDPipe) id: string, @CurrentUserId() userId: string) {
    return this.gameService.startRoom(id, userId);
  }

  /** Active lyric counts by genre and decade for the session setup UI (issue #306). */
  @Get('lyrics/availability')
  lyricAvailability() {
    return this.gameService.lyricAvailability();
  }

  /** Rooms waiting in their lobby with a free seat, newest first. */
  @Get('rooms')
  @ApiOkResponse({ type: OpenRoomsPageResponseDto })
  listRooms(@Query('cursor') cursor?: string, @Query('limit') limit?: string) {
    const parsedLimit = limit === undefined ? undefined : Number(limit);
    if (parsedLimit !== undefined && (!Number.isInteger(parsedLimit) || parsedLimit < 1)) {
      throw new BadRequestException('limit must be a positive integer');
    }
    return this.gameService.listOpenRooms({ cursor, limit: parsedLimit });
  }

  /** Past matches for the signed-in player (issue #126). */
  /** The signed-in player's finished and cancelled sessions, newest first. */
  @Get('history')
  @ApiOkResponse({ type: [MatchHistoryEntryDto] })
  history(@CurrentUserId() userId: string, @Query() query: HistoryQueryDto) {
    return this.gameService.historyForUser(userId, query);
  }

  /**
   * Keyset-paged match history: `{ items, nextCursor }`. Stable while new
   * sessions finish, unlike the offset `page` on `GET /game/history`.
   */
  @Get('history/page')
  @ApiOkResponse({ type: MatchHistoryPageDto })
  historyPage(@CurrentUserId() userId: string, @Query() query: HistoryQueryDto) {
    return this.gameService.historyPageForUser(userId, query);
  }

  @Get('sessions/:id')
  @ApiOkResponse({ type: GameSessionResponseDto })
  async getSession(@Param('id', ParseUUIDPipe) id: string, @CurrentUserId() userId: string) {
    const session = await this.gameService.requireParticipant(id, userId);
    return {
      ...session,
      answered: this.gameService.hasAnsweredCurrentRound(session, userId),
    };
  }

  @Get('sessions/:id/lyric')
  async getCurrentLyric(@Param('id', ParseUUIDPipe) id: string, @CurrentUserId() userId: string) {
    await this.gameService.requireParticipant(id, userId);
    return this.gameService.getCurrentLyric(id);
  }

  @Post('guess')
  submitGuess(@CurrentUserId() userId: string, @Body() dto: SubmitGuessDto) {
    return this.gameService.submitGuess(dto.sessionId, userId, dto.guess, dto.round);
  }
}
