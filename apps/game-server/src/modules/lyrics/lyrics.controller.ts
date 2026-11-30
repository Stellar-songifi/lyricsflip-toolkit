import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { Roles, RolesGuard } from '../auth/guards/roles.guard';
import { LyricsService } from './lyrics.service';
import { CreateLyricDto } from './dto/create-lyric.dto';
import { UpdateLyricDto } from './dto/update-lyric.dto';
import { ListLyricsQueryDto } from './dto/list-lyrics-query.dto';

/**
 * Catalog administration. Admin only, reads included: the listing contains
 * every title and artist, which are the answers to the game.
 */
@ApiTags('lyrics')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('admin')
@Controller('lyrics')
export class LyricsController {
  constructor(private readonly lyricsService: LyricsService) {}

  @Get()
  list(@Query() query: ListLyricsQueryDto) {
    return this.lyricsService.list(query);
  }

  @Post()
  create(@Body() dto: CreateLyricDto) {
    return this.lyricsService.create(dto);
  }

  @Patch(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateLyricDto) {
    return this.lyricsService.update(id, dto);
  }

  /** Retires the lyric (a soft delete): it is no longer served. */
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  retire(@Param('id', ParseUUIDPipe) id: string) {
    return this.lyricsService.retire(id);
  }
}
