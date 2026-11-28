import { type DynamicModule, Module } from '@nestjs/common';
import { ContractProbeController, SystemStatusController } from './api/system.controllers.ts';
import { ContractProbeService } from './application/contract-probe.service.ts';
import { SystemStatusService } from './application/system-status.service.ts';
import { SystemStatusRepository } from './infrastructure/system-status.repository.ts';

/** `system` feature: registered infrastructure status + contract diagnostics (docs/DECISIONS.md). */
@Module({})
export class SystemModule {
  static register(options: { contractProbeEnabled: boolean }): DynamicModule {
    return {
      module: SystemModule,
      controllers: [
        SystemStatusController,
        ...(options.contractProbeEnabled ? [ContractProbeController] : []),
      ],
      providers: [
        SystemStatusRepository,
        SystemStatusService,
        ...(options.contractProbeEnabled ? [ContractProbeService] : []),
      ],
    };
  }
}
