import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { CsrfService } from './csrf.service.ts';
import { SecurityGuard } from './security.guard.ts';

/**
 * Global security infrastructure. SESSION_AUTHENTICATOR is provided by the (global) auth module.
 */
@Global()
@Module({
  providers: [CsrfService, { provide: APP_GUARD, useClass: SecurityGuard }],
  exports: [CsrfService],
})
export class SecurityModule {}
