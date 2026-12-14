import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { MediaService } from './media.service';
import type { MediaStorage } from './storage.service';

const KEY = 'ab/01234567-89ab-cdef-0123-456789abcdef.jpg';

function fakeStorage(over: Partial<MediaStorage> = {}): MediaStorage {
  return {
    save: jest.fn(async () => KEY),
    read: jest.fn(async () => Buffer.from('bytes')),
    exists: jest.fn(async () => true),
    remove: jest.fn(async () => undefined),
    deliver: jest.fn(async () => ({ kind: 'redirect', url: 'https://bucket.example/x' }) as const),
    publicUrl: jest.fn(() => null),
    ...over,
  };
}

describe('MediaService storage behavior (Fase 3)', () => {
  let dir: string;
  let savedEnv: Record<string, string | undefined>;

  beforeAll(() => {
    savedEnv = {
      MEDIA_DIR: process.env.MEDIA_DIR,
      STORAGE_PROVIDER: process.env.STORAGE_PROVIDER,
    };
    dir = mkdtempSync(join(tmpdir(), 'nh-media-svc-'));
    process.env.MEDIA_DIR = dir;
    process.env.STORAGE_PROVIDER = 'local';
  });

  afterAll(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(dir, { recursive: true, force: true });
  });

  function makeService(deps: {
    media?: Record<string, jest.Mock>;
    db?: Record<string, jest.Mock>;
    audit?: Record<string, jest.Mock>;
    storage?: MediaStorage;
  }) {
    const media = deps.media ?? {
      create: jest.fn(async (data: Record<string, unknown>) => ({
        id: 'm1',
        storageKey: data.storageKey,
        mime: data.mime,
        width: data.width,
        height: data.height,
        originalFilename: data.originalFilename,
        bytes: data.bytes,
        createdAt: new Date(),
      })),
      findFullById: jest.fn(async () => ({
        id: 'm1',
        storageKey: KEY,
        mime: 'image/jpeg',
        width: 2,
        height: 2,
        originalFilename: 'x.jpg',
        bytes: 10,
        createdAt: new Date(),
      })),
      countReferences: jest.fn(async () => 0),
      deleteById: jest.fn(async () => undefined),
    };
    const db = deps.db ?? { $transaction: jest.fn(async (fn: (tx: unknown) => unknown) => fn({})) };
    const audit = deps.audit ?? { record: jest.fn(async () => undefined) };
    const service = new MediaService(media as never, db as never, audit as never);
    if (deps.storage) {
      (service as unknown as { storage: MediaStorage }).storage = deps.storage;
    }
    return { service, media, db, audit };
  }

  it('upload saves with the validated MIME and persists the returned key', async () => {
    const storage = fakeStorage();
    const { service, media } = makeService({ storage });
    const buffer = await sharp({
      create: { width: 2, height: 2, channels: 3, background: { r: 255, g: 255, b: 255 } },
    })
      .jpeg()
      .toBuffer();

    const view = await service.upload(
      { buffer, size: buffer.length, mimetype: 'image/jpeg', originalname: 'photo.jpg' },
      'user-1',
    );

    expect(storage.save).toHaveBeenCalledWith(buffer, 'jpg', 'image/jpeg');
    expect(media.create).toHaveBeenCalledWith(
      expect.objectContaining({ storageKey: KEY, mime: 'image/jpeg' }),
      expect.anything(),
    );
    expect(view.id).toBe('m1');
  });

  it('upload compensates by removing the stored object when persistence fails', async () => {
    const storage = fakeStorage();
    const { service } = makeService({
      storage,
      media: {
        create: jest.fn(async () => {
          throw new Error('db write failed');
        }),
      },
    });
    const buffer = await sharp({
      create: { width: 2, height: 2, channels: 3, background: { r: 255, g: 255, b: 255 } },
    })
      .jpeg()
      .toBuffer();

    await expect(
      service.upload({ buffer, size: buffer.length, mimetype: 'image/jpeg', originalname: 'p.jpg' }, 'user-1'),
    ).rejects.toThrow('db write failed');
    expect(storage.remove).toHaveBeenCalledWith(KEY);
  });

  it('delete removes the DB row (with audit) BEFORE the stored object', async () => {
    const order: string[] = [];
    const storage = fakeStorage({
      remove: jest.fn(async () => {
        order.push('object');
      }),
    });
    const { service } = makeService({
      storage,
      db: {
        $transaction: jest.fn(async (fn: (tx: unknown) => unknown) => {
          const result = await fn({});
          order.push('tx');
          return result;
        }),
      },
    });

    await service.remove('m1', 'user-1');
    expect(order).toEqual(['tx', 'object']);
    expect(storage.remove).toHaveBeenCalledWith(KEY);
  });

  it('delete still succeeds (leaving a harmless orphan) when object removal fails', async () => {
    const storage = fakeStorage({
      remove: jest.fn(async () => {
        throw new Error('provider down');
      }),
    });
    const { service, media } = makeService({ storage });
    await expect(service.remove('m1', 'user-1')).resolves.toBeUndefined();
    expect(media.deleteById).toHaveBeenCalled();
  });

  it('readAsset returns the typed delivery and null for missing rows/objects', async () => {
    const storage = fakeStorage();
    const { service } = makeService({ storage });
    await expect(service.readAsset('m1')).resolves.toEqual({
      mime: 'image/jpeg',
      delivery: { kind: 'redirect', url: 'https://bucket.example/x' },
    });

    const missingObject = makeService({
      storage: fakeStorage({ deliver: jest.fn(async () => null) }),
    });
    await expect(missingObject.service.readAsset('m1')).resolves.toBeNull();
  });
});
