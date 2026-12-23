import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';
import { WagerService } from '../wager/wager.service';
import { ListAuditDto, MarkResolvedDto, OperatorActionDto } from './dto';
import { OperatorId, PvpOperatorGuard } from './operator.guard';
import { FailedWagerDto, WagerAuditPageDto, WagerDto } from './response.dto';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiExtraModels,
  ApiQuery,
  ApiParam,
  ApiTags,
} from './swagger';

/** Validates whatever global pipes the host app has, or hasn't, set up. */
const validated = new ValidationPipe({ whitelist: true });

/**
 * Operator tooling for `failed` wagers (#57). Every action checks the on-chain
 * pot first and writes a `pvp_wager_audit` row, whether it is applied or
 * refused.
 */
@ApiTags('operator')
@ApiBearerAuth()
@Controller('ops/wagers')
@UseGuards(PvpOperatorGuard)
export class OpsController {
  constructor(private readonly wagers: WagerService) {}

  @ApiOperation({ summary: 'Failed wagers, with their failure reason and pot state' })
  @ApiExtraModels(FailedWagerDto)
  @ApiQuery({ name: 'limit', required: false, type: Number, minimum: 1, maximum: 100 })
  @ApiQuery({ name: 'cursor', required: false, type: String })
  @ApiBadRequestResponse({ description: 'Invalid limit or cursor.' })
  @ApiOkResponse({
    description: 'An array without query parameters, or a page when limit or cursor is supplied.',
    schema: {
      oneOf: [
        { type: 'array', items: { $ref: '#/components/schemas/FailedWagerDto' } },
        {
          type: 'object',
          required: ['items', 'nextCursor'],
          properties: {
            items: { type: 'array', items: { $ref: '#/components/schemas/FailedWagerDto' } },
            nextCursor: { type: 'string', nullable: true },
          },
        },
      ],
    },
  })
  @Get('failed')
  listFailed(@Query('limit') limit?: string, @Query('cursor') cursor?: string) {
    if (limit !== undefined || cursor !== undefined) {
      return this.wagers.listFailedPage({
        limit: limit === undefined ? undefined : Number(limit),
        cursor,
      });
    }
    return this.wagers.listFailed();
  }

  @ApiOperation({
    summary: 'The operator actions taken on a wager, oldest first, ordered by (createdAt, id)',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: WagerAuditPageDto })
  @ApiBadRequestResponse({ description: 'Invalid limit or cursor.' })
  @Get(':id/audit')
  audit(
    @Param('id', ParseUUIDPipe) id: string,
    @Query(new ValidationPipe({ whitelist: true })) query: ListAuditDto,
  ) {
    return this.wagers.auditTrail(id, {
      limit: query.limit === undefined ? undefined : Number(query.limit),
      cursor: query.cursor,
    });
  }

  @ApiOperation({ summary: 'Retry the recorded settlement of a failed wager' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: WagerDto })
  @ApiNotFoundResponse()
  @ApiBadRequestResponse()
  @ApiConflictResponse({ description: 'The pot disagrees with the action.' })
  @Post(':id/retry-settlement')
  @HttpCode(200)
  retry(
    @Param('id', ParseUUIDPipe) id: string,
    @OperatorId() operatorId: string,
    @Body(validated) dto: OperatorActionDto,
  ) {
    return this.wagers.retrySettlement(id, operatorId, dto.reason);
  }

  @ApiOperation({ summary: "Refund a failed wager's stakes" })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: WagerDto })
  @ApiNotFoundResponse()
  @ApiBadRequestResponse()
  @ApiConflictResponse({ description: 'The pot disagrees with the action.' })
  @Post(':id/force-refund')
  @HttpCode(200)
  forceRefund(
    @Param('id', ParseUUIDPipe) id: string,
    @OperatorId() operatorId: string,
    @Body(validated) dto: OperatorActionDto,
  ) {
    return this.wagers.forceRefund(id, dto.reason, operatorId);
  }

  @ApiOperation({ summary: 'Close a failed wager whose pot was settled by hand' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: WagerDto })
  @ApiNotFoundResponse()
  @ApiBadRequestResponse()
  @ApiConflictResponse({ description: 'The pot disagrees with the action.' })
  @Post(':id/mark-resolved')
  @HttpCode(200)
  markResolved(
    @Param('id', ParseUUIDPipe) id: string,
    @OperatorId() operatorId: string,
    @Body(validated) dto: MarkResolvedDto,
  ) {
    return this.wagers.markResolvedManually(id, dto.txHash, dto.reason, operatorId);
  }
}
