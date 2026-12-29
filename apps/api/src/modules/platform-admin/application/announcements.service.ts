import { Injectable } from '@nestjs/common';
import type {
  ActiveAnnouncementList,
  Announcement,
  AnnouncementList,
  CreateAnnouncementRequest,
  UpdateAnnouncementRequest,
} from '@erp/contracts';
import type { PlatformAnnouncementRow } from '@erp/db';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import type { PageRequest } from '../../../core/http/pagination.ts';
import { AuditService } from '../../../core/platform/audit.service.ts';
import type { AuthContext } from '../../../core/security/auth-context.ts';
import { PlatformOperationsRepository } from '../infrastructure/platform-operations.repository.ts';

export function presentAnnouncement(row: PlatformAnnouncementRow, now = new Date()): Announcement {
  const status = !row.active
    ? 'INACTIVE'
    : row.startsAt > now
      ? 'SCHEDULED'
      : row.endsAt && row.endsAt <= now
        ? 'EXPIRED'
        : 'LIVE';
  return {
    id: row.id,
    title: row.title,
    message: row.message,
    severity: row.severity as Announcement['severity'],
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt?.toISOString() ?? null,
    active: row.active,
    status,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    version: row.version,
  };
}

function invalidWindow() {
  return AppError.unprocessable('INVALID_WINDOW', 'The end time must be after the start time.', [
    { field: 'body.endsAt', code: 'invalid', message: 'Must be after the start time.' },
  ]);
}

@Injectable()
export class AnnouncementsService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly repository: PlatformOperationsRepository,
    private readonly audit: AuditService,
  ) {}

  async list(page: PageRequest): Promise<AnnouncementList> {
    const { rows, total } = await this.repository.listAnnouncements(this.uow.db, page);
    const now = new Date();
    return { items: rows.map((row) => presentAnnouncement(row, now)), ...page, total };
  }

  async live(): Promise<ActiveAnnouncementList> {
    const rows = await this.repository.liveAnnouncements(this.uow.db);
    return {
      items: rows.map((row) => ({
        ...row,
        severity: row.severity as Announcement['severity'],
      })),
    };
  }

  create(auth: AuthContext, input: CreateAnnouncementRequest): Promise<Announcement> {
    const startsAt = input.startsAt ? new Date(input.startsAt) : null;
    const endsAt = input.endsAt ? new Date(input.endsAt) : null;
    if (endsAt && endsAt <= (startsAt ?? new Date())) throw invalidWindow();
    return this.uow.run(async (tx) => {
      const row = await this.repository.insertAnnouncement(tx, {
        title: input.title.trim(),
        message: input.message.trim(),
        severity: input.severity,
        startsAt,
        endsAt,
        createdByUserId: auth.userId,
      });
      const announcement = presentAnnouncement(row);
      await this.audit.record(tx, {
        orgId: null,
        actorUserId: auth.userId,
        action: 'platform.announcement_created',
        entityType: 'platform_announcement',
        entityId: announcement.id,
        correlationId: auth.requestId ?? null,
        after: { ...announcement },
      });
      return announcement;
    });
  }

  update(auth: AuthContext, id: string, input: UpdateAnnouncementRequest): Promise<Announcement> {
    return this.uow.run(async (tx) => {
      const current = await this.repository.getAnnouncement(tx, id, true);
      if (!current) throw AppError.notFound('Announcement');
      if (current.version !== input.version) throw AppError.staleVersion();
      const startsAt = input.startsAt ? new Date(input.startsAt) : current.startsAt;
      const endsAt =
        input.endsAt === undefined ? current.endsAt : input.endsAt && new Date(input.endsAt);
      if (endsAt && endsAt <= startsAt) throw invalidWindow();
      const row = await this.repository.updateAnnouncement(tx, id, {
        ...(input.title !== undefined ? { title: input.title.trim() } : {}),
        ...(input.message !== undefined ? { message: input.message.trim() } : {}),
        ...(input.severity !== undefined ? { severity: input.severity } : {}),
        ...(input.startsAt !== undefined ? { startsAt } : {}),
        ...(input.endsAt !== undefined ? { endsAt: endsAt || null } : {}),
        ...(input.active !== undefined ? { active: input.active } : {}),
      });
      const announcement = presentAnnouncement(row);
      await this.audit.record(tx, {
        orgId: null,
        actorUserId: auth.userId,
        action: 'platform.announcement_updated',
        entityType: 'platform_announcement',
        entityId: id,
        correlationId: auth.requestId ?? null,
        before: { ...presentAnnouncement(current) },
        after: { ...announcement },
      });
      return announcement;
    });
  }
}
