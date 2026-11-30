import { PartialType } from '@nestjs/swagger';
import { CreateLyricDto } from './create-lyric.dto';

/** Any subset of the fields. An explicit `null` is rejected, not written. */
export class UpdateLyricDto extends PartialType(CreateLyricDto, { skipNullProperties: false }) {}
