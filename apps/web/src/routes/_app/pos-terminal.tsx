import { createFileRoute } from '@tanstack/react-router';
import { PosTerminalPage } from '../../features/pos/index.ts';
export const Route = createFileRoute('/_app/pos-terminal')({ component: PosTerminalPage });
