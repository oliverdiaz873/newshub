import { expect, test } from '@playwright/test';
import { fetchApiToken, REVIEWER, useApiSession } from '../fixtures/auth';

const API = 'http://localhost:3211/api/v1';
const DASHBOARD = 'http://localhost:3212';
// Unique per run: history, diff and audit rows belong to this test only.
const RUN = Date.now().toString(36);

/**
 * Editorial traceability (history + audit) for an owned article.
 * API prepares the three versions (create -> review -> publish) and removes
 * the article afterwards; the UI proves versions, diff, the audit deep-link
 * and the event detail modal. Restore is deliberately not exercised.
 */
test('article history shows versions, diff and audit trail', async ({ page }) => {
  const token = await fetchApiToken();
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const cats = (await (
    await fetch(`${API}/categories?locale=es&limit=100`, { headers })
  ).json()) as { data: Array<{ id: string }> };
  const slug = `e2e-hist-${RUN}`;
  const title = `E2E Historial titulo largo ${RUN}`;
  const created = (await (
    await fetch(`${API}/articles`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        categoryId: cats.data[0].id,
        translations: [
          {
            locale: 'es',
            slug,
            title,
            summary: 'Resumen suficientemente largo para la validacion.',
            content: ['Cuerpo para historial.'],
          },
        ],
      }),
    })
  ).json()) as { id: string };
  const id = created.id;

  const reviewRes = await fetch(`${API}/articles/${id}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ status: 'review' }),
  });
  if (!reviewRes.ok) throw new Error(`submit-for-review failed: ${reviewRes.status}`);
  const publishRes = await fetch(`${API}/articles/${id}/publish`, { method: 'POST', headers });
  if (!publishRes.ok) throw new Error(`publish failed: ${publishRes.status}`);

  await useApiSession(page);
  await page.goto(`${DASHBOARD}/articles/${id}`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Historial' }).click();
  // Three versions: create, review transition, publish transition.
  await expect(page.getByRole('button', { name: 'Restaurar esta versión' })).toHaveCount(3, {
    timeout: 30_000,
  });

  await page.getByRole('button', { name: 'Comparar con anterior' }).first().click();
  await expect(page.getByRole('heading', { name: /Cambios desde/ })).toBeVisible();
  await expect(page.getByText('published').first()).toBeVisible();

  await page.getByRole('link', { name: 'Ver en auditoría' }).first().click();
  await expect(page).toHaveURL(new RegExp(`/audit-log\\?entityType=article&entityId=${id}`));
  await expect(page.getByRole('cell', { name: 'publish' }).first()).toBeVisible({
    timeout: 30_000,
  });

  await page.getByRole('button', { name: 'Detalle' }).first().click();
  await expect(page.getByRole('heading', { name: 'Detalle del evento' })).toBeVisible();
  await expect(page.getByRole('dialog').getByText(/afterStatus.*published/)).toBeVisible();

  const unpub = await fetch(`${API}/articles/${id}/unpublish`, { method: 'POST', headers });
  if (!unpub.ok) throw new Error(`cleanup unpublish failed: ${unpub.status}`);
  const del = await fetch(`${API}/articles/${id}`, { method: 'DELETE', headers });
  if (!del.ok) throw new Error(`cleanup delete failed: ${del.status}`);
});

/**
 * D4: reviewers read History (versions + diff) but the Restore action is
 * not rendered for them. Absence is asserted in the DOM (count 0), not
 * via `disabled`.
 */
test('reviewer reads history without restore action', async ({ page }) => {
  const token = await fetchApiToken();
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const cats = (await (
    await fetch(`${API}/categories?locale=es&limit=100`, { headers })
  ).json()) as { data: Array<{ id: string }> };
  const slug = `e2e-hist-rev-${RUN}`;
  const created = (await (
    await fetch(`${API}/articles`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        categoryId: cats.data[0].id,
        translations: [
          {
            locale: 'es',
            slug,
            title: `E2E Historial reviewer largo ${RUN}`,
            summary: 'Resumen suficientemente largo para la validacion.',
            content: ['Cuerpo para historial.'],
          },
        ],
      }),
    })
  ).json()) as { id: string };
  const id = created.id;

  const reviewRes = await fetch(`${API}/articles/${id}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ status: 'review' }),
  });
  if (!reviewRes.ok) throw new Error(`submit-for-review failed: ${reviewRes.status}`);

  await useApiSession(page, REVIEWER);
  await page.goto(`${DASHBOARD}/articles/${id}`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Historial' }).click();
  // Two versions are listed (create + review transition).
  await expect(page.getByText(/Versión 2/)).toBeVisible({ timeout: 30_000 });
  // Restore is not rendered at all for reviewers.
  await expect(page.getByRole('button', { name: 'Restaurar esta versión' })).toHaveCount(0);
  // Reading (view + diff) still works.
  await page.getByRole('button', { name: 'Comparar con anterior' }).first().click();
  await expect(page.getByRole('heading', { name: /Cambios desde/ })).toBeVisible();

  const del = await fetch(`${API}/articles/${id}`, { method: 'DELETE', headers });
  if (!del.ok) throw new Error(`cleanup delete failed: ${del.status}`);
});

/**
 * Opinion parity: the shared HistoryPanel mounts with kind="opinion",
 * so the revisions fetch, labels, diff and audit deep-link are proven
 * on the opinion editor too (API-side parity lives in history.e2e-spec).
 */
test('opinion history shows versions, diff and audit trail', async ({ page }) => {
  const token = await fetchApiToken();
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const authors = (await (await fetch(`${API}/authors`, { headers })).json()) as Array<{
    id: string;
  }>;
  const slug = `e2e-hist-op-${RUN}`;
  const created = (await (
    await fetch(`${API}/opinions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        authorId: authors[0].id,
        translations: [
          {
            locale: 'es',
            slug,
            title: `E2E Historial opinion largo ${RUN}`,
            summary: 'Resumen suficientemente largo para la validacion.',
            content: ['Texto de opinion para historial.'],
          },
        ],
      }),
    })
  ).json()) as { id: string };
  const id = created.id;

  const reviewRes = await fetch(`${API}/opinions/${id}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ status: 'review' }),
  });
  if (!reviewRes.ok) throw new Error(`submit-for-review failed: ${reviewRes.status}`);

  await useApiSession(page);
  await page.goto(`${DASHBOARD}/opinions/${id}`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Historial' }).click();
  // Two versions: create + review transition.
  await expect(page.getByRole('button', { name: 'Restaurar esta versión' })).toHaveCount(2, {
    timeout: 30_000,
  });
  await expect(page.getByText(/Versión 2/)).toBeVisible();

  await page.getByRole('button', { name: 'Comparar con anterior' }).first().click();
  await expect(page.getByRole('heading', { name: /Cambios desde/ })).toBeVisible();

  await page.getByRole('link', { name: 'Ver en auditoría' }).first().click();
  await expect(page).toHaveURL(new RegExp(`/audit-log\\?entityType=opinion&entityId=${id}`));
  // The opinion is never published: its trail holds create + review
  // transition events, not 'publish' (that cell belongs to the article test).
  await expect(page.getByRole('cell', { name: 'create' }).first()).toBeVisible({
    timeout: 30_000,
  });

  const del = await fetch(`${API}/opinions/${id}`, { method: 'DELETE', headers });
  if (!del.ok) throw new Error(`cleanup delete failed: ${del.status}`);
});

/**
 * Restore happy path through the UI: confirm dialog, success toast,
 * panel reload with the appended version and the restored content
 * back in the editor. Error paths (403/404/409/422) stay API-covered.
 */
test('article restore via history creates a new version', async ({ page }) => {
  const token = await fetchApiToken();
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const cats = (await (
    await fetch(`${API}/categories?locale=es&limit=100`, { headers })
  ).json()) as { data: Array<{ id: string }> };
  const slug = `e2e-hist-rst-${RUN}`;
  const v1Title = `E2E Historial restaurar v1 ${RUN}`;
  const created = (await (
    await fetch(`${API}/articles`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        categoryId: cats.data[0].id,
        translations: [
          {
            locale: 'es',
            slug,
            title: v1Title,
            summary: 'Resumen suficientemente largo para la validacion.',
            content: ['Cuerpo v1 para restaurar.'],
          },
        ],
      }),
    })
  ).json()) as { id: string };
  const id = created.id;

  const editRes = await fetch(`${API}/articles/${id}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({
      translations: [
        {
          locale: 'es',
          slug,
          title: `E2E Historial restaurar v2 ${RUN}`,
          summary: 'Resumen suficientemente largo para la validacion.',
          content: ['Cuerpo v2 editado.'],
        },
      ],
    }),
  });
  if (!editRes.ok) throw new Error(`edit failed: ${editRes.status}`);

  await useApiSession(page);
  await page.goto(`${DASHBOARD}/articles/${id}`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Historial' }).click();
  await expect(page.getByRole('button', { name: 'Restaurar esta versión' })).toHaveCount(2, {
    timeout: 30_000,
  });

  // Rows are newest-first: v1 is the second (older) entry.
  const v1Row = page.locator('li', { hasText: 'Versión 1' });
  await v1Row.getByRole('button', { name: 'Restaurar esta versión' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Restaurar esta versión' }).click();

  await expect(page.getByText('Versión restaurada como versión nueva.')).toBeVisible();
  // onRestored refetches the article; ArticleDetail shows a full skeleton
  // while loading, which unmounts the editor — the history panel closes
  // and reopens fresh. Reopen it to prove the appended version.
  await page.getByRole('button', { name: 'Historial' }).click();
  await expect(page.getByRole('button', { name: 'Restaurar esta versión' })).toHaveCount(3, {
    timeout: 30_000,
  });
  await expect(page.getByText(/Versión 3/)).toBeVisible();

  // Back in the editor the restored v1 content is loaded.
  await page.getByRole('button', { name: 'Volver a editar' }).click();
  await expect(page.getByLabel('Título', { exact: true }).first()).toHaveValue(v1Title);

  const del = await fetch(`${API}/articles/${id}`, { method: 'DELETE', headers });
  if (!del.ok) throw new Error(`cleanup delete failed: ${del.status}`);
});

/**
 * P2-2: the audit filter catalog exposes every backend action/entity
 * type with translated labels (no data dependency: options only).
 */
test('audit log filter catalog exposes planning and webhook options', async ({ page }) => {
  await useApiSession(page);
  await page.goto(`${DASHBOARD}/audit-log`, { waitUntil: 'domcontentloaded' });
  // Board rendered (proves page + locale); the filter selects follow.
  await expect(page.getByRole('heading', { name: 'Auditoría' })).toBeVisible({ timeout: 30_000 });
  const selects = page.getByRole('combobox');
  await expect(selects).toHaveCount(2);
  const action = selects.first();
  for (const label of [
    'Enviar a revisión',
    'Aviso de vencimiento',
    'Aviso de atraso',
    'Suscribir webhook',
    'Actualizar webhook',
    'Rotar secreto',
    'Desuscribir webhook',
    'Probar webhook',
  ]) {
    // Anchored regex: exact option text ('Suscribir webhook' is a
    // substring of 'Desuscribir webhook', so plain hasText matches two).
    await expect(action.locator('option', { hasText: new RegExp(`^${label}$`) })).toHaveCount(1);
  }
  const entityType = selects.nth(1);
  for (const label of ['Planificación', 'Webhook']) {
    await expect(entityType.locator('option', { hasText: new RegExp(`^${label}$`) })).toHaveCount(1);
  }
});
