import {
  S3StorageService,
  computeSigv4Authorization,
  createFetchS3Sender,
  type S3Sender,
} from './s3-storage.service';
import type { StorageConfig } from './storage-config';

type S3Config = Extract<StorageConfig, { provider: 's3' }>;

const config: S3Config = {
  provider: 's3',
  endpoint: 'https://t3.storage.dev',
  region: 'auto',
  bucket: 'newshub-media-test',
  accessKeyId: 'AKIDEXAMPLE',
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
  timeoutMs: 15_000,
};

function senderReturning(status: number, body: Buffer | null = null): jest.MockedFunction<S3Sender> {
  return jest.fn(async () => ({ status, body })) as unknown as jest.MockedFunction<S3Sender>;
}

describe('computeSigv4Authorization (official AWS test vector)', () => {
  it('matches the documented iam ListUsers signature', () => {
    const emptyHash = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
    const headers = {
      'content-type': 'application/x-www-form-urlencoded; charset=utf-8',
      host: 'iam.amazonaws.com',
      'x-amz-date': '20150830T123600Z',
    };
    const authorization = computeSigv4Authorization({
      method: 'GET',
      canonicalUri: '/',
      canonicalQuerystring: 'Action=ListUsers&Version=2010-05-08',
      headers,
      signedHeaders: ['content-type', 'host', 'x-amz-date'],
      payloadHash: emptyHash,
      accessKeyId: 'AKIDEXAMPLE',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
      region: 'us-east-1',
      service: 'iam',
      amzDate: '20150830T123600Z',
    });
    expect(authorization).toContain(
      'Credential=AKIDEXAMPLE/20150830/us-east-1/iam/aws4_request',
    );
    expect(authorization).toContain(
      'Signature=5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7',
    );
  });

  it('matches the documented S3 GET-object signature (path canonicalization)', () => {
    // AWS SigV4 S3 example: GET https://examplebucket.s3.amazonaws.com/test.txt
    // with Range bytes=0-9 on 20130524T000000Z.
    const emptyHash = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
    const headers = {
      host: 'examplebucket.s3.amazonaws.com',
      range: 'bytes=0-9',
      'x-amz-content-sha256': emptyHash,
      'x-amz-date': '20130524T000000Z',
    };
    const authorization = computeSigv4Authorization({
      method: 'GET',
      canonicalUri: '/test.txt',
      canonicalQuerystring: '',
      headers,
      signedHeaders: ['host', 'range', 'x-amz-content-sha256', 'x-amz-date'],
      payloadHash: emptyHash,
      accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      region: 'us-east-1',
      service: 's3',
      amzDate: '20130524T000000Z',
    });
    expect(authorization).toContain(
      'Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request',
    );
    expect(authorization).toContain(
      'Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41',
    );
  });
});

describe('S3StorageService (mocked sender — no real bucket)', () => {
  it('PUTs under an opaque key with signed headers and returns the key', async () => {
    const sender = senderReturning(200);
    const storage = new S3StorageService(config, sender);
    const key = await storage.save(Buffer.from('bytes'), 'jpg', 'image/jpeg');
    expect(key).toMatch(/^[0-9a-f]{2}\/[0-9a-f-]{36}\.jpg$/);
    const req = sender.mock.calls[0][0];
    expect(req.method).toBe('PUT');
    expect(req.url).toBe(`https://newshub-media-test.t3.storage.dev/${key}`);
    expect(req.headers['content-type']).toBe('image/jpeg');
    expect(req.headers.authorization).toContain('Credential=AKIDEXAMPLE/');
    expect(req.headers.authorization).toContain('/auto/s3/aws4_request');
    expect(req.headers['x-amz-content-sha256']).toHaveLength(64);
  });

  it('propagates provider failures on PUT', async () => {
    const storage = new S3StorageService(config, senderReturning(500));
    await expect(storage.save(Buffer.from('x'), 'jpg')).rejects.toThrow(/PUT failed with status 500/);
  });

  it('delivers bytes on GET and null on 404', async () => {
    const key = 'ab/12345678-1234-1234-1234-123456789012.jpg';
    const ok = new S3StorageService(config, senderReturning(200, Buffer.from('img')));
    await expect(ok.deliver(key)).resolves.toEqual({ kind: 'bytes', bytes: Buffer.from('img') });
    await expect(ok.read(key)).resolves.toEqual(Buffer.from('img'));

    const missing = new S3StorageService(config, senderReturning(404));
    await expect(missing.deliver(key)).resolves.toBeNull();
    await expect(missing.read(key)).resolves.toBeNull();
    await expect(missing.exists(key)).resolves.toBe(false);
  });

  it('checks existence with HEAD', async () => {
    const key = 'ab/12345678-1234-1234-1234-123456789012.jpg';
    const sender = senderReturning(200);
    const storage = new S3StorageService(config, sender);
    await expect(storage.exists(key)).resolves.toBe(true);
    expect(sender.mock.calls[0][0].method).toBe('HEAD');
  });

  it('DELETEs idempotently (404 is success) and ignores invalid keys', async () => {
    const sender = senderReturning(404);
    const storage = new S3StorageService(config, sender);
    await expect(storage.remove('ab/12345678-1234-1234-1234-123456789012.jpg')).resolves.toBeUndefined();
    const callsBefore = sender.mock.calls.length;
    await expect(storage.remove('../../etc/passwd')).resolves.toBeUndefined();
    await expect(storage.remove('/images/news/politica/congreso.avif')).resolves.toBeUndefined();
    expect(sender.mock.calls.length).toBe(callsBefore);
  });

  it('never calls the provider for malformed or legacy keys', async () => {
    const sender = senderReturning(200, Buffer.from('x'));
    const storage = new S3StorageService(config, sender);
    await expect(storage.deliver('../escape.jpg')).resolves.toBeNull();
    await expect(storage.deliver('/images/news/x.jpg')).resolves.toBeNull();
    await expect(storage.exists('not-a-key')).resolves.toBe(false);
    expect(sender).not.toHaveBeenCalled();
  });

  it('wraps transport failures without leaking request details, but surfaces the ambiguous PUT key', async () => {
    const sender: S3Sender = jest.fn(async () => {
      throw new Error('connect failed https://secret-bucket.t3.storage.dev/key AKIDEXAMPLE');
    });
    const storage = new S3StorageService(config, sender);
    let message = '';
    try {
      await storage.save(Buffer.from('x'), 'jpg');
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    expect(message).toMatch(/S3 PUT failed \(network error\); object key may exist: [0-9a-f]{2}\/[0-9a-f-]{36}\.jpg/);
    expect(message).not.toContain('secret-bucket');
    expect(message).not.toContain('connect failed');
  });

  it('includes the object key on definitive PUT failures too', async () => {
    const storage = new S3StorageService(config, senderReturning(403));
    await expect(storage.save(Buffer.from('x'), 'jpg')).rejects.toThrow(
      /PUT failed with status 403; object key may exist: [0-9a-f]{2}\//,
    );
  });

  it('treats a 200 GET without body as a broken response, not an empty image', async () => {
    const key = 'ab/12345678-1234-1234-1234-123456789012.jpg';
    const storage = new S3StorageService(config, senderReturning(200, null));
    await expect(storage.deliver(key)).rejects.toThrow(/empty body/);
  });

  it('propagates provider errors on GET/DELETE instead of masking them as missing', async () => {
    const key = 'ab/12345678-1234-1234-1234-123456789012.jpg';
    const getStorage = new S3StorageService(config, senderReturning(403));
    await expect(getStorage.deliver(key)).rejects.toThrow(/GET failed with status 403/);
    const delStorage = new S3StorageService(config, senderReturning(500));
    await expect(delStorage.remove(key)).rejects.toThrow(/DELETE failed with status 500/);
  });

  it('uses path-style URLs for bucket names containing dots', async () => {
    const sender = senderReturning(200);
    const dotted: S3Config = { ...config, bucket: 'my.bucket' };
    const storage = new S3StorageService(dotted, sender);
    const key = await storage.save(Buffer.from('x'), 'png');
    expect(sender.mock.calls[0][0].url).toBe(`https://t3.storage.dev/my.bucket/${key}`);
  });
});

describe('createFetchS3Sender (transport: timeout + body handling)', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it('aborts a hung request after the configured timeout', async () => {
    globalThis.fetch = jest.fn(async (_url: unknown, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      });
    }) as typeof fetch;
    const sender = createFetchS3Sender(20);
    await expect(
      sender({ url: 'https://example.invalid/x', method: 'PUT', headers: {}, body: Buffer.from('x') }),
    ).rejects.toThrow(/aborted/);
  });

  it('cancels non-GET response bodies instead of leaving them unread', async () => {
    const cancel = jest.fn(async () => undefined);
    globalThis.fetch = jest.fn(async () => ({
      status: 500,
      body: { cancel },
      arrayBuffer: async () => new ArrayBuffer(0),
    })) as unknown as typeof fetch;
    const sender = createFetchS3Sender(1_000);
    const res = await sender({ url: 'https://example.invalid/x', method: 'DELETE', headers: {} });
    expect(res.status).toBe(500);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('reads GET success bodies as bytes', async () => {
    globalThis.fetch = jest.fn(async () => new Response(Buffer.from('img-bytes'), { status: 200 })) as typeof fetch;
    const sender = createFetchS3Sender(1_000);
    const res = await sender({ url: 'https://example.invalid/x', method: 'GET', headers: {} });
    expect(res.status).toBe(200);
    expect(res.body?.toString()).toBe('img-bytes');
  });
});
