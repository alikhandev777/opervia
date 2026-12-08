import { Injectable } from '@nestjs/common';
import type { UpdateWorkspaceBrandingRequest, WorkspaceBranding } from '@erp/contracts';
import { PNG } from 'pngjs';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import { AuditService } from '../../../core/platform/audit.service.ts';
import type { AuthContext, OrgAuthContext } from '../../../core/security/auth-context.ts';
import { imageDimensions, sniffImageType } from '../../../core/storage/object-storage.service.ts';
import { OrganizationRepository } from '../infrastructure/organization.repository.ts';

function normalizeLogo(encoded: string): string {
  const invalid = () =>
    AppError.unprocessable(
      'INVALID_BRANDING_LOGO',
      'Choose a valid PNG logo up to 320 by 160 pixels.',
    );
  const bytes = Buffer.from(encoded, 'base64');
  const dimensions = imageDimensions(bytes, 'image/png');
  if (
    bytes.length > 262144 ||
    bytes.toString('base64') !== encoded ||
    sniffImageType(bytes) !== 'image/png' ||
    bytes.toString('ascii', 12, 16) !== 'IHDR' ||
    !dimensions ||
    dimensions.width < 1 ||
    dimensions.width > 320 ||
    dimensions.height < 1 ||
    dimensions.height > 160 ||
    bytes[28] !== 0
  )
    throw invalid();
  // Only the first header may determine allocation. Keep decoding bounded to the declared raster.
  for (let offset = 8; offset < bytes.length;) {
    if (
      offset + 12 > bytes.length ||
      (offset > 8 && bytes.toString('ascii', offset + 4, offset + 8) === 'IHDR')
    )
      throw invalid();
    offset += bytes.readUInt32BE(offset) + 12;
    if (offset > bytes.length) throw invalid();
  }
  try {
    return PNG.sync.write(PNG.sync.read(bytes)).toString('base64');
  } catch {
    throw invalid();
  }
}

@Injectable()
export class BrandingService {
  constructor(
    private readonly repository: OrganizationRepository,
    private readonly uow: UnitOfWork,
    private readonly audit: AuditService,
  ) {}

  async get(auth: AuthContext): Promise<WorkspaceBranding> {
    const organizationId = auth.organizationId;
    if (!organizationId)
      throw new AppError(403, 'ORGANIZATION_CONTEXT_REQUIRED', 'Select an organization');
    const row = await this.repository.getBranding(this.uow.db, organizationId);
    return {
      organizationId,
      style: row?.style ?? 'classic',
      logoPng: row?.logoPng ?? null,
      version: row?.version ?? 1,
    };
  }

  save(auth: OrgAuthContext, input: UpdateWorkspaceBrandingRequest): Promise<WorkspaceBranding> {
    const logoPng =
      typeof input.logoPng === 'string' ? normalizeLogo(input.logoPng) : input.logoPng;
    return this.uow.run(async (tx) => {
      const row = await this.repository.saveBranding(tx, auth.organizationId, input.version, {
        style: input.style,
        ...(logoPng !== undefined ? { logoPng } : {}),
      });
      if (!row) throw AppError.staleVersion();
      await this.audit.record(tx, {
        orgId: row.orgId,
        actorUserId: auth.userId,
        action: 'organization.branding.updated',
        entityType: 'organization_branding',
        entityId: row.orgId,
        correlationId: auth.requestId ?? null,
        after: { style: row.style, hasLogo: Boolean(row.logoPng), version: row.version },
      });
      return {
        organizationId: row.orgId,
        style: row.style,
        logoPng: row.logoPng,
        version: row.version,
      };
    });
  }
}
