import { expect, test, type APIRequestContext } from '@playwright/test';

const STOREFRONT = 'http://localhost:3210';
const API = 'http://localhost:3211/api/v1';

/**
 * Public storefront smoke (read-only, no setup, no cleanup).
 * Covers the public routes that search.spec (search) and publishing.spec
 * (article detail) never visit: category pages, opinion detail and the EN
 * home. Assertions avoid seed-specific titles so the suite survives content
 * changes; slugs are discovered via the public API when needed.
 *
 * Navigation is database-driven: the header categories are read from the
 * public `GET /categories` endpoint, so these tests compare the rendered
 * header against the live API instead of hardcoding any category.
 */

interface ApiCategory {
  slug: string;
  label: string;
}

async function fetchCategories(request: APIRequestContext, locale: string): Promise<ApiCategory[]> {
  const res = await request.get(`${API}/categories?locale=${locale}&limit=100`);
  expect(res.ok()).toBeTruthy();
  const body = (await res.json()) as { data: ApiCategory[] };
  return body.data;
}

test('valid category renders its heading and article cards', async ({ page }) => {
  await page.goto(`${STOREFRONT}/es/category/politica`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'Política', exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.locator('main article').first()).toBeVisible({ timeout: 30_000 });
});

test('unknown category renders the 404 boundary with a way home', async ({ page }) => {
  await page.goto(`${STOREFRONT}/es/category/zzz-sin-categoria`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: '404' })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('link', { name: 'Volver a la portada', exact: true })).toBeVisible();
});

test('opinion detail renders title, content and related opinions', async ({ page }) => {
  // Discover a real opinion slug via the public API instead of hardcoding one.
  const res = await page.request.get(`${API}/opinions?locale=es&limit=1`);
  expect(res.ok()).toBeTruthy();
  const body = (await res.json()) as { data: Array<{ slug: string }> };
  expect(body.data.length).toBeGreaterThan(0);
  const slug = body.data[0].slug;

  await page.goto(`${STOREFRONT}/es/opiniones/${slug}`, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('main h1').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('navigation', { name: 'breadcrumb' })).toBeVisible();
  await expect(page.locator('main article').first()).toBeVisible({ timeout: 30_000 });
});

test('EN home renders translated navigation and sections', async ({ page }) => {
  await page.goto(`${STOREFRONT}/en`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('link', { name: 'Politics' })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('heading', { name: 'Featured News' })).toBeVisible();
  await expect(page.locator('main article').first()).toBeVisible({ timeout: 30_000 });
});

// --- Database-driven navigation (the header mirrors GET /categories) ---

test('ES header mirrors the public categories API (links + slugs)', async ({ page, request }) => {
  const categories = await fetchCategories(request, 'es');
  expect(categories.length).toBeGreaterThan(0);

  await page.goto(`${STOREFRONT}/es`, { waitUntil: 'domcontentloaded' });
  const nav = page.locator('header nav[aria-label="Navegación de Escritorio"]');
  await expect(nav.getByRole('link', { name: 'Inicio', exact: true })).toBeVisible();

  for (const category of categories) {
    const link = nav.getByRole('link', { name: category.label, exact: true });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute('href', `/es/category/${category.slug}`);
  }
});

test('EN header mirrors the public categories API with translated labels', async ({ page, request }) => {
  const categories = await fetchCategories(request, 'en');
  expect(categories.length).toBeGreaterThan(0);

  await page.goto(`${STOREFRONT}/en`, { waitUntil: 'domcontentloaded' });
  const nav = page.locator('header nav[aria-label="Desktop Navigation"]');
  await expect(nav.getByRole('link', { name: 'Home', exact: true })).toBeVisible();

  for (const category of categories) {
    const link = nav.getByRole('link', { name: category.label, exact: true });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute('href', `/en/category/${category.slug}`);
  }
});

test('ES header category set and order follow the API (no hardcoded list)', async ({ page, request }) => {
  const categories = await fetchCategories(request, 'es');

  await page.goto(`${STOREFRONT}/es`, { waitUntil: 'domcontentloaded' });
  const nav = page.locator('header nav[aria-label="Navegación de Escritorio"]');
  const hrefs = await nav
    .locator('a')
    .evaluateAll((els) => els.map((el) => el.getAttribute('href')));

  // Home first, then exactly the API categories in the API `sort` order.
  expect(hrefs[0]).toBe('/es');
  expect(hrefs.slice(1)).toEqual(categories.map((c) => `/es/category/${c.slug}`));
});

test('navigation categories are server-rendered (present in raw HTML)', async ({ request }) => {
  const categories = await fetchCategories(request, 'es');
  const res = await request.get(`${STOREFRONT}/es`);
  expect(res.ok()).toBeTruthy();
  const html = await res.text();

  for (const category of categories) {
    expect(html).toContain(`/es/category/${category.slug}`);
  }
});

test('tablet nav mirrors the API in a keyboard-dismissable menu', async ({ page, request }) => {
  const categories = await fetchCategories(request, 'es');

  await page.setViewportSize({ width: 800, height: 900 });
  // `load` (not just DOMContentLoaded) gives the client bundle a chance to
  // hydrate; the toggle below is a client component.
  await page.goto(`${STOREFRONT}/es`, { waitUntil: 'load' });
  const nav = page.locator('header nav[aria-label="Navegación de Tablet"]');
  const toggle = nav.getByRole('button', { name: /Categorías/ });

  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  // Retry the interaction only if hydration was not ready on the first click;
  // never click twice when the menu is already open.
  await expect(async () => {
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') {
      await toggle.click();
    }
    await expect(toggle).toHaveAttribute('aria-expanded', 'true', { timeout: 1_000 });
  }).toPass({ timeout: 15_000 });

  for (const category of categories) {
    const link = nav.getByRole('menuitem', { name: category.label, exact: true });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute('href', `/es/category/${category.slug}`);
  }

  await page.keyboard.press('Escape');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
});

test('mobile nav mirrors the same API categories', async ({ page, request }) => {
  const categories = await fetchCategories(request, 'es');

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${STOREFRONT}/es`, { waitUntil: 'load' });
  const toggle = page.getByRole('button', { name: 'Abrir menú de navegación' });
  const nav = page.locator('header nav[aria-label="Navegación Móvil"]');

  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(async () => {
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') {
      await toggle.click();
    }
    await expect(toggle).toHaveAttribute('aria-expanded', 'true', { timeout: 1_000 });
  }).toPass({ timeout: 15_000 });

  await expect(nav.getByRole('link', { name: 'Inicio', exact: true })).toBeVisible();
  for (const category of categories) {
    const link = nav.getByRole('link', { name: category.label, exact: true });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute('href', `/es/category/${category.slug}`);
  }
});
