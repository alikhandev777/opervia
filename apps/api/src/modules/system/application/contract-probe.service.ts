import { Injectable } from '@nestjs/common';
import type { ContractProbeResult } from '@erp/contracts';
import { multiplyAndQuantize } from '@erp/domain';
import type { OperationInput } from '../../../core/contract/contract-types.ts';

/** Stateless diagnostic: exact decimal `amount × quantity`; persists nothing. */
@Injectable()
export class ContractProbeService {
  evaluate(input: OperationInput<'submitContractProbe'>): ContractProbeResult {
    const { body, query, headers, params } = input;
    const rounding = headers['X-Probe-Rounding'];
    return {
      probeId: params.probeId,
      scale: query.scale,
      rounding,
      amount: body.amount,
      quantity: body.quantity,
      currency: body.currency,
      businessDate: body.businessDate,
      note: body.note,
      ...(body.label !== undefined ? { label: body.label } : {}),
      lineTotal: multiplyAndQuantize(body.amount, body.quantity, query.scale, rounding),
      receivedAt: new Date().toISOString(),
    };
  }
}
