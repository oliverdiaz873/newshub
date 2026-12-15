import { ConflictException, Inject, Injectable, Logger, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import sharp from 'sharp';
import { MediaRepository } from './media.repository';
import { createStorageService, type MediaStorage, type StorageDelivery } from './storage.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../history/audit.service';
import { coverUrl } from './cover-url';
import { buildMeta, normalizePagination } from '../../common/pagination';

export const MAX_FILE_BYTES = 5 * 1024 * 1024;
/** Max persisted display length for client-provided filenames. */
const MAX_FILENAME_CHARS = 255;
const FORMAT_TO_MIME: Record<string, string> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  avif: 'image/avif',
};
const MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/avif': 'avif',
};

export interface MediaView {
  id: string;
  url: string;
  mime: string;
  width: number | null;
  height: number | null;
  originalFilename: string | null;
  bytes: number | null;
  createdAt: string;
}

/**
 * Display-only filename metadata. The client-provided name is never a
 * storage key, path, identifier, or access mechanism: directory parts are
 * stripped, length is capped, and empty results become NULL (same as
 * historical assets that predate this field).
 */
function sanitizeFilename(name: string): string | null {
  const base = name.split(/[\\/]/).pop()?.trim() ?? '';
  if (!base) return null;
  return base.slice(0, MAX_FILENAME_CHARS);
}

@Injectable()
export class MediaService {
  // Provider selected by configuration at boot (local filesystem in
  // development; S3-compatible object storage in production).
  // Evaluating it here means an incomplete S3 configuration fails API
  // startup instead of degrading to ephemeral disk.
  private readonly storage: MediaStorage = createStorageService();
  private readonly logger = new Logger(MediaService.name);

  constructor(
    @Inject(MediaRepository) private readonly media: MediaRepository,
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  shape(row: { id: string; storageKey: string; mime: string; width: number | null; height: number | null; originalFilename: string | null; bytes: number | null; createdAt: Date }): MediaView {
    return {
      id: row.id,
      url: coverUrl({ id: row.id, storageKey: row.storageKey }),
      mime: row.mime,
      width: row.width,
      height: row.height,
      originalFilename: row.originalFilename,
      bytes: row.bytes,
      createdAt: row.createdAt.toISOString(),
    };
  }

  async list(query: { page?: number; limit?: number; q?: string }) {
    const { page, limit } = normalizePagination(query.page, query.limit);
    // Empty/whitespace q means "no search" (same as omitting it).
    const q = query.q?.trim() ? query.q.trim() : undefined;
    const total = await this.media.countAll(q);
    const rows = await this.media.list((page - 1) * limit, limit, q);
    return { data: rows.map((row) => this.shape(row)), meta: buildMeta(page, limit, total) };
  }

  async upload(file: { buffer: Buffer; size: number; mimetype: string; originalname: string }, userId: string): Promise<MediaView> {
    if (!file?.buffer?.length) {
      throw new UnprocessableEntityException('File is required.');
    }
    if (file.size > MAX_FILE_BYTES) {
      throw new UnprocessableEntityException('File exceeds the 5 MB limit.');
    }
    let meta: { format?: string; width?: number; height?: number };
    try {
      meta = await sharp(file.buffer).metadata();
    } catch {
      throw new UnprocessableEntityException('File is not a readable image.');
    }
    const mime = meta.format ? FORMAT_TO_MIME[meta.format] : undefined;
    const ext = mime ? MIME_TO_EXT[mime] : undefined;
    // Real parsed format must match the declared MIME; extension is never trusted.
    if (!mime || !ext || mime !== file.mimetype) {
      throw new UnprocessableEntityException('Format not allowed. Use JPEG, PNG, WebP or AVIF.');
    }
    let key: string;
    try {
      key = await this.storage.save(file.buffer, ext, mime);
    } catch (err) {
      // For object storage the error carries the object key when the
      // PUT outcome is ambiguous (object may exist without a DB row);
      // log it so the object can be located/removed operationally.
      this.logger.warn(
        `media.upload storage save failed: ${err instanceof Error ? err.message : err}`,
      );
      throw err;
    }
    try {
      const row = await this.db.$transaction(async (tx) => {
        const created = await this.media.create({
          storageKey: key,
          mime,
          width: meta.width ?? null,
          height: meta.height ?? null,
          originalFilename: sanitizeFilename(file.originalname),
          bytes: file.size,
          createdById: userId,
        }, tx);
        await this.audit.record({
          action: 'media.upload',
          entityType: 'media',
          entityId: created.id,
          actorId: userId,
          metadata: { mime, width: meta.width ?? null, height: meta.height ?? null },
        }, tx);
        return created;
      });
      return this.shape(row);
    } catch (err) {
      // Compensation: the row was not persisted, so the just-stored
      // object must not survive it. A failed compensation leaves a
      // harmless orphan object (logged), never a dangling reference;
      // the original error still propagates.
      try {
        await this.storage.remove(key);
      } catch (cleanupErr) {
        this.logger.warn(
          `media.upload compensation failed for ${key} (orphan left): ${cleanupErr instanceof Error ? cleanupErr.message : cleanupErr}`,
        );
      }
      throw err;
    }
  }
  async remove(id: string, userId?: string) {
    const row = await this.media.findFullById(id);
    if (!row) throw new NotFoundException('Media asset not found.');
    if ((await this.media.countReferences(id)) > 0) {
      try {
        await this.audit.record({
          action: 'media.delete_blocked',
          entityType: 'media',
          entityId: id,
          actorId: userId,
          metadata: { code: 'media_in_use' },
        });
      } catch (err) {
        this.logger.warn(`delete_blocked audit dropped for ${id}: ${err instanceof Error ? err.message : err}`);
      }
      throw new ConflictException({
        code: 'media_in_use',
        error: 'Conflict',
        message: 'Media asset is still referenced by content.',
      });
    }
    // Delete the DB row first (in transaction with its audit), then the
    // object: if the transaction fails, the stored object must survive
    // because the row still references it. If the object delete then
    // fails, the row is already gone and the result is a harmless,
    // retryable orphan object — never a dangling reference. (There is
    // no distributed transaction between PostgreSQL and S3; this
    // ordering is the compensation boundary.)
    await this.db.$transaction(async (tx) => {
      await this.media.deleteById(id, tx);
      await this.audit.record({ action: 'media.delete', entityType: 'media', entityId: id, actorId: userId }, tx);
    });
    try {
      await this.storage.remove(row.storageKey);
    } catch (err) {
      this.logger.warn(
        `media.delete object removal failed for ${id} (orphan left): ${err instanceof Error ? err.message : err}`,
      );
    }
  }

  /**
   * Delivery for the public content route, provider-agnostic (typed
   * union — never a filesystem path for a remote object). Null when
   * the row is missing or the object does not exist in the active
   * provider (e.g. legacy storefront paths, which keep their own URLs
   * and never hit this route). Provider outages propagate as errors.
   */
  async readAsset(id: string): Promise<{ mime: string; delivery: StorageDelivery } | null> {
    const row = await this.media.findFullById(id);
    if (!row) return null;
    const delivery = await this.storage.deliver(row.storageKey);
    return delivery ? { mime: row.mime, delivery } : null;
  }
}
