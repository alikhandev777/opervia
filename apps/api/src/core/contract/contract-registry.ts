import { Inject, Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { PATH_METADATA } from '@nestjs/common/constants.js';
import { DiscoveryService, MetadataScanner, Reflector } from '@nestjs/core';
import { operationIds, operationMap, type OperationId } from '@erp/contracts/operation-map';
import { APP_CONFIG, type AppConfig } from '../config/app-config.ts';
import {
  INFRASTRUCTURE_ROUTE_METADATA,
  OPERATION_ID_METADATA,
} from './contract-route.decorator.ts';

export interface BoundHandler {
  controller: string;
  handler: string;
  operationId: OperationId | null;
  infrastructure: string | null;
}

/** Operations that must be served in this configuration. */
export function expectedOperations(config: Pick<AppConfig, 'contractProbeEnabled'>): OperationId[] {
  return operationIds.filter((id) => {
    const availability: string = operationMap[id].availability;
    return (
      availability === 'all' || (availability === 'non-production' && config.contractProbeEnabled)
    );
  });
}

/**
 * Verifies at startup that every expected contract operation is bound to exactly one handler and
 * that no handler is unbound. A violation aborts application bootstrap (fail closed).
 */
@Injectable()
export class ContractRegistry implements OnApplicationBootstrap {
  private handlers: BoundHandler[] = [];

  constructor(
    private readonly discovery: DiscoveryService,
    private readonly scanner: MetadataScanner,
    private readonly reflector: Reflector,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onApplicationBootstrap(): void {
    this.handlers = this.scan();
    const problems: string[] = [];
    const counts = new Map<OperationId, number>();
    for (const h of this.handlers) {
      if (h.operationId) counts.set(h.operationId, (counts.get(h.operationId) ?? 0) + 1);
      else if (!h.infrastructure)
        problems.push(`${h.controller}.${h.handler} has no @ContractRoute or @InfrastructureRoute`);
    }
    const expected = new Set(expectedOperations(this.config));
    for (const id of expected) {
      const n = counts.get(id) ?? 0;
      if (n !== 1) problems.push(`operation ${id} must be bound exactly once (found ${n})`);
    }
    for (const id of counts.keys()) {
      if (!expected.has(id))
        problems.push(`operation ${id} is bound but not available in this configuration`);
    }
    if (problems.length) {
      throw new Error(`Contract binding check failed:\n  - ${problems.join('\n  - ')}`);
    }
  }

  boundHandlers(): readonly BoundHandler[] {
    return this.handlers;
  }

  private scan(): BoundHandler[] {
    const result: BoundHandler[] = [];
    for (const wrapper of this.discovery.getControllers()) {
      const instance = wrapper.instance as Record<string, unknown> | undefined;
      if (!instance || !wrapper.metatype) continue;
      const prototype = Object.getPrototypeOf(instance) as object;
      for (const name of this.scanner.getAllMethodNames(prototype)) {
        const handler = (prototype as Record<string, unknown>)[name];
        if (typeof handler !== 'function') continue;
        if (Reflect.getMetadata(PATH_METADATA, handler) === undefined) continue;
        result.push({
          controller: wrapper.name,
          handler: name,
          operationId:
            this.reflector.get<OperationId | undefined>(OPERATION_ID_METADATA, handler) ?? null,
          infrastructure:
            this.reflector.getAllAndOverride<string | undefined>(INFRASTRUCTURE_ROUTE_METADATA, [
              handler,
              wrapper.metatype,
            ]) ?? null,
        });
      }
    }
    return result;
  }
}
