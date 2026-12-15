import { mkdtempSync, readdirSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MediaService, MAX_FILE_BYTES } from './media.service';

// 1x1 transparent PNG.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64',
);

describe('MediaService (local provider, mocked repository/audit)', () => {
  let dir: string;
  let repo: Record<string, jest.Mock>;
  let db: Record<string, jest.Mock>;
  let audit: Record<string, jest.Mock>;
  let service: MediaService;
  const savedEnv = { ...process.env };

  function listFiles(root: string): string[] {
    const out: string[] = [];
    const walk = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name);
        if (e.isDirectory()) walk(p);
        else out.push(p);
      }
    };
    if (existsSync(root)) walk(root);
    return out;
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'nh-media-svc-'));
    delete process.env.STORAGE_PROVIDER;
    process.env.NODE_ENV = 'test';
    process.env.MEDIA_DIR = dir;

    repo = {
      create: jest.fn(async (data: Record<string, unknown>) => ({
        id: '11111111-1111-4111-8111-111111111111',
        ...data,
        originalFilename: data.originalFilename ?? null,
        bytes: data.bytes ?? null,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
      })),
      countReferences: jest.fn(async () => 0),
      findFullById: jest.fn(async () => null),
      deleteById: jest.fn(async () => undefined),
      list: jest.fn(async () => []),
      countAll: jest.fn(async () => 0),
    };
    db = {
      $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})),
    };
    audit = { record: jest.fn(async () => undefined) };

    service = new MediaService(repo as never, db as never, audit as never);
  });

  afterEach(() => {
    process.env = { ...savedEnv };
    rmSync(dir, { recursive: true, force: true });
  });

  const pngFile = (over: Record<string, unknown> = {}) => ({
    buffer: PNG,
    size: PNG.length,
    mimetype: 'image/png',
    originalname: 'cover.png',
    ...over,
  });

  it('uploads a valid image: persists object, row and audit; returns view', async () => {
    const view = await service.upload(pngFile(), 'user-1');
    expect(view.mime).toBe('image/png');
    expect(view.url).toContain(`/api/v1/media/${view.id}/content`);
    expect(listFiles(dir)).toHaveLength(1);
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ mime: 'image/png', width: 1, height: 1, createdById: 'user-1' }),
      expect.anything(),
    );
  });

  it('rejects oversize files before storing anything', async () => {
    await expect(
      service.upload(pngFile({ size: MAX_FILE_BYTES + 1 }), 'user-1'),
    ).rejects.toThrow(/5 MB limit/);
    expect(listFiles(dir)).toHaveLength(0);
    expect(repo.create).not.toHaveBeenCalled();
  });

  it('rejects non-images and MIME/format mismatches (parsed format wins)', async () => {
    await expect(
      service.upload(pngFile({ buffer: Buffer.from('not an image'), mimetype: 'image/png' }), 'u'),
    ).rejects.toThrow(/not a readable image/);
    await expect(service.upload(pngFile({ mimetype: 'image/jpeg' }), 'u')).rejects.toThrow(/Format not allowed/);
    expect(listFiles(dir)).toHaveLength(0);
  });

  it('compensates: removes the stored object when persistence fails (no orphan, no dangling row)', async () => {
    db.$transaction.mockRejectedValue(new Error('db down'));
    await expect(service.upload(pngFile(), 'user-1')).rejects.toThrow('db down');
    expect(listFiles(dir)).toHaveLength(0);
  });

  it('delete: referenced media is blocked with media_in_use', async () => {
    repo.findFullById.mockResolvedValue({ id: 'm1', storageKey: 'ab/12345678-1234-1234-1234-123456789012.jpg' });
    repo.countReferences.mockResolvedValue(1);
    await expect(service.remove('m1', 'user-1')).rejects.toThrow(/still referenced/);
    expect(repo.deleteById).not.toHaveBeenCalled();
  });

  it('delete ordering: DB row first — object survives when the transaction fails', async () => {
    // Seed a real object through a first upload.
    const view = await service.upload(pngFile(), 'user-1');
    const created = repo.create.mock.calls[0][0] as { storageKey: string };
    repo.findFullById.mockResolvedValue({ id: view.id, storageKey: created.storageKey });
    db.$transaction.mockRejectedValue(new Error('tx failed'));
    await expect(service.remove(view.id, 'user-1')).rejects.toThrow('tx failed');
    expect(listFiles(dir)).toHaveLength(1); // object intact: the row still references it
  });

  it('delete success: row and object both removed', async () => {
    const view = await service.upload(pngFile(), 'user-1');
    const created = repo.create.mock.calls[0][0] as { storageKey: string };
    repo.findFullById.mockResolvedValue({ id: view.id, storageKey: created.storageKey });
    await service.remove(view.id, 'user-1');
    expect(repo.deleteById).toHaveBeenCalled();
    expect(listFiles(dir)).toHaveLength(0);
  });

  it('readAsset: legacy storefront keys resolve to null (they never hit this route)', async () => {
    repo.findFullById.mockResolvedValue({ id: 'legacy-1', storageKey: '/images/news/politica/congreso.avif', mime: 'image/avif' });
    await expect(service.readAsset('legacy-1')).resolves.toBeNull();
  });

  it('readAsset: uploaded objects deliver a typed file', async () => {
    const view = await service.upload(pngFile(), 'user-1');
    const created = repo.create.mock.calls[0][0] as { storageKey: string };
    repo.findFullById.mockResolvedValue({ id: view.id, storageKey: created.storageKey, mime: 'image/png' });
    const asset = await service.readAsset(view.id);
    expect(asset?.mime).toBe('image/png');
    expect(asset?.delivery.kind).toBe('file');
  });
});
