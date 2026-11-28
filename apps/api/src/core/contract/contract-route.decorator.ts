import {
  applyDecorators,
  HttpCode,
  RequestMapping,
  RequestMethod,
  SetMetadata,
} from '@nestjs/common';
import { operationMap, type OperationId } from '@erp/contracts/operation-map';

export const OPERATION_ID_METADATA = 'erp:contract:operationId';
export const INFRASTRUCTURE_ROUTE_METADATA = 'erp:contract:infrastructure';

/** Converts an OpenAPI path (`/a/{id}`) into a Nest route path (`a/:id`). */
export function toNestPath(openApiPath: string): string {
  return openApiPath.replace(/^\//, '').replace(/\{([^}]+)\}/g, ':$1');
}

/**
 * Binds a handler to a canonical contract operation: method, path and documented success status
 * all come from the generated operation map, so a handler cannot drift from the contract.
 * Validation is applied by ContractValidationInterceptor; authorization stays in guards.
 */
export function ContractRoute(operationId: OperationId): MethodDecorator {
  const op = operationMap[operationId];
  if (!op) throw new Error(`Unknown contract operation "${String(operationId)}"`);
  const method = RequestMethod[op.method as keyof typeof RequestMethod];
  return applyDecorators(
    SetMetadata(OPERATION_ID_METADATA, operationId),
    RequestMapping({ path: toNestPath(op.path), method }),
    HttpCode(op.successStatus),
  );
}

/**
 * Explicitly registered infrastructure route outside the public contract (health probes).
 * Every such route must be listed in INFRASTRUCTURE_ROUTES and is checked by conformance tests.
 */
export function InfrastructureRoute(reason: string): ClassDecorator & MethodDecorator {
  return SetMetadata(INFRASTRUCTURE_ROUTE_METADATA, reason);
}
