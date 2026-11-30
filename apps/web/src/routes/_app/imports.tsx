import { createFileRoute } from '@tanstack/react-router';
import { DataImportPage } from '../../features/data-import/index.ts';

export const Route = createFileRoute('/_app/imports')({ component: DataImportPage });
