import { MediaService } from './media.service';

// 1x1 transparent PNG.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64',
);

/**
 * Full MediaService flow against a simulated S3 transport: the real
 * S3StorageService + signer run, with global fetch stubbed by an
 * in-memory object map. This proves service-level wiring and
 * compensation; it does NOT prove a real Tigris bucket works.
 */
describe('MediaService with S3 provider (simulated transport)', () => {
  const savedEnv = { ...process.env };
  const realFetch = globalThis.fetch;
  let objects: Map<string, Buffer>;
  let repo: Record<string, jest.Mock>;
  let db: Record<string, jest.Mock>;
  let audit: Record<string, jest.Mock>;
  let service: MediaService;
  let putStatus = 200;

  beforeEach(() => {
    objects = new Map();
    putStatus = 200;
    process.env.NODE_ENV = 'test';
    process.env.STORAGE_PROVIDER = 's3';
    process.env.S3_ENDPOINT = 'https://t3.storage.dev';
    process.env.S3_BUCKET = 'newshub-media-test';
    process.env.S3_ACCESS_KEY_ID = 'test-access-key';
    process.env.S3_SECRET_ACCESS_KEY = 'test-secret-key';
    delete process.env.MEDIA_DIR;

    globalThis.fetch = jest.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (method === 'PUT') {
        if (putStatus !== 200) return new Response(null, { status: putStatus });
        objects.set(url, Buffer.from(init?.body as Buffer));
        return new Response(null, { status: 200 });
      }
      if (method === 'GET') {
        const buf = objects.get(url);
        return buf ? new Response(buf, { status: 200 }) : new Response(null, { status: 404 });
      }
      if (method === 'DELETE') {
        objects.delete(url);
        return new Response(null, { status: 204 });
      }
      return new Response(null, { status: 405 });
    }) as typeof fetch;

    repo = {
      create: jest.fn(async (data: Record<string, unknown>) => ({
        id: '22222222-2222-4222-8222-222222222222',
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
    db = { $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) };
    audit = { record: jest.fn(async () => undefined) };

    service = new MediaService(repo as never, db as never, audit as never);
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    process.env = { ...savedEnv };
  });

  const pngFile = () => ({ buffer: PNG, size: PNG.length, mimetype: 'image/png', originalname: 'cover.png' });

  it('uploads to the object store and reads the bytes back through the service', async () => {
    const view = await service.upload(pngFile(), 'user-1');
    expect(view.url).toContain('/api/v1/media/22222222-2222-4222-8222-222222222222/content');
    expect(objects.size).toBe(1);
    const [url] = [...objects.keys()];
    expect(url).toMatch(/^https:\/\/newshub-media-test\.t3\.storage\.dev\/[0-9a-f]{2}\/[0-9a-f-]{36}\.png$/);

    const created = repo.create.mock.calls[0][0] as { storageKey: string };
    repo.findFullById.mockResolvedValue({ id: view.id, storageKey: created.storageKey, mime: 'image/png' });
    const asset = await service.readAsset(view.id);
    expect(asset?.delivery).toEqual({ kind: 'bytes', bytes: PNG });
  });

  it('compensates on DB failure: the stored object is deleted again', async () => {
    db.$transaction.mockRejectedValue(new Error('db down'));
    await expect(service.upload(pngFile(), 'user-1')).rejects.toThrow('db down');
    expect(objects.size).toBe(0);
  });

  it('surfaces the object key when the PUT outcome is ambiguous', async () => {
    putStatus = 500;
    await expect(service.upload(pngFile(), 'user-1')).rejects.toThrow(
      /PUT failed with status 500; object key may exist: [0-9a-f]{2}\/[0-9a-f-]{36}\.png/,
    );
    expect(objects.size).toBe(0);
    expect(repo.create).not.toHaveBeenCalled();
  });

  it('delete removes the object after the row transaction', async () => {
    const view = await service.upload(pngFile(), 'user-1');
    const created = repo.create.mock.calls[0][0] as { storageKey: string };
    repo.findFullById.mockResolvedValue({ id: view.id, storageKey: created.storageKey });
    await service.remove(view.id, 'user-1');
    expect(repo.deleteById).toHaveBeenCalled();
    expect(objects.size).toBe(0);
  });
});
