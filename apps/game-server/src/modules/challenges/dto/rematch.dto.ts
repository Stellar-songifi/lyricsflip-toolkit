import { IsUUID } from 'class-validator';

export class RematchDto {
  /** The finished head-to-head session to play again. */
  @IsUUID()
  sessionId: string;
}
