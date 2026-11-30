import { Controller, Module } from '@nestjs/common';
import type {
  CreditTerm,
  CreditTermList,
  Customer,
  CustomerList,
  Vendor,
  VendorList,
} from '@erp/contracts';
import { ContractInput } from '../../core/contract/contract-input.decorator.ts';
import { ContractRoute } from '../../core/contract/contract-route.decorator.ts';
import type { OperationInput } from '../../core/contract/contract-types.ts';
import { pageRequest } from '../../core/http/pagination.ts';
import { CurrentAuth, type OrgAuthContext } from '../../core/security/auth-context.ts';
import {
  PartiesService,
  type CustomerInput,
  type VendorInput,
} from './application/parties.service.ts';
import { PartiesRepository } from './infrastructure/parties.repository.ts';
import { PartyImportService } from './application/party-import.service.ts';

const strip = <T extends Record<string, unknown>>(o: T) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
const filters = (q: { status?: 'ACTIVE' | 'INACTIVE'; q?: string }) =>
  strip({ status: q.status, q: q.q });

@Controller()
export class PartiesController {
  constructor(
    private readonly parties: PartiesService,
    private readonly partyImport: PartyImportService,
  ) {}

  @ContractRoute('importParties')
  importParties(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'importParties'>,
  ) {
    return this.partyImport.run(auth, input.body);
  }

  @ContractRoute('listCreditTerms')
  listCreditTerms(@CurrentAuth() auth: OrgAuthContext): Promise<CreditTermList> {
    return this.parties.listCreditTerms(auth);
  }

  @ContractRoute('createCreditTerm')
  createCreditTerm(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'createCreditTerm'>,
  ): Promise<CreditTerm> {
    return this.parties.createCreditTerm(auth, input.body);
  }

  @ContractRoute('listCustomers')
  listCustomers(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'listCustomers'>,
  ): Promise<CustomerList> {
    return this.parties.listCustomers(auth, filters(input.query), pageRequest(input.query));
  }

  @ContractRoute('createCustomer')
  createCustomer(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'createCustomer'>,
  ): Promise<Customer> {
    return this.parties.createCustomer(auth, strip(input.body) as CustomerInput);
  }

  @ContractRoute('getCustomer')
  getCustomer(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'getCustomer'>,
  ): Promise<Customer> {
    return this.parties.getCustomer(auth, input.params.id);
  }

  @ContractRoute('updateCustomer')
  updateCustomer(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'updateCustomer'>,
  ): Promise<Customer> {
    return this.parties.updateCustomer(
      auth,
      input.params.id,
      strip(input.body) as CustomerInput & { version: number },
    );
  }

  @ContractRoute('listVendors')
  listVendors(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'listVendors'>,
  ): Promise<VendorList> {
    return this.parties.listVendors(auth, filters(input.query), pageRequest(input.query));
  }

  @ContractRoute('createVendor')
  createVendor(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'createVendor'>,
  ): Promise<Vendor> {
    return this.parties.createVendor(auth, strip(input.body) as VendorInput);
  }

  @ContractRoute('getVendor')
  getVendor(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'getVendor'>,
  ): Promise<Vendor> {
    return this.parties.getVendor(auth, input.params.id);
  }

  @ContractRoute('updateVendor')
  updateVendor(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'updateVendor'>,
  ): Promise<Vendor> {
    return this.parties.updateVendor(
      auth,
      input.params.id,
      strip(input.body) as VendorInput & { version: number },
    );
  }
}

@Module({
  controllers: [PartiesController],
  providers: [PartiesRepository, PartiesService, PartyImportService],
  exports: [PartiesService],
})
export class PartiesModule {}
