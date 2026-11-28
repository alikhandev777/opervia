import {
  type CallHandler,
  type ExecutionContext,
  Inject,
  Injectable,
  Logger,
  type NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { operationMap, type OperationId } from '@erp/contracts/operation-map';
import type { FastifyRequest } from 'fastify';
import { map, type Observable } from 'rxjs';
import { APP_CONFIG, type AppConfig } from '../config/app-config.ts';
import { AppError } from '../errors/app-error.ts';
import {
  INFRASTRUCTURE_ROUTE_METADATA,
  OPERATION_ID_METADATA,
} from './contract-route.decorator.ts';
import { issuesToFieldErrors, validateRequest } from './request-validation.ts';

/**
 * Global, operation-aware validation (spec §3.1.4):
 *  - fails closed for any handler that is neither contract-bound nor registered infrastructure;
 *  - validates path, query, header and body inputs with the generated Zod schemas;
 *  - validates success responses (strict in development/test, log-only by default in production).
 */
@Injectable()
export class ContractValidationInterceptor implements NestInterceptor {
  private readonly logger = new Logger('ContractValidation');

  constructor(
    private readonly reflector: Reflector,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const targets = [context.getHandler(), context.getClass()];
    const operationId = this.reflector.get<OperationId | undefined>(
      OPERATION_ID_METADATA,
      context.getHandler(),
    );
    if (!operationId) {
      if (
        this.reflector.getAllAndOverride<string | undefined>(INFRASTRUCTURE_ROUTE_METADATA, targets)
      ) {
        return next.handle();
      }
      throw new AppError(500, 'CONTRACT_BINDING_MISSING', 'Internal server error');
    }
    const op = operationMap[operationId];
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    request.contractInput = validateRequest(op, request);

    const responseSchema = op.schemas.response;
    if (!responseSchema || this.config.responseValidation === 'off') return next.handle();
    return next.handle().pipe(
      map((data: unknown) => {
        const result = responseSchema.safeParse(data);
        if (result.success) return data;
        const violations = issuesToFieldErrors('body', result.error.issues);
        this.logger.error(
          { operationId, requestId: request.id, violations },
          'Response violates API contract',
        );
        if (this.config.responseValidation === 'strict') {
          throw new AppError(500, 'RESPONSE_CONTRACT_VIOLATION', 'Internal server error');
        }
        return data;
      }),
    );
  }
}
