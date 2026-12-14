import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalStorageService } from './storage.service';

describe('LocalStorageService', () => {
  let dir: string;
  let storage: LocalStorageService;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'nh-storage-'));
    storage = new LocalStorageService(dir);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('round-trips bytes under an opaque key', async () => {
    const key = await storage.save(Buffer.from('bytes'), 'jpg');
    expect(key).toMatch(/^[0-9a-f]{2}\/[0-9a-f-]{36}\.jpg$/);
    await expect(storage.read(key)).resolves.toEqual(Buffer.from('bytes'));
    await storage.remove(key);
    await expect(storage.read(key)).resolves.toBeNull();
  });

  it('rejects traversal and malformed keys', async () => {
    await expect(storage.read('../../etc/passwd')).resolves.toBeNull();
    await expect(storage.read('/images/news/politica/congreso.avif')).resolves.toBeNull();
    await expect(storage.read('not-a-key')).resolves.toBeNull();
    expect(() => storage.absolutePath('../escape.jpg')).toThrow();
    await expect(storage.deliver('../../etc/passwd')).resolves.toBeNull();
    await expect(storage.exists('../escape.jpg')).resolves.toBe(false);
  });

  it('delivers existing objects as files and never as public URLs', async () => {
    const key = await storage.save(Buffer.from('bytes'), 'png', 'image/png');
    await expect(storage.exists(key)).resolves.toBe(true);
    const delivery = await storage.deliver(key);
    expect(delivery?.kind).toBe('file');
    if (delivery?.kind === 'file') {
      expect(delivery.absolutePath).toContain(key.split('/')[1]);
    }
    expect(storage.publicUrl(key)).toBeNull();
    await expect(storage.deliver('ab/00000000-0000-0000-0000-000000000000.jpg')).resolves.toBeNull();
  });

  it('remove is idempotent for missing and invalid keys', async () => {
    await expect(storage.remove('ab/00000000-0000-0000-0000-000000000000.jpg')).resolves.toBeUndefined();
    await expect(storage.remove('../escape.jpg')).resolves.toBeUndefined();
  });
});
