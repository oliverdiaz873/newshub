'use client';

import { Link, usePathname } from '@/i18n/routing';
import { useTranslations } from 'next-intl';
import { categoryPath, homeNavItem, type NavCategory } from '../../config/navItems';

/**
 * DesktopNav
 *
 * Navegación principal optimizada para pantallas grandes (>= 1024px).
 * Diseño horizontal amplio.
 *
 * Las categorías llegan por props desde el layout (SSR, una sola petición)
 * para que desktop/tablet/mobile compartan la misma fuente de datos.
 */
export const DesktopNav = ({ categories }: { categories: NavCategory[] }) => {
  const t = useTranslations('navbar');
  const pathname = usePathname();

  const links = [
    { key: homeNavItem.nameKey, path: homeNavItem.path, label: t(homeNavItem.nameKey) },
    ...categories.map((category) => ({
      key: category.slug,
      path: categoryPath(category.slug),
      label: category.label,
    })),
  ];

  return (
    <nav aria-label={t('desktopNavLabel')} className="hidden lg:block">
      <ul className="m-0 flex list-none items-center p-0">
        {links.map((item) => (
          <li key={item.key}>
            <Link
              href={item.path}
              className={
                `block rounded px-2 py-2 text-[16px] font-sans text-black transition-all duration-300 dark:text-[var(--color-text-primary)] ${
                  pathname === item.path
                    ? 'bg-[#ebebeb] text-[#dc3545] dark:bg-[#ebebeb] dark:text-black'
                    : 'hover:text-[#dc3545] dark:hover:text-[#dc3545]'
                }`
              }
            >
              {item.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
};
