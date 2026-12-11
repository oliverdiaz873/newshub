/**
 * Contrato de navegación del header del storefront.
 *
 * Las categorías NO se hardcodean: provienen de la API pública
 * (`GET /categories`, solo publicadas, ordenadas por `sort`) a través de
 * `getNavCategories`. Este módulo solo define el ítem estático Home y los
 * tipos/helpers compartidos para que desktop, tablet y mobile rendericen
 * exactamente los mismos datos.
 */

/** Ítem de navegación estático (no proviene de la base de datos). */
export interface StaticNavItem {
  /** Clave i18n dentro del namespace `navbar`. */
  nameKey: string;
  /** Ruta estática; next-intl `Link` la prefija con el locale en render. */
  path: string;
}

/** Home es una entrada estática genuina, no una categoría. */
export const homeNavItem: StaticNavItem = { nameKey: 'home', path: '/' };

/** Categoría de navegación resuelta desde la API (label ya localizado). */
export interface NavCategory {
  /** Slug canónico por locale entregado por la API. */
  slug: string;
  /** Etiqueta ya localizada por la API (fallback ES si falta EN). */
  label: string;
}

/** Ruta canónica de categoría construida desde el slug provisto por la API. */
export function categoryPath(slug: string): string {
  return `/category/${slug}`;
}
