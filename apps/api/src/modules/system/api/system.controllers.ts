import { Controller, Header } from '@nestjs/common';
import type { ContractProbeResult, SystemStatus } from '@erp/contracts';
import { ContractInput } from '../../../core/contract/contract-input.decorator.ts';
import { ContractRoute } from '../../../core/contract/contract-route.decorator.ts';
import type { OperationInput } from '../../../core/contract/contract-types.ts';
import { ContractProbeService } from '../application/contract-probe.service.ts';
import { SystemStatusService } from '../application/system-status.service.ts';

@Controller()
export class SystemStatusController {
  constructor(private readonly status: SystemStatusService) {}

  @ContractRoute('getSystemStatus')
  @Header('cache-control', 'no-store')
  getSystemStatus(): Promise<SystemStatus> {
    return this.status.getStatus();
  }
}

/** Registered only when CONTRACT_PROBE_ENABLED=true (never in production). */
@Controller()
export class ContractProbeController {
  constructor(private readonly probe: ContractProbeService) {}

  @ContractRoute('submitContractProbe')
  submitContractProbe(
    @ContractInput() input: OperationInput<'submitContractProbe'>,
  ): ContractProbeResult {
    return this.probe.evaluate(input);
  }
}
