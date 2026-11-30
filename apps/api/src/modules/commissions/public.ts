/**
 * Public surface of the commissions module:
 *  - accrueSale / reverseForReturn (inside sales posting transactions)
 *  - unsettled / settle (payroll approval)
 */
export { CommissionsModule } from './commissions.module.ts';
export {
  CommissionsService,
  type ReturnCommissionCommand,
  type SaleCommissionCommand,
} from './application/commissions.service.ts';
