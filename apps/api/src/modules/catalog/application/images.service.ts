import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import type { ProductImage } from '@erp/contracts';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import { AuditService } from '../../../core/platform/audit.service.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import {
  imageDimensions,
  ObjectStorageService,
  sniffImageType,
} from '../../../core/storage/object-storage.service.ts';
import { CatalogRepository } from '../infrastructure/catalog.repository.ts';
import { presentImage } from './presenters.ts';

const MAX_IMAGES_PER_PRODUCT = 20;
const MAX_BYTES = 5 * 1024 * 1024;
const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' } as const;

/**
 * Product media (spec §8.1 "media"): bytes live in object storage under a tenant-scoped key,
 * metadata in PostgreSQL. Content is served only through the authorized API, never by key.
 */
@Injectable()
export class ProductImagesService {
  private readonly logger = new Logger(ProductImagesService.name);

  constructor(
    private readonly uow: UnitOfWork,
    private readonly repository: CatalogRepository,
    private readonly storage: ObjectStorageService,
    private readonly audit: AuditService,
  ) {}

  async upload(
    auth: OrgAuthContext,
    productId: string,
    bytes: Buffer,
    declaredType: string | undefined,
    options: { altText?: string; primary?: boolean; variantId?: string },
  ): Promise<ProductImage> {
    if (!Buffer.isBuffer(bytes) || bytes.length === 0)
      throw AppError.unprocessable('IMAGE_REQUIRED', 'Upload a non-empty image.');
    if (bytes.length > MAX_BYTES)
      throw AppError.unprocessable('IMAGE_TOO_LARGE', 'Images may be at most 5 MB.');
    const type = sniffImageType(bytes);
    const declared = declaredType?.split(';')[0]?.trim().toLowerCase();
    if (!type || (declared && declared !== type)) {
      throw AppError.unprocessable(
        'IMAGE_TYPE_INVALID',
        'The file must be a PNG, JPEG or WebP image matching its content type.',
      );
    }
    const dims = imageDimensions(bytes, type);
    const product = await this.repository.getProduct(this.uow.db, auth.organizationId, productId);
    if (!product) throw AppError.notFound('Product');
    const key = `org/${auth.organizationId}/products/${productId}/${randomUUID()}.${EXT[type]}`;
    await this.storage.put(key, bytes);
    try {
      return await this.uow.run(async (tx) => {
        const locked = await this.repository.getProduct(tx, auth.organizationId, productId, true);
        if (!locked) throw AppError.notFound('Product');
        if (options.variantId) {
          const variant = await this.repository.getVariant(
            tx,
            auth.organizationId,
            options.variantId,
          );
          if (!variant || variant.productId !== productId) {
            throw AppError.unprocessable(
              'VARIANT_NOT_FOUND',
              'The variant does not belong to this product.',
            );
          }
        }
        const existing = await this.repository.images(tx, auth.organizationId, productId);
        if (existing.length >= MAX_IMAGES_PER_PRODUCT) {
          throw AppError.unprocessable(
            'TOO_MANY_IMAGES',
            `A product can have at most ${MAX_IMAGES_PER_PRODUCT} images.`,
          );
        }
        const primary = options.primary === true || existing.length === 0;
        if (primary) await this.repository.clearPrimary(tx, auth.organizationId, productId);
        const row = await this.repository.insertImage(tx, {
          orgId: auth.organizationId,
          productId,
          variantId: options.variantId ?? null,
          storageKey: key,
          contentType: type,
          byteSize: bytes.length,
          width: dims?.width ?? null,
          height: dims?.height ?? null,
          altText: options.altText?.trim() || null,
          isPrimary: primary,
          sortOrder: existing.length,
          createdBy: auth.userId,
        });
        await this.audit.record(tx, {
          orgId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'product_image.uploaded',
          entityType: 'product',
          entityId: productId,
          correlationId: auth.requestId ?? null,
          after: { imageId: row.id, contentType: type, byteSize: bytes.length, isPrimary: primary },
        });
        return presentImage(row);
      });
    } catch (error) {
      await this.storage
        .remove(key)
        .catch((e: unknown) => this.logger.warn(`orphan image cleanup failed: ${String(e)}`));
      throw error;
    }
  }

  update(
    auth: OrgAuthContext,
    id: string,
    input: { altText?: string | null; isPrimary?: boolean; sortOrder?: number },
  ): Promise<ProductImage> {
    return this.uow.run(async (tx) => {
      const image = await this.repository.getImage(tx, auth.organizationId, id);
      if (!image) throw AppError.notFound('Image');
      if (input.isPrimary === false && image.isPrimary) {
        throw AppError.unprocessable(
          'PRIMARY_IMAGE_REQUIRED',
          'Mark another image as primary instead.',
        );
      }
      if (input.isPrimary === true && !image.isPrimary)
        await this.repository.clearPrimary(tx, auth.organizationId, image.productId);
      const patch: Record<string, unknown> = {};
      if (input.altText !== undefined) patch.altText = input.altText?.trim() || null;
      if (input.isPrimary !== undefined) patch.isPrimary = input.isPrimary;
      if (input.sortOrder !== undefined) patch.sortOrder = input.sortOrder;
      const row = Object.keys(patch).length
        ? await this.repository.updateImage(tx, auth.organizationId, id, patch)
        : image;
      if (!row) throw AppError.notFound('Image');
      await this.audit.record(tx, {
        orgId: auth.organizationId,
        actorUserId: auth.userId,
        action: 'product_image.updated',
        entityType: 'product',
        entityId: image.productId,
        correlationId: auth.requestId ?? null,
        after: { imageId: id, ...patch },
      });
      return presentImage(row);
    });
  }

  async remove(auth: OrgAuthContext, id: string): Promise<void> {
    const key = await this.uow.run(async (tx) => {
      const image = await this.repository.getImage(tx, auth.organizationId, id);
      if (!image) throw AppError.notFound('Image');
      await this.repository.updateImage(tx, auth.organizationId, id, {
        status: 'REMOVED',
        isPrimary: false,
      });
      if (image.isPrimary) {
        const [next] = await this.repository.images(tx, auth.organizationId, image.productId);
        if (next)
          await this.repository.updateImage(tx, auth.organizationId, next.id, { isPrimary: true });
      }
      await this.audit.record(tx, {
        orgId: auth.organizationId,
        actorUserId: auth.userId,
        action: 'product_image.removed',
        entityType: 'product',
        entityId: image.productId,
        correlationId: auth.requestId ?? null,
        before: { imageId: id },
      });
      return image.storageKey;
    });
    await this.storage
      .remove(key)
      .catch((e: unknown) => this.logger.warn(`image byte removal failed: ${String(e)}`));
  }

  async content(auth: OrgAuthContext, id: string): Promise<{ bytes: Buffer; contentType: string }> {
    const image = await this.repository.getImage(this.uow.db, auth.organizationId, id);
    if (!image) throw AppError.notFound('Image');
    try {
      return { bytes: await this.storage.get(image.storageKey), contentType: image.contentType };
    } catch {
      throw AppError.notFound('Image');
    }
  }
}
