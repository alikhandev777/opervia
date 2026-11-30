/**
 * Public surface of the hr module:
 *  - HrService.provisionDefaults (tenant provisioning), employeeForUser (commission attribution),
 *    employeesForPeriod / compensationAt / unpaidLeaveDays / employeeRecord (payroll).
 */
export { HrModule } from './hr.module.ts';
export { HrService } from './application/hr.service.ts';
