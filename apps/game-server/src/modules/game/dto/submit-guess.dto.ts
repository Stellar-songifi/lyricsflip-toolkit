import { IsInt, IsOptional, IsString, IsUUID, MaxLength, Min } from 'class-validator';

export class SubmitGuessDto {
  @IsUUID()
  sessionId: string;

  @IsString()
  @MaxLength(200)
  guess: string;

  /** The round the client was showing when it submitted (issue #294). */
  @IsOptional()
  @IsInt()
  @Min(1)
  round?: number;
}

export class SessionPayloadDto {
  @IsUUID()
  sessionId: string;
}

export class SubmitGuessPayloadDto {
  @IsUUID()
  sessionId: string;

  @IsString()
  @MaxLength(200)
  guess: string;

  /** The round the client was showing when it submitted (issue #294). */
  @IsOptional()
  @IsInt()
  @Min(1)
  round?: number;
}
