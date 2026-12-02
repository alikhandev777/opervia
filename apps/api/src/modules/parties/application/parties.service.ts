import { Injectable } from '@nestjs/common';
import type {
  CreditTerm,
  CreditTermList,
  Customer,
  CustomerList,
  Vendor,
  VendorList,
} from '@erp/contracts';
import type { Database, parties, PartyRow, TransactionContext } from '@erp/db';
import { ExactDecimal, toDecimalString } from '@erp/domain';
import { isPgError, PG } from '../../../core/db/pg-errors.ts';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import type { PageRequest } from '../../../core/http/pagination.ts';
import { AuditService } from '../../../core/platform/audit.service.ts';
import { NumberingService } from '../../../core/platform/numbering.service.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import { TenantSettingsService } from '../../../core/tenancy/tenant-settings.service.ts';
import { PartiesRepository } from '../infrastructure/parties.repository.ts';

type Db = Database | TransactionContext;
type Status = 'ACTIVE' | 'INACTIVE';
type PartyInsert = typeof parties.$inferInsert;

const CONTACT_FIELDS = [
  'name',
  'legalName',
  'taxRegistrationNo',
  'email',
  'phone',
  'addressLine1',
  'addressLine2',
  'city',
  'country',
  'notes',
  'status',
] as const;

type ContactInput = Partial<Record<(typeof CONTACT_FIELDS)[number], string | null>>;
export type CustomerInput = ContactInput & {
  partyId?: string;
  code?: string;
  customerType?: Customer['customerType'];
  creditLimit?: string;
  creditTermId?: string | null;
  priceListId?: string | null;
};
export type VendorInput = ContactInput & {
  partyId?: string;
  code?: string;
  creditTermId?: string | null;
  bankName?: string | null;
  bankAccountTitle?: string | null;
  bankAccountNumber?: string | null;
};

const BANK_FIELDS = ['bankName', 'bankAccountTitle', 'bankAccountNumber'] as const;

function contactPatch(input: ContactInput) {
  const patch: Record<string, unknown> = {};
  for (const field of CONTACT_FIELDS) {
    if (input[field] === undefined) continue;
    const value = input[field];
    patch[field] = typeof value === 'string' ? value.trim() || null : value;
  }
  if (typeof patch.email === 'string') patch.email = patch.email.toLowerCase();
  if (patch.name === null) delete patch.name;
  return patch;
}

function mapPartyError(error: unknown): never {
  if (isPgError(error, PG.uniqueViolation, 'parties_org_code_uq'))
    throw AppError.conflict('DUPLICATE_CODE', 'This party code is already used.');
  if (
    isPgError(error, PG.foreignKeyViolation, 'customer_profiles_terms_fk') ||
    isPgError(error, PG.foreignKeyViolation, 'vendor_profiles_terms_fk')
  ) {
    throw AppError.unprocessable(
      'CREDIT_TERM_NOT_FOUND',
      'The credit term does not exist in this organization.',
    );
  }
  if (isPgError(error, PG.foreignKeyViolation, 'customer_profiles_price_list_fk')) {
    throw AppError.unprocessable(
      'PRICE_LIST_NOT_FOUND',
      'The price list does not exist in this organization.',
    );
  }
  throw error;
}

/**
 * Customers and vendors share one party record (spec §8.1): the same company can be both, while
 * receivable and payable balances remain separate. Walk-in customers never get credit.
 */
@Injectable()
export class PartiesService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly repository: PartiesRepository,
    private readonly numbering: NumberingService,
    private readonly tenant: TenantSettingsService,
    private readonly audit: AuditService,
  ) {}

  // --- Credit terms ----------------------------------------------------------------------------
  async listCreditTerms(auth: OrgAuthContext): Promise<CreditTermList> {
    const rows = await this.repository.listCreditTerms(this.uow.db, auth.organizationId);
    return {
      items: rows.map((r) => ({
        id: r.id,
        code: r.code,
        name: r.name,
        netDays: r.netDays,
        status: r.status as Status,
      })),
    };
  }

  createCreditTerm(
    auth: OrgAuthContext,
    input: { code: string; name: string; netDays: number },
  ): Promise<CreditTerm> {
    return this.uow.run(async (tx) => {
      let row;
      try {
        row = await this.repository.insertCreditTerm(tx, {
          orgId: auth.organizationId,
          code: input.code,
          name: input.name.trim(),
          netDays: input.netDays,
        });
      } catch (error) {
        if (isPgError(error, PG.uniqueViolation, 'credit_terms_org_code_uq')) {
          throw AppError.conflict(
            'DUPLICATE_CODE',
            `Credit term code "${input.code}" already exists.`,
          );
        }
        throw error;
      }
      await this.audit.record(tx, {
        orgId: auth.organizationId,
        actorUserId: auth.userId,
        action: 'credit_term.created',
        entityType: 'credit_term',
        entityId: row.id,
        correlationId: auth.requestId ?? null,
        after: input,
      });
      return {
        id: row.id,
        code: row.code,
        name: row.name,
        netDays: row.netDays,
        status: row.status as Status,
      };
    });
  }

  // --- Presenters ------------------------------------------------------------------------------
  private contact(p: PartyRow) {
    return {
      id: p.id,
      code: p.code,
      name: p.name,
      legalName: p.legalName,
      taxRegistrationNo: p.taxRegistrationNo,
      email: p.email,
      phone: p.phone,
      addressLine1: p.addressLine1,
      addressLine2: p.addressLine2,
      city: p.city,
      country: p.country,
      notes: p.notes,
      status: p.status as Status,
      createdAt: p.createdAt.toISOString(),
      version: p.version,
    };
  }

  private presentCustomer(
    r: {
      party: PartyRow;
      profile: {
        customerType: string;
        creditLimit: string;
        creditTermId: string | null;
        priceListId: string | null;
      };
    },
    minorUnits: number,
  ): Customer {
    return {
      ...this.contact(r.party),
      isWalkIn: r.party.isWalkIn,
      isVendor: r.party.isVendor,
      customerType: r.profile.customerType as Customer['customerType'],
      creditLimit: toDecimalString(new ExactDecimal(r.profile.creditLimit), minorUnits),
      creditTermId: r.profile.creditTermId,
      priceListId: r.profile.priceListId,
    };
  }

  private presentVendor(
    r: {
      party: PartyRow;
      profile: {
        creditTermId: string | null;
        bankName: string | null;
        bankAccountTitle: string | null;
        bankAccountNumber: string | null;
      };
    },
    bankVisible: boolean,
  ): Vendor {
    return {
      ...this.contact(r.party),
      isCustomer: r.party.isCustomer,
      creditTermId: r.profile.creditTermId,
      bankDetailsVisible: bankVisible,
      bankName: bankVisible ? r.profile.bankName : null,
      bankAccountTitle: bankVisible ? r.profile.bankAccountTitle : null,
      bankAccountNumber: bankVisible ? r.profile.bankAccountNumber : null,
    };
  }

  private bankVisible(auth: OrgAuthContext) {
    return auth.permissions.has('parties.vendor_bank.read');
  }

  // --- Customers -------------------------------------------------------------------------------
  async listCustomers(
    auth: OrgAuthContext,
    filters: { status?: Status; q?: string },
    page: PageRequest,
  ): Promise<CustomerList> {
    const settings = await this.tenant.get(this.uow.db, auth.organizationId);
    const { rows, total } = await this.repository.listCustomers(
      this.uow.db,
      auth.organizationId,
      filters,
      page,
    );
    return {
      items: rows.map((r) => this.presentCustomer(r, settings.currencyMinorUnits)),
      ...page,
      total,
    };
  }

  private async loadCustomer(db: Db, orgId: string, id: string) {
    const row = await this.repository.getCustomer(db, orgId, id);
    if (!row) throw AppError.notFound('Customer');
    const settings = await this.tenant.get(db, orgId);
    return this.presentCustomer(row, settings.currencyMinorUnits);
  }

  getCustomer(auth: OrgAuthContext, id: string) {
    return this.loadCustomer(this.uow.db, auth.organizationId, id);
  }

  createCustomer(auth: OrgAuthContext, input: CustomerInput): Promise<Customer> {
    return this.uow.run(async (tx) => {
      const orgId = auth.organizationId;
      let partyId: string;
      try {
        if (input.partyId) {
          const party = await this.repository.getParty(tx, orgId, input.partyId, true);
          if (!party) throw AppError.notFound('Party');
          if (party.isCustomer)
            throw AppError.conflict('ALREADY_CUSTOMER', 'This party is already a customer.');
          await this.repository.updateParty(tx, orgId, party.id, party.version, {
            isCustomer: true,
          });
          partyId = party.id;
        } else {
          if (!input.name?.trim())
            throw AppError.validation([
              { field: 'body.name', code: 'required', message: 'Name is required' },
            ]);
          const party = await this.repository.insertParty(tx, {
            ...(contactPatch(input) as Partial<PartyInsert>),
            orgId,
            code:
              input.code ??
              (await this.numbering.next(tx, {
                orgId,
                documentType: 'CUSTOMER',
                prefix: 'C',
                periodKey: '-',
              })),
            name: input.name.trim(),
            isCustomer: true,
          });
          partyId = party.id;
        }
        await this.repository.upsertCustomerProfile(tx, {
          orgId,
          partyId,
          customerType: input.customerType ?? 'RETAIL',
          creditLimit: input.creditLimit ?? '0',
          creditTermId: input.creditTermId ?? null,
          priceListId: input.priceListId ?? null,
        });
      } catch (error) {
        if (error instanceof AppError) throw error;
        mapPartyError(error);
      }
      await this.audit.record(tx, {
        orgId,
        actorUserId: auth.userId,
        action: 'customer.created',
        entityType: 'party',
        entityId: partyId,
        correlationId: auth.requestId ?? null,
        after: input,
      });
      return this.loadCustomer(tx, orgId, partyId);
    });
  }

  updateCustomer(
    auth: OrgAuthContext,
    id: string,
    input: CustomerInput & { version: number },
  ): Promise<Customer> {
    return this.uow.run(async (tx) => {
      const orgId = auth.organizationId;
      const before = await this.repository.getCustomer(tx, orgId, id);
      if (!before) throw AppError.notFound('Customer');
      if (
        before.party.isWalkIn &&
        input.creditLimit !== undefined &&
        Number(input.creditLimit) > 0
      ) {
        throw AppError.unprocessable(
          'WALK_IN_NO_CREDIT',
          'The walk-in customer cannot have a credit limit.',
        );
      }
      try {
        const party = await this.repository.updateParty(
          tx,
          orgId,
          id,
          input.version,
          contactPatch(input),
        );
        if (!party) throw AppError.staleVersion();
        await this.repository.upsertCustomerProfile(tx, {
          orgId,
          partyId: id,
          customerType: input.customerType ?? before.profile.customerType,
          creditLimit: input.creditLimit ?? before.profile.creditLimit,
          creditTermId:
            input.creditTermId !== undefined ? input.creditTermId : before.profile.creditTermId,
          priceListId:
            input.priceListId !== undefined ? input.priceListId : before.profile.priceListId,
        });
      } catch (error) {
        if (error instanceof AppError) throw error;
        mapPartyError(error);
      }
      await this.audit.record(tx, {
        orgId,
        actorUserId: auth.userId,
        action: 'customer.updated',
        entityType: 'party',
        entityId: id,
        correlationId: auth.requestId ?? null,
        before: {
          name: before.party.name,
          status: before.party.status,
          creditLimit: before.profile.creditLimit,
        },
        after: input,
      });
      return this.loadCustomer(tx, orgId, id);
    });
  }

  // --- Vendors ---------------------------------------------------------------------------------
  async listVendors(
    auth: OrgAuthContext,
    filters: { status?: Status; q?: string },
    page: PageRequest,
  ): Promise<VendorList> {
    const { rows, total } = await this.repository.listVendors(
      this.uow.db,
      auth.organizationId,
      filters,
      page,
    );
    const visible = this.bankVisible(auth);
    return { items: rows.map((r) => this.presentVendor(r, visible)), ...page, total };
  }

  private async loadVendor(db: Db, auth: OrgAuthContext, id: string) {
    const row = await this.repository.getVendor(db, auth.organizationId, id);
    if (!row) throw AppError.notFound('Vendor');
    return this.presentVendor(row, this.bankVisible(auth));
  }

  getVendor(auth: OrgAuthContext, id: string) {
    return this.loadVendor(this.uow.db, auth, id);
  }

  private assertBankWrite(auth: OrgAuthContext, input: VendorInput) {
    if (BANK_FIELDS.some((f) => input[f] !== undefined) && !this.bankVisible(auth)) {
      throw new AppError(
        403,
        'PERMISSION_DENIED',
        'Forbidden',
        'Missing permission: parties.vendor_bank.read',
      );
    }
  }

  createVendor(auth: OrgAuthContext, input: VendorInput): Promise<Vendor> {
    return this.uow.run(async (tx) => {
      this.assertBankWrite(auth, input);
      const orgId = auth.organizationId;
      let partyId: string;
      try {
        if (input.partyId) {
          const party = await this.repository.getParty(tx, orgId, input.partyId, true);
          if (!party) throw AppError.notFound('Party');
          if (party.isWalkIn)
            throw AppError.unprocessable(
              'WALK_IN_CANNOT_BE_VENDOR',
              'The walk-in customer cannot be a vendor.',
            );
          if (party.isVendor)
            throw AppError.conflict('ALREADY_VENDOR', 'This party is already a vendor.');
          await this.repository.updateParty(tx, orgId, party.id, party.version, { isVendor: true });
          partyId = party.id;
        } else {
          if (!input.name?.trim())
            throw AppError.validation([
              { field: 'body.name', code: 'required', message: 'Name is required' },
            ]);
          const party = await this.repository.insertParty(tx, {
            ...(contactPatch(input) as Partial<PartyInsert>),
            orgId,
            code:
              input.code ??
              (await this.numbering.next(tx, {
                orgId,
                documentType: 'VENDOR',
                prefix: 'V',
                periodKey: '-',
              })),
            name: input.name.trim(),
            isVendor: true,
          });
          partyId = party.id;
        }
        await this.repository.upsertVendorProfile(tx, {
          orgId,
          partyId,
          creditTermId: input.creditTermId ?? null,
          bankName: input.bankName?.trim() || null,
          bankAccountTitle: input.bankAccountTitle?.trim() || null,
          bankAccountNumber: input.bankAccountNumber?.trim() || null,
        });
      } catch (error) {
        if (error instanceof AppError) throw error;
        mapPartyError(error);
      }
      await this.audit.record(tx, {
        orgId,
        actorUserId: auth.userId,
        action: 'vendor.created',
        entityType: 'party',
        entityId: partyId,
        correlationId: auth.requestId ?? null,
        after: { ...input, bankAccountNumber: input.bankAccountNumber ? '[set]' : undefined },
      });
      return this.loadVendor(tx, auth, partyId);
    });
  }

  updateVendor(
    auth: OrgAuthContext,
    id: string,
    input: VendorInput & { version: number },
  ): Promise<Vendor> {
    return this.uow.run(async (tx) => {
      this.assertBankWrite(auth, input);
      const orgId = auth.organizationId;
      const before = await this.repository.getVendor(tx, orgId, id);
      if (!before) throw AppError.notFound('Vendor');
      try {
        const party = await this.repository.updateParty(
          tx,
          orgId,
          id,
          input.version,
          contactPatch(input),
        );
        if (!party) throw AppError.staleVersion();
        const pick = (field: (typeof BANK_FIELDS)[number]) =>
          input[field] !== undefined ? input[field]?.trim() || null : before.profile[field];
        await this.repository.upsertVendorProfile(tx, {
          orgId,
          partyId: id,
          creditTermId:
            input.creditTermId !== undefined ? input.creditTermId : before.profile.creditTermId,
          bankName: pick('bankName'),
          bankAccountTitle: pick('bankAccountTitle'),
          bankAccountNumber: pick('bankAccountNumber'),
        });
      } catch (error) {
        if (error instanceof AppError) throw error;
        mapPartyError(error);
      }
      await this.audit.record(tx, {
        orgId,
        actorUserId: auth.userId,
        action: 'vendor.updated',
        entityType: 'party',
        entityId: id,
        correlationId: auth.requestId ?? null,
        before: { name: before.party.name, status: before.party.status },
        after: { ...input, bankAccountNumber: input.bankAccountNumber ? '[changed]' : undefined },
      });
      return this.loadVendor(tx, auth, id);
    });
  }

  /**
   * Customer for a sale or return (spec §10.1): the given customer, else the walk-in profile.
   * `lock` serialises credit-limit checks per customer.
   */
  async customerForSale(
    tx: TransactionContext,
    orgId: string,
    customerId: string | null | undefined,
    lock = false,
  ) {
    const id = customerId ?? (await this.repository.walkInId(tx, orgId));
    if (!id)
      throw AppError.unprocessable(
        'WALK_IN_MISSING',
        'No walk-in customer is configured; select a customer.',
      );
    // Walk-in sales must be paid in full. Registers may share this profile lock while
    // named customers retain the exclusive lock that serializes credit-limit decisions.
    const walkIn = customerId == null;
    const customer = await this.repository.customerForSale(
      tx,
      orgId,
      id,
      lock && walkIn ? 'share' : lock,
    );
    if (walkIn && customer && !customer.isWalkIn) {
      throw AppError.conflict(
        'WALK_IN_CHANGED',
        'The configured walk-in customer changed. Retry the sale.',
      );
    }
    if (!customer)
      throw AppError.unprocessable(
        'CUSTOMER_NOT_FOUND',
        'The customer does not exist in this organization.',
      );
    if (customer.status !== 'ACTIVE')
      throw AppError.unprocessable('CUSTOMER_INACTIVE', `${customer.name} is inactive.`);
    return customer;
  }

  /** Party with the required role (AR = customer, AP = vendor) for treasury and opening balances. */
  async ledgerParty(tx: TransactionContext, orgId: string, partyId: string, kind: 'AR' | 'AP') {
    const party = await this.repository.ledgerParty(tx, orgId, partyId);
    if (!party || !(kind === 'AR' ? party.isCustomer : party.isVendor))
      throw AppError.notFound(kind === 'AR' ? 'Customer' : 'Vendor');
    return party;
  }

  /** Explicit maintenance operation for legacy organizations missing their paid-only walk-in. */
  repairWalkIn(auth: OrgAuthContext): Promise<{ id: string; created: boolean }> {
    if (!auth.permissions.has('parties.manage') || auth.branchId !== null)
      throw new AppError(
        403,
        'PERMISSION_DENIED',
        'Forbidden',
        'Organization-wide parties.manage is required.',
      );
    return this.uow.run(async (tx) => {
      const orgId = auth.organizationId;
      const profiles = await this.repository.walkInProfiles(tx, orgId);
      if (profiles.length > 1)
        throw AppError.conflict(
          'WALK_IN_INVALID',
          'Multiple walk-in profiles require manual review.',
        );
      const existing = profiles[0];
      if (existing) {
        const customer = await this.repository.customerForSale(tx, orgId, existing.id, true);
        if (!customer || !customer.isWalkIn || !new ExactDecimal(customer.creditLimit).isZero())
          throw AppError.conflict(
            'WALK_IN_INVALID',
            'Existing walk-in profile requires manual review.',
          );
        if (existing.status !== 'ACTIVE') {
          await this.repository.updateParty(tx, orgId, existing.id, existing.version, {
            status: 'ACTIVE',
          });
          await this.audit.record(tx, {
            orgId,
            actorUserId: auth.userId,
            correlationId: auth.requestId ?? null,
            action: 'customer.walk_in.reactivated',
            entityType: 'party',
            entityId: existing.id,
          });
        }
        return { id: existing.id, created: false };
      }
      // The unique organization/code constraint prevents duplicate concurrent repair attempts.
      // Never convert or overwrite an existing named or inactive customer.
      let party;
      try {
        party = await this.repository.insertParty(tx, {
          orgId,
          code: 'WALK-IN',
          name: 'Walk-in customer',
          isCustomer: true,
          isWalkIn: true,
        });
      } catch (error) {
        if (isPgError(error, PG.uniqueViolation, 'parties_org_code_uq'))
          throw AppError.conflict(
            'WALK_IN_CODE_EXISTS',
            'WALK-IN already exists; review its status and profile before repair.',
          );
        throw error;
      }
      await this.repository.upsertCustomerProfile(tx, {
        orgId,
        partyId: party.id,
        customerType: 'RETAIL',
        creditLimit: '0',
      });
      await this.audit.record(tx, {
        orgId,
        actorUserId: auth.userId,
        correlationId: auth.requestId ?? null,
        action: 'customer.walk_in.repaired',
        entityType: 'party',
        entityId: party.id,
      });
      return { id: party.id, created: true };
    });
  }

  /** Default credit terms and the walk-in customer (inside the provisioning transaction). */
  async provisionDefaults(tx: TransactionContext, orgId: string) {
    await this.repository.insertCreditTerm(tx, {
      orgId,
      code: 'CASH',
      name: 'Cash / immediate',
      netDays: 0,
    });
    await this.repository.insertCreditTerm(tx, {
      orgId,
      code: 'NET15',
      name: 'Net 15 days',
      netDays: 15,
    });
    await this.repository.insertCreditTerm(tx, {
      orgId,
      code: 'NET30',
      name: 'Net 30 days',
      netDays: 30,
    });
    const walkIn = await this.repository.insertParty(tx, {
      orgId,
      code: 'WALK-IN',
      name: 'Walk-in customer',
      isCustomer: true,
      isWalkIn: true,
    });
    await this.repository.upsertCustomerProfile(tx, {
      orgId,
      partyId: walkIn.id,
      customerType: 'RETAIL',
      creditLimit: '0',
    });
  }
}
