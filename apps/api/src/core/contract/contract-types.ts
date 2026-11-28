import type { OperationId, operationMap } from '@erp/contracts/operation-map';
import type { z } from 'zod';

type Schemas<Id extends OperationId> = (typeof operationMap)[Id]['schemas'];
type Output<S> = S extends z.ZodType ? z.output<S> : undefined;

/** Validated (coerced, defaulted) inputs of an operation, derived from the generated Zod schemas. */
export interface OperationInput<Id extends OperationId> {
  operationId: Id;
  params: Output<Schemas<Id>['params']>;
  query: Output<Schemas<Id>['query']>;
  headers: Output<Schemas<Id>['header']>;
  body: Output<Schemas<Id>['body']>;
}

/** What a handler must return for an operation's documented success response. */
export type OperationResult<Id extends OperationId> = Schemas<Id>['response'] extends z.ZodType
  ? z.input<Schemas<Id>['response']>
  : void;
