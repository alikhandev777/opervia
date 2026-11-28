import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { AppError } from '../errors/app-error.ts';

declare module 'fastify' {
  interface FastifyRequest {
    /** Contract-validated inputs; set by ContractValidationInterceptor. */
    contractInput?: unknown;
  }
}

/**
 * Injects the contract-validated inputs (`OperationInput<'opId'>`). Handlers use this instead of
 * raw `@Body()`/`@Query()` so they only ever see validated, coerced values.
 */
export const ContractInput = createParamDecorator((_data: unknown, ctx: ExecutionContext) => {
  const request = ctx.switchToHttp().getRequest<FastifyRequest>();
  if (request.contractInput === undefined) {
    // Fail closed: a handler must never run with unvalidated input.
    throw new AppError(500, 'CONTRACT_BINDING_MISSING', 'Internal server error');
  }
  return request.contractInput;
});
