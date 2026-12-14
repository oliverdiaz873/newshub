import { createHash } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { fetchApiToken } from '../fixtures/auth';

// Fase 8 (Tigris integration): proves the full media flow against the real
// bucket when the E2E API boots with STORAGE_PROVIDER=s3 (see
// playwright.config.ts passthrough). Upload via API -> article with cover ->
// publish -> Storefront renders the cover served by the API proxy route ->
// cleanup deletes article + media. Remote-object existence/bytes are
// additionally verified outside Playwright (SDK probe) in the Fase 8 runbook.
// Skipped in the default local-storage mode so the historical suite is intact.

const RUN = Date.now().toString(36);
// 1x1 transparent PNG (same fixture as media.spec.ts).
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const API = 'http://localhost:3211/api/v1';
const STOREFRONT = 'http://localhost:3210';

test.skip(
  process.env.STORAGE_PROVIDER !== 's3',
  'requires STORAGE_PROVIDER=s3 in the launching process env (Fase 8 Tigris mode)',
);

test('tigris upload flows to a published storefront cover via the API proxy', async ({ page }) => {
  const token = await fetchApiToken();
  const auth = { Authorization: `Bearer ${token}` };
  let mediaId: string | undefined;
  let articleId: string | undefined;
  const slug = `f8-cover-${RUN}`;

  try {
    // 1) Upload through the API (goes to the real bucket in s3 mode).
    const form = new FormData();
    form.append('file', new Blob([PNG], { type: 'image/png' }), `f8-${RUN}.png`);
    const uploadRes = await fetch(`${API}/media`, { method: 'POST', headers: auth, body: form });
    expect(uploadRes.ok, `media upload failed: ${uploadRes.status}`).toBe(true);
    const media = (await uploadRes.json()) as { id: string; url: string; mime: string };
    mediaId = media.id;
    expect(media.mime).toBe('image/png');
    // Proxy mode: the cover URL is the API content route, never a bucket URL.
    expect(media.url).toContain(`/api/v1/media/${mediaId}/content`);

    // 2) The proxy route serves the exact bytes with immutable caching.
    const contentRes = await fetch(`${API}/media/${mediaId}/content`);
    expect(contentRes.ok).toBe(true);
    expect(contentRes.headers.get('content-type')).toContain('image/png');
    expect(contentRes.headers.get('cache-control') ?? '').toContain('immutable');
    const served = Buffer.from(await contentRes.arrayBuffer());
    expect(createHash('sha256').update(served).digest('hex')).toBe(
      createHash('sha256').update(PNG).digest('hex'),
    );

    // 3) Draft article with that cover -> review (PATCH) -> publish.
    const catsRes = await fetch(`${API}/categories?locale=es`, { headers: auth });
    expect(catsRes.ok).toBe(true);
    const cats = (await catsRes.json()) as { data: Array<{ id: string; slug: string }> };
    const category = cats.data[0];
    expect(category, 'seeded categories must exist').toBeTruthy();

    const createRes = await fetch(`${API}/articles`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        categoryId: category.id,
        coverMediaId: mediaId,
        translations: [
          {
            locale: 'es',
            slug,
            title: `F8 Portada ${RUN}`,
            summary: 'Resumen suficientemente largo para la validacion.',
            content: ['Cuerpo con portada desde Tigris.'],
          },
        ],
      }),
    });
    expect(createRes.ok, `article create failed: ${createRes.status}`).toBe(true);
    const article = (await createRes.json()) as { id: string };
    articleId = article.id;

    const reviewRes = await fetch(`${API}/articles/${articleId}`, {
      method: 'PATCH',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'review' }),
    });
    expect(reviewRes.ok, `submit-to-review failed: ${reviewRes.status}`).toBe(true);
    const publishRes = await fetch(`${API}/articles/${articleId}/publish`, {
      method: 'POST',
      headers: auth,
    });
    expect(publishRes.ok, `publish failed: ${publishRes.status}`).toBe(true);

    // 4) The public API now resolves the cover through the proxy route…
    await expect(async () => {
      const res = await fetch(`${API}/articles/${slug}?locale=es`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { cover?: { url: string } | null };
      expect(body.cover?.url).toContain(`/api/v1/media/${mediaId}/content`);
    }).toPass({ timeout: 30_000 });

    // …and the Storefront renders it through next/image. Assert by alt
    // (next/image rewrites src to the optimizer URL, which no longer contains
    // the literal proxy path — the alt text is the article title) plus the
    // optimizer network response: the storefront server must fetch the cover
    // from the API proxy route and serve it back as an optimized image.
    // (naturalWidth is unreliable for a 1x1 transparent PNG fixture.)
    const optimizerResponse = page.waitForResponse(
      (res) => {
        try {
          return decodeURIComponent(res.url()).includes(`/api/v1/media/${mediaId}/content`);
        } catch {
          return false;
        }
      },
      { timeout: 30_000 },
    );
    await page.goto(`${STOREFRONT}/es/news/${category.slug}/${slug}`);
    const imgRes = await optimizerResponse;
    expect(imgRes.ok(), `image optimizer failed: ${imgRes.status()}`).toBe(true);
    expect(imgRes.headers()['content-type'] ?? '').toMatch(/image\/(webp|png|jpeg)/);
    await expect(page.getByAltText(`F8 Portada ${RUN}`).first()).toBeVisible({ timeout: 30_000 });
  } finally {
    // Cleanup through the API: article first (frees the cover reference),
    // then the media object itself (also removes it from the bucket).
    if (articleId) {
      await fetch(`${API}/articles/${articleId}`, { method: 'DELETE', headers: auth }).catch(() => undefined);
    }
    if (mediaId) {
      await fetch(`${API}/media/${mediaId}`, { method: 'DELETE', headers: auth }).catch(() => undefined);
      const gone = await fetch(`${API}/media/${mediaId}/content`);
      expect(gone.status, 'media content must be gone after cleanup').toBe(404);
    }
  }
});
