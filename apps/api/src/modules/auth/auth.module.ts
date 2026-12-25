import { Controller, Global, Header, Module, Req, Res } from '@nestjs/common';
import type { CsrfToken, SessionInfo } from '@erp/contracts';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { ContractInput } from '../../core/contract/contract-input.decorator.ts';
import { ContractRoute } from '../../core/contract/contract-route.decorator.ts';
import type { OperationInput } from '../../core/contract/contract-types.ts';
import {
  type AuthContext,
  clientInfo,
  CurrentAuth,
  SESSION_AUTHENTICATOR,
} from '../../core/security/auth-context.ts';
import { CSRF_HEADER, CsrfService } from '../../core/security/csrf.service.ts';
import { OrganizationModule } from '../organization/public.ts';
import { RolesModule } from '../roles/public.ts';
import { UsersModule } from '../users/public.ts';
import { AuthService } from './application/auth.service.ts';
import { ImpersonationService } from './application/impersonation.service.ts';
import { SessionService } from './application/session.service.ts';
import { SessionsRepository } from './infrastructure/sessions.repository.ts';

@Controller()
export class AuthController {
  constructor(
    private readonly csrf: CsrfService,
    private readonly auth: AuthService,
  ) {}

  @ContractRoute('getCsrfToken')
  @Header('cache-control', 'no-store')
  getCsrfToken(
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): CsrfToken {
    return {
      token: this.csrf.issue(reply, request.auth?.sessionId ?? null),
      headerName: CSRF_HEADER,
    };
  }

  @ContractRoute('login')
  @Header('cache-control', 'no-store')
  login(
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @ContractInput() input: OperationInput<'login'>,
  ): Promise<SessionInfo> {
    return this.auth.login(
      input.body.email,
      input.body.password,
      clientInfo(request),
      reply,
      request.auth ?? null,
    );
  }

  @ContractRoute('logout')
  logout(
    @CurrentAuth() auth: AuthContext,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<void> {
    return this.auth.logout(auth, reply);
  }

  @ContractRoute('getCurrentSession')
  @Header('cache-control', 'no-store')
  getCurrentSession(@CurrentAuth() auth: AuthContext): Promise<SessionInfo> {
    return this.auth.sessionInfo(auth);
  }

  @ContractRoute('switchSessionContext')
  switchSessionContext(
    @CurrentAuth() auth: AuthContext,
    @ContractInput() input: OperationInput<'switchSessionContext'>,
  ): Promise<SessionInfo> {
    return this.auth.switchContext(auth, input.body.organizationId, input.body.branchId);
  }
}

/** Global so core's SecurityGuard can resolve SESSION_AUTHENTICATOR without importing modules. */
@Global()
@Module({
  imports: [UsersModule, RolesModule, OrganizationModule],
  controllers: [AuthController],
  providers: [
    SessionsRepository,
    SessionService,
    AuthService,
    ImpersonationService,
    { provide: SESSION_AUTHENTICATOR, useExisting: SessionService },
  ],
  exports: [SESSION_AUTHENTICATOR, SessionService, ImpersonationService],
})
export class AuthModule {}
