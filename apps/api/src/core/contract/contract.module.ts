import { Global, Module } from '@nestjs/common';
import { APP_INTERCEPTOR, DiscoveryModule } from '@nestjs/core';
import { ContractRegistry } from './contract-registry.ts';
import { ContractValidationInterceptor } from './contract-validation.interceptor.ts';

@Global()
@Module({
  imports: [DiscoveryModule],
  providers: [
    ContractRegistry,
    { provide: APP_INTERCEPTOR, useClass: ContractValidationInterceptor },
  ],
  exports: [ContractRegistry],
})
export class ContractModule {}
