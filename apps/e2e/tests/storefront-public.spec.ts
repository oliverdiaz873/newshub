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

for (const viewport of [
  { width: 390, height: 844 },
  { width: 360, height: 640 },
]) {
  test(`mobile nav: every link reachable at ${viewport.width}x${viewport.height}`, async ({ page, request }) => {
    const categories = await fetchCategories(request, 'es');
    expect(categories.length).toBeGreaterThan(0);

    await page.setViewportSize(viewport);
    await page.goto(`${STOREFRONT}/es`, { waitUntil: 'load' });
    const toggle = page.getByRole('button', { name: 'Abrir menú de navegación' });
    const panel = page.locator('.header-mobile-panel');
    const nav = page.locator('header nav[aria-label="Navegación Móvil"]');

    await expect(async () => {
      if ((await toggle.getAttribute('aria-expanded')) !== 'true') {
        await toggle.click();
      }
      await expect(toggle).toHaveAttribute('aria-expanded', 'true', { timeout: 1_000 });
    }).toPass({ timeout: 15_000 });
    await expect(panel).toBeVisible();

    // Existence: Home + every API category is rendered (same contract as desktop).
    await expect(nav.getByRole('link', { name: 'Inicio', exact: true })).toHaveCount(1);
    for (const category of categories) {
      await expect(nav.getByRole('link', { name: category.label, exact: true })).toHaveCount(1);
    }

    // Reachability invariant, independent of the category count: the open
    // panel must either fit its content or be vertically scrollable. A
    // fixed max-height with overflow:hidden clips the tail items with no
    // way to reach them — Playwright's toBeVisible alone misses that,
    // because the clipped links still have bounding boxes.
    const reachable = await panel.evaluate((el) => {
      const style = window.getComputedStyle(el);
      return el.scrollHeight <= el.clientHeight + 1 || style.overflowY === 'auto' || style.overflowY === 'scroll';
    });
    expect(reachable).toBe(true);

    // And the last link must end up inside the panel's visible box.
    const lastCategory = categories[categories.length - 1];
    const last = nav.getByRole('link', { name: lastCategory.label, exact: true });
    await last.scrollIntoViewIfNeeded();
    const panelBox = await panel.boundingBox();
    const linkBox = await last.boundingBox();
    if (!panelBox || !linkBox) throw new Error('expected panel and last-link bounding boxes');
    expect(linkBox.y + linkBox.height).toBeLessThanOrEqual(panelBox.y + panelBox.height + 1);
    expect(linkBox.y).toBeGreaterThanOrEqual(panelBox.y - 1);

    await last.click();
    await expect(page).toHaveURL(new RegExp(`/es/category/${lastCategory.slug}$`), { timeout: 15_000 });
  });
}

test('landscape 844x390 uses tablet nav with every category reachable', async ({ page, request }) => {
  const categories = await fetchCategories(request, 'es');
  expect(categories.length).toBeGreaterThan(0);

  // ≥768px: the mobile toggle/panel are replaced by TabletNav by design.
  await page.setViewportSize({ width: 844, height: 390 });
  await page.goto(`${STOREFRONT}/es`, { waitUntil: 'load' });
  await expect(page.getByRole('button', { name: 'Abrir menú de navegación' })).toBeHidden();

  const tabletNav = page.locator('header nav[aria-label="Navegación de Tablet"]');
  await expect(tabletNav).toBeVisible();
  await tabletNav.getByRole('button', { name: /Categorías/ }).click();

  const lastCategory = categories[categories.length - 1];
  const last = tabletNav.getByRole('menuitem', { name: lastCategory.label, exact: true });
  await expect(last).toBeVisible();
  await last.click();
  await expect(page).toHaveURL(new RegExp(`/es/category/${lastCategory.slug}$`), { timeout: 15_000 });
});
