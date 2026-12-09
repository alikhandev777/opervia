import { Controller, Module } from '@nestjs/common';
import { ContractInput } from '../../core/contract/contract-input.decorator.ts';
import { ContractRoute } from '../../core/contract/contract-route.decorator.ts';
import type { OperationInput } from '../../core/contract/contract-types.ts';
import { CurrentAuth, type AuthContext } from '../../core/security/auth-context.ts';
import { CatalogModule } from '../catalog/public.ts';
import { PosModule } from '../pos/public.ts';
import { DesktopSyncService } from './desktop-sync.service.ts';

@Controller()
class DesktopSyncController {
  constructor(private readonly service: DesktopSyncService) {}

  @ContractRoute('enrollDesktopProfile')
  enroll(@CurrentAuth() auth: AuthContext, @ContractInput() input: OperationInput<'enrollDesktopProfile'>) {
    return this.service.enroll(auth, input.body);
  }
  @ContractRoute('issueDesktopLease')
  lease(@CurrentAuth() auth: AuthContext, @ContractInput() input: OperationInput<'issueDesktopLease'>) {
    return this.service.lease(auth, input.body);
  }
  @ContractRoute('revokeDesktopProfile')
  revoke(@CurrentAuth() auth: AuthContext, @ContractInput() input: OperationInput<'revokeDesktopProfile'>) {
    return this.service.revoke(auth, input.body);
  }
  @ContractRoute('getDesktopCatalogSnapshot')
  catalog(@CurrentAuth() auth: AuthContext, @ContractInput() input: OperationInput<'getDesktopCatalogSnapshot'>) {
    return this.service.catalogSnapshot(auth, input.body);
  }
  @ContractRoute('pushDesktopDraft')
  push(@CurrentAuth() auth: AuthContext, @ContractInput() input: OperationInput<'pushDesktopDraft'>) {
    return this.service.pushDraft(auth, input.body);
  }
}

@Module({ imports: [PosModule, CatalogModule], controllers: [DesktopSyncController], providers: [DesktopSyncService] })
export class DesktopSyncModule {}
