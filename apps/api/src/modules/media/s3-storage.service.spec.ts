import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
} from '@aws-sdk/client-s3';
import { S3StorageService, type S3Sender } from './storage.service';
import type { StorageConfig } from './storage-config';

type S3Config = Extract<StorageConfig, { provider: 's3' }>;

const baseConfig = (over: Partial<S3Config> = {}): S3Config => ({
  provider: 's3',
  endpoint: 'https://t3.storage.dev',
  region: 'auto',
  bucket: 'newshub-media',
  accessKeyId: 'tid_test-access-key',
  secretAccessKey: 'tsec_test-secret',
  delivery: 'public-url',
  publicBaseUrl: 'https://newshub-media.t3.tigrisbucket.io',
  ...over,
});

const VALID_KEY = 'ab/01234567-89ab-cdef-0123-456789abcdef.jpg';

function notFoundError(): Error {
  const error = new Error('Not Found');
  error.name = 'NotFound';
  return error;
}

/** Records every command and delegates the response to the given handler. */
function fakeSender(handler: (command: unknown) => unknown) {
  const sent: unknown[] = [];
  const sender: S3Sender = {
    send: async (command: unknown) => {
      sent.push(command);
      return handler(command);
    },
  };
  return { sender, sent };
}

describe('S3StorageService', () => {
  it('save() puts the object with its content type under a generated opaque key', async () => {
    const { sender, sent } = fakeSender(() => ({}));
    const storage = new S3StorageService(baseConfig(), sender);

    const key = await storage.save(Buffer.from('img'), 'jpg', 'image/jpeg');

    expect(key).toMatch(/^[0-9a-f]{2}\/[0-9a-f-]{36}\.jpg$/);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toBeInstanceOf(PutObjectCommand);
    expect((sent[0] as PutObjectCommand).input).toMatchObject({
      Bucket: 'newshub-media',
      Key: key,
      ContentType: 'image/jpeg',
    });
  });

  it('save() propagates provider errors', async () => {
    const { sender } = fakeSender(() => {
      throw new Error('provider down');
    });
    const storage = new S3StorageService(baseConfig(), sender);
    await expect(storage.save(Buffer.from('img'), 'jpg')).rejects.toThrow('provider down');
  });

  it('read() returns object bytes and null when the object is missing', async () => {
    const ok = fakeSender(() => ({
      Body: { transformToByteArray: async () => new Uint8Array([104, 105]) },
    }));
    const storage = new S3StorageService(baseConfig(), ok.sender);
    await expect(storage.read(VALID_KEY)).resolves.toEqual(Buffer.from('hi'));
    expect(ok.sent[0]).toBeInstanceOf(GetObjectCommand);

    const missing = fakeSender(() => {
      throw notFoundError();
    });
    const storageMissing = new S3StorageService(baseConfig(), missing.sender);
    await expect(storageMissing.read(VALID_KEY)).resolves.toBeNull();
  });

  it('read() rejects invalid keys without calling the provider', async () => {
    const { sender, sent } = fakeSender(() => ({}));
    const storage = new S3StorageService(baseConfig(), sender);
    await expect(storage.read('../../etc/passwd')).resolves.toBeNull();
    expect(sent).toHaveLength(0);
  });

  it('exists() heads the object and maps 404 to false', async () => {
    const ok = fakeSender(() => ({}));
    await expect(new S3StorageService(baseConfig(), ok.sender).exists(VALID_KEY)).resolves.toBe(true);
    expect(ok.sent[0]).toBeInstanceOf(HeadObjectCommand);

    const missing = fakeSender(() => {
      throw notFoundError();
    });
    await expect(new S3StorageService(baseConfig(), missing.sender).exists(VALID_KEY)).resolves.toBe(false);
  });

  it('deliver() in public-url mode redirects after confirming existence', async () => {
    const { sender } = fakeSender(() => ({}));
    const storage = new S3StorageService(baseConfig(), sender);
    await expect(storage.deliver(VALID_KEY)).resolves.toEqual({
      kind: 'redirect',
      url: `https://newshub-media.t3.tigrisbucket.io/${VALID_KEY}`,
    });
    expect(storage.publicUrl(VALID_KEY)).toBe(
      `https://newshub-media.t3.tigrisbucket.io/${VALID_KEY}`,
    );

    const missing = fakeSender(() => {
      throw notFoundError();
    });
    await expect(new S3StorageService(baseConfig(), missing.sender).deliver(VALID_KEY)).resolves.toBeNull();
  });

  it('deliver() in proxy mode returns the object bytes', async () => {
    const { sender } = fakeSender(() => ({
      Body: { transformToByteArray: async () => new Uint8Array([65]) },
    }));
    const storage = new S3StorageService(baseConfig({ delivery: 'proxy' }), sender);
    await expect(storage.deliver(VALID_KEY)).resolves.toEqual({
      kind: 'bytes',
      bytes: Buffer.from('A'),
    });
    expect(storage.publicUrl(VALID_KEY)).toBeNull();
  });

  it('remove() deletes by valid key and is a no-op for invalid keys', async () => {
    const { sender, sent } = fakeSender(() => ({}));
    const storage = new S3StorageService(baseConfig(), sender);
    await storage.remove(VALID_KEY);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toBeInstanceOf(DeleteObjectCommand);
    expect((sent[0] as DeleteObjectCommand).input).toMatchObject({
      Bucket: 'newshub-media',
      Key: VALID_KEY,
    });

    await storage.remove('../arbitrary/key.jpg');
    expect(sent).toHaveLength(1);
  });
});
