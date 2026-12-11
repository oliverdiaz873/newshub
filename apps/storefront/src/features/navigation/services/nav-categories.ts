import { apiGet, getApiBase, type ApiList } from '@/lib/api';
import type { NavCategory } from '../config/navItems';

/**
 * Shape of a public category list item (`GET /categories`). Only the fields
 * the navigation needs are declared; the API returns a few more.
 */
interface ApiCategoryListItem {
  slug: string;
  label: string;
}

/** Why the header ended up with the categories it has. */
export type NavCategoriesReason = 'ok' | 'empty' | 'error' | 'unconfigured';

export interface NavCategoriesResult {
  categories: NavCategory[];
  reason: NavCategoriesReason;
}

/** `limit=100` equals the API `MAX_LIMIT` (see apps/api pagination). */
const NAV_CATEGORIES_PATH = '/categories?limit=100';

/**
 * Upper bound for the header request. The layout waits for categories before
 * rendering, so a hung API must not block every storefront page indefinitely.
 */
const NAV_CATEGORIES_TIMEOUT_MS = 5000;

/**
 * Navigation categories — the database is the single source of truth.
 *
 * Reads the public `GET /categories` endpoint (published-only categories,
 * ordered by `sort`) so the menu mirrors editorial data: creating, editing,
 * reordering, deactivating (no published articles) or renaming a category in
 * the dashboard is reflected without code changes or a redeploy.
 *
 * `apiGet` mirrors the API's `Cache-Control: public, s-maxage=60` (ISR 60s),
 * so edits propagate within <=60s. The outcome is explicit on purpose:
 * a valid empty list (`reason: 'empty'`) is different from an API failure
 * (`reason: 'error'`), which is logged and degraded to Home-only instead of
 * being silently cached as "no categories". There is no hardcoded fallback
 * list: the header renders only what PostgreSQL/API returns.
 */
export async function getNavCategories(locale: string): Promise<NavCategoriesResult> {
  if (!getApiBase()) {
    // Development/no-API setup: the header stays usable with Home only.
    return { categories: [], reason: 'unconfigured' };
  }

  const res = await apiGet<ApiList<ApiCategoryListItem>>(
    NAV_CATEGORIES_PATH,
    locale,
    AbortSignal.timeout(NAV_CATEGORIES_TIMEOUT_MS),
  );

  if (res === null || !Array.isArray(res.data)) {
    // Safe log: no response body, headers, URL or locale-derived secrets.
    // Next only caches successful responses, so this failure is retried on
    // the next render instead of being cached for the whole revalidation.
    console.error('[navigation] GET /categories failed; rendering the header without categories.');
    return { categories: [], reason: 'error' };
  }

  const categories = res.data
    .filter((item) => Boolean(item.slug && item.label))
    .map((item) => ({ slug: item.slug, label: item.label }));

  return {
    categories,
    reason: categories.length === 0 ? 'empty' : 'ok',
  };
}
