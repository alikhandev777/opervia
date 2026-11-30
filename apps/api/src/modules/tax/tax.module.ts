import { Controller, Module } from '@nestjs/common';
import type {
  TaxComponent,
  TaxComponentList,
  TaxGroup,
  TaxGroupList,
  TaxQuote,
} from '@erp/contracts';
import { ContractInput } from '../../core/contract/contract-input.decorator.ts';
import { ContractRoute } from '../../core/contract/contract-route.decorator.ts';
import type { OperationInput } from '../../core/contract/contract-types.ts';
import { CurrentAuth, type OrgAuthContext } from '../../core/security/auth-context.ts';
import { CatalogModule } from '../catalog/public.ts';
import { TaxService, type TaxQuoteInput } from './application/tax.service.ts';
import { TaxRepository } from './infrastructure/tax.repository.ts';

const strip = <T extends Record<string, unknown>>(o: T) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

@Controller()
export class TaxController {
  constructor(private readonly tax: TaxService) {}

  @ContractRoute('listTaxComponents')
  listComponents(@CurrentAuth() auth: OrgAuthContext): Promise<TaxComponentList> {
    return this.tax.listComponents(auth);
  }

  @ContractRoute('createTaxComponent')
  createComponent(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'createTaxComponent'>,
  ): Promise<TaxComponent> {
    return this.tax.createComponent(
      auth,
      strip(input.body) as Parameters<TaxService['createComponent']>[1],
    );
  }

  @ContractRoute('updateTaxComponent')
  updateComponent(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'updateTaxComponent'>,
  ): Promise<TaxComponent> {
    return this.tax.updateComponent(
      auth,
      input.params.id,
      strip(input.body) as Parameters<TaxService['updateComponent']>[2],
    );
  }

  @ContractRoute('addTaxComponentRate')
  addRate(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'addTaxComponentRate'>,
  ): Promise<TaxComponent> {
    return this.tax.addRate(auth, input.params.id, input.body);
  }

  @ContractRoute('listTaxGroups')
  listGroups(@CurrentAuth() auth: OrgAuthContext): Promise<TaxGroupList> {
    return this.tax.listGroups(auth);
  }

  @ContractRoute('createTaxGroup')
  createGroup(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'createTaxGroup'>,
  ): Promise<TaxGroup> {
    return this.tax.createGroup(auth, input.body);
  }

  @ContractRoute('updateTaxGroup')
  updateGroup(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'updateTaxGroup'>,
  ): Promise<TaxGroup> {
    return this.tax.updateGroup(
      auth,
      input.params.id,
      strip(input.body) as Parameters<TaxService['updateGroup']>[2],
    );
  }

  @ContractRoute('quoteTax')
  quote(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'quoteTax'>,
  ): Promise<TaxQuote> {
    return this.tax.quote(auth, input.body as TaxQuoteInput);
  }
}

@Module({
  imports: [CatalogModule],
  controllers: [TaxController],
  providers: [TaxRepository, TaxService],
  exports: [TaxService],
})
export class TaxModule {}
