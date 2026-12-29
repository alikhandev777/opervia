import { Controller, Header, Module, Req, Res } from '@nestjs/common';
import type {
  ActiveAnnouncementList,
  Announcement,
  AnnouncementList,
  PaymentProof,
  PlatformOverview,
  PlatformSettings,
  PlatformSystemHealth,
  TenantUsageList,
  PublicPlanList,
  SessionInfo,
  SubscriptionPlan,
  SubscriptionPlanList,
  Tenant,
  TenantApplication,
  TenantApplicationList,
  TenantApplicationReceipt,
  TenantDetail,
  TenantList,
} from '@erp/contracts';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { ContractInput } from '../../core/contract/contract-input.decorator.ts';
import { ContractRoute } from '../../core/contract/contract-route.decorator.ts';
import type { OperationInput } from '../../core/contract/contract-types.ts';
import { pageRequest } from '../../core/http/pagination.ts';
import { type AuthContext, clientInfo, CurrentAuth } from '../../core/security/auth-context.ts';
import { AuthModule } from '../auth/public.ts';
import { OrganizationModule } from '../organization/public.ts';
import { UsersModule } from '../users/public.ts';
import { PlatformOperationsRepository } from './infrastructure/platform-operations.repository.ts';
import { AnnouncementsService } from './application/announcements.service.ts';
import { ApplicationsService } from './application/applications.service.ts';
import { PlatformInsightsService } from './application/platform-insights.service.ts';
import { PlatformSettingsService } from './application/platform-settings.service.ts';
import { PlansService } from './application/plans.service.ts';
import { TenantEntitlementsModule } from './application/tenant-entitlements.service.ts';
import { TenantsService } from './application/tenants.service.ts';

/** SaaS operator console. Platform-scoped operations require a platform administrator. */
@Controller()
export class PlatformAdminController {
  constructor(
    private readonly applications: ApplicationsService,
    private readonly tenants: TenantsService,
    private readonly plans: PlansService,
    private readonly insights: PlatformInsightsService,
    private readonly announcements: AnnouncementsService,
    private readonly settings: PlatformSettingsService,
  ) {}

  @ContractRoute('listPublicPlans')
  publicPlans(): Promise<PublicPlanList> {
    return this.plans.publicList();
  }

  @ContractRoute('getApplicationProof')
  @Header('cache-control', 'no-store')
  async applicationProof(
    @ContractInput() input: OperationInput<'getApplicationProof'>,
  ): Promise<PaymentProof> {
    const proof = await this.applications.proof(input.params.id);
    return proof;
  }

  @ContractRoute('createTenantApplication')
  createApplication(
    @Req() request: FastifyRequest,
    @ContractInput() input: OperationInput<'createTenantApplication'>,
  ): Promise<TenantApplicationReceipt> {
    return this.applications.create(input.body, clientInfo(request));
  }

  @ContractRoute('listTenantApplications')
  listApplications(
    @ContractInput() input: OperationInput<'listTenantApplications'>,
  ): Promise<TenantApplicationList> {
    return this.applications.list(input.query.status, pageRequest(input.query));
  }

  @ContractRoute('approveTenantApplication')
  approveApplication(
    @CurrentAuth() auth: AuthContext,
    @ContractInput() input: OperationInput<'approveTenantApplication'>,
  ): Promise<Tenant> {
    return this.applications.approve(auth, input.params.id, input.body);
  }

  @ContractRoute('rejectTenantApplication')
  rejectApplication(
    @CurrentAuth() auth: AuthContext,
    @ContractInput() input: OperationInput<'rejectTenantApplication'>,
  ): Promise<TenantApplication> {
    return this.applications.reject(auth, input.params.id, input.body);
  }

  @ContractRoute('listTenants')
  listTenants(@ContractInput() input: OperationInput<'listTenants'>): Promise<TenantList> {
    const { status, q } = input.query;
    return this.tenants.list(
      { ...(status ? { status } : {}), ...(q?.trim() ? { q: q.trim() } : {}) },
      pageRequest(input.query),
    );
  }

  @ContractRoute('getTenant')
  getTenant(@ContractInput() input: OperationInput<'getTenant'>): Promise<TenantDetail> {
    return this.tenants.get(input.params.id);
  }

  @ContractRoute('suspendTenant')
  suspendTenant(
    @CurrentAuth() auth: AuthContext,
    @ContractInput() input: OperationInput<'suspendTenant'>,
  ): Promise<Tenant> {
    return this.tenants.suspend(auth, input.params.id, input.body);
  }

  @ContractRoute('reactivateTenant')
  reactivateTenant(
    @CurrentAuth() auth: AuthContext,
    @ContractInput() input: OperationInput<'reactivateTenant'>,
  ): Promise<Tenant> {
    return this.tenants.reactivate(auth, input.params.id, input.body);
  }

  @ContractRoute('changeTenantPlan')
  changeTenantPlan(
    @CurrentAuth() auth: AuthContext,
    @ContractInput() input: OperationInput<'changeTenantPlan'>,
  ): Promise<Tenant> {
    return this.tenants.changePlan(auth, input.params.id, input.body);
  }

  @ContractRoute('startImpersonation')
  @Header('cache-control', 'no-store')
  startImpersonation(
    @CurrentAuth() auth: AuthContext,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @ContractInput() input: OperationInput<'startImpersonation'>,
  ): Promise<SessionInfo> {
    return this.tenants.startImpersonation(
      auth,
      input.params.id,
      { ...input.body, userId: input.body.userId ?? null },
      clientInfo(request),
      reply,
    );
  }

  @ContractRoute('endImpersonation')
  @Header('cache-control', 'no-store')
  endImpersonation(
    @CurrentAuth() auth: AuthContext,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<SessionInfo> {
    return this.tenants.endImpersonation(auth, clientInfo(request), reply);
  }

  @ContractRoute('listSubscriptionPlans')
  listPlans(
    @ContractInput() input: OperationInput<'listSubscriptionPlans'>,
  ): Promise<SubscriptionPlanList> {
    return this.plans.list(input.query.status, pageRequest(input.query));
  }

  @ContractRoute('createSubscriptionPlan')
  createPlan(
    @CurrentAuth() auth: AuthContext,
    @ContractInput() input: OperationInput<'createSubscriptionPlan'>,
  ): Promise<SubscriptionPlan> {
    return this.plans.create(auth, {
      ...input.body,
      maxUsers: input.body.maxUsers ?? null,
      maxBranches: input.body.maxBranches ?? null,
    });
  }

  @ContractRoute('updateSubscriptionPlan')
  updatePlan(
    @CurrentAuth() auth: AuthContext,
    @ContractInput() input: OperationInput<'updateSubscriptionPlan'>,
  ): Promise<SubscriptionPlan> {
    return this.plans.update(auth, input.params.id, input.body);
  }

  @ContractRoute('getPlatformOverview')
  @Header('cache-control', 'no-store')
  overview(): Promise<PlatformOverview> {
    return this.insights.overview();
  }

  @ContractRoute('listTenantUsage')
  @Header('cache-control', 'no-store')
  usage(@ContractInput() input: OperationInput<'listTenantUsage'>): Promise<TenantUsageList> {
    return this.insights.usage(input.query.q?.trim() || undefined, pageRequest(input.query));
  }

  @ContractRoute('getPlatformSystemHealth')
  @Header('cache-control', 'no-store')
  health(): Promise<PlatformSystemHealth> {
    return this.insights.health();
  }

  @ContractRoute('listAnnouncements')
  listAnnouncements(
    @ContractInput() input: OperationInput<'listAnnouncements'>,
  ): Promise<AnnouncementList> {
    return this.announcements.list(pageRequest(input.query));
  }

  @ContractRoute('createAnnouncement')
  createAnnouncement(
    @CurrentAuth() auth: AuthContext,
    @ContractInput() input: OperationInput<'createAnnouncement'>,
  ): Promise<Announcement> {
    return this.announcements.create(auth, input.body);
  }

  @ContractRoute('updateAnnouncement')
  updateAnnouncement(
    @CurrentAuth() auth: AuthContext,
    @ContractInput() input: OperationInput<'updateAnnouncement'>,
  ): Promise<Announcement> {
    return this.announcements.update(auth, input.params.id, input.body);
  }

  @ContractRoute('listActiveAnnouncements')
  @Header('cache-control', 'no-store')
  activeAnnouncements(): Promise<ActiveAnnouncementList> {
    return this.announcements.live();
  }

  @ContractRoute('getPlatformSettings')
  @Header('cache-control', 'no-store')
  getSettings(): Promise<PlatformSettings> {
    return this.settings.get();
  }

  @ContractRoute('updatePlatformSettings')
  updateSettings(
    @CurrentAuth() auth: AuthContext,
    @ContractInput() input: OperationInput<'updatePlatformSettings'>,
  ): Promise<PlatformSettings> {
    return this.settings.update(auth, input.body);
  }
}

@Module({
  imports: [TenantEntitlementsModule, AuthModule, OrganizationModule, UsersModule],
  controllers: [PlatformAdminController],
  providers: [
    ApplicationsService,
    TenantsService,
    PlansService,
    PlatformOperationsRepository,
    PlatformInsightsService,
    AnnouncementsService,
    PlatformSettingsService,
  ],
})
export class PlatformAdminModule {}
