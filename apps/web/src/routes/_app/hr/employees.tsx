import { createFileRoute } from '@tanstack/react-router';
import { EmployeesPage } from '../../../features/hr/index.ts';

export const Route = createFileRoute('/_app/hr/employees')({ component: EmployeesPage });
