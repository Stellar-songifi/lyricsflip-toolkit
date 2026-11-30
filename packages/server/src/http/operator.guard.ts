import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  createParamDecorator,
} from '@nestjs/common';
import { PVP_SETTLEMENT_OPTIONS, PvpSettlementOptions } from '../options';

const OPERATOR_ID = Symbol('pvpOperatorId');

/**
 * Lets a request through only when the host app's `authorizeOperator` option
 * names an operator. Being a signed-in player is never enough.
 */
@Injectable()
export class PvpOperatorGuard implements CanActivate {
  constructor(@Inject(PVP_SETTLEMENT_OPTIONS) private readonly options: PvpSettlementOptions) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const operatorId = await this.options.authorizeOperator?.(request);
    if (!operatorId) {
      throw new ForbiddenException('Operator access required');
    }
    request[OPERATOR_ID] = operatorId;
    return true;
  }
}

/** The operator's id, set by {@link PvpOperatorGuard}. */
export const OperatorId = createParamDecorator((_: unknown, context: ExecutionContext): string => {
  return context.switchToHttp().getRequest()[OPERATOR_ID];
});
