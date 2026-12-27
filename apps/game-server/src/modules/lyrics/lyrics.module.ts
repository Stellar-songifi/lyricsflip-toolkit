import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Lyric } from './entities/lyric.entity';
import { LyricsService } from './lyrics.service';
import { LyricsController } from './lyrics.controller';

@Module({
  imports: [TypeOrmModule.forFeature([Lyric])],
  controllers: [LyricsController],
  providers: [LyricsService],
  exports: [LyricsService],
})
export class LyricsModule {}
