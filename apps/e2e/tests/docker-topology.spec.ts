import { expect, test } from '@playwright/test';
import { fetchApiToken } from '../fixtures/auth';

// Phase 3: proves the Docker topology itself (published origins, internal
// SSR is covered by the whole suite). Runs in Docker mode against
// compose.e2e.yaml; origins match the native harness ports by design.
const API = 'http://localhost:3211/api/v1';
const STOREFRONT = 'http://localhost:3210';

const RUN = Date.now().toString(36);

// 1x1 transparent PNG (same fixture as media.spec.ts).
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

test('docker topology: api ready, uploaded media optimizes through the storefront', async () => {
  // This spec proves the Docker topology (B-lite same-origin optimizer
  // path). In native mode there is no rewrite and no same-origin media
  // route, so it only runs against the compose.e2e.yaml stack.
  test.skip(process.env.E2E_DOCKER !== '1', 'Docker topology only runs in E2E_DOCKER=1 mode');
  const ready = await fetch(`${API}/health/ready`);
  expect(ready.ok).toBe(true);

  const token = await fetchApiToken();
  const form = new FormData();
  form.append('file', new Blob([PNG], { type: 'image/png' }), `e2e-topology-${RUN}.png`);
  const upload = await fetch(`${API}/media`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  expect(upload.ok).toBe(true);
  const media = (await upload.json()) as { id: string; url: string };

  // Cleanup status is captured, not asserted, inside `finally` so a
  // cleanup failure can never mask the primary assertion error (F-07).
  let cleanupStatus: number | null = null;
  try {
    // B-lite path: the optimizer fetches the same-origin media URL
    // (storefront origin -> /api/v1 rewrite -> api container) server-side.
    const optimized = await fetch(
      `${STOREFRONT}/_next/image?url=${encodeURIComponent(media.url)}&w=640&q=75`,
    );
    expect(optimized.ok).toBe(true);
    expect(optimized.headers.get('content-type') ?? '').toContain('image/');

    // And the raw same-origin media route serves the uploaded bytes.
    const raw = await fetch(`${STOREFRONT}/api/v1/media/${media.id}/content`);
    expect(raw.ok).toBe(true);
    expect((await raw.arrayBuffer()).byteLength).toBe(PNG.byteLength);
  } finally {
    // Free media: no cover references it, so the delete must succeed.
    try {
      const del = await fetch(`${API}/media/${media.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      cleanupStatus = del.status;
    } catch {
      cleanupStatus = 0;
    }
  }
  expect(cleanupStatus).toBe(204);
});
