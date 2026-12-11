import type { Metadata } from 'next';
import { Footer } from '@/shared/layouts';
import { SiteHeader } from './_components/SiteHeader';
import { getNavCategories } from '@/features/navigation/services/nav-categories';
import { ScrollToTop } from '@/shared/components/ScrollToTop';
import { Providers } from './providers';
import { NextIntlClientProvider } from 'next-intl';
import { getMessages, setRequestLocale } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { routing } from '@/i18n/routing';
import { Theme } from './_components/Theme';
import { SITE_URL, SITE_NAME, getLocalePrefix, getOgLocale } from '@/shared/config/site';

import './_components/HomePageClient.css';
import './_components/CategoryPageClient.css';
import './_components/ArticlePageClient.css';
import './_components/OpinionPageClient.css';
import '@/features/news/components/BreakingNewsBanner/BreakingNewsBanner.css';
import '@/shared/layouts/LegalLayout/LegalLayout.css';
import '@/shared/layouts/Footer/Footer.css';
import './_components/SiteHeader.css';
import '@/shared/components/ThemeToggle/ThemeToggle.css';

import { getTranslations } from 'next-intl/server';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'metadata.layout' });
  const siteName = t('siteName');
  const description = t('description');

  const baseUrl = SITE_URL;
  const path = getLocalePrefix(locale);

  const layoutKeywords = t('keywords');

  return {
    metadataBase: new URL(SITE_URL),
    title: {
      default: siteName,
      template: `%s | ${siteName}`,
    },
    description,
    keywords: layoutKeywords,
    authors: [{ name: siteName }],
    creator: siteName,
    publisher: siteName,
    formatDetection: {
      email: false,
      address: false,
      telephone: false,
    },
    alternates: {
      canonical: `${baseUrl}${path}`,
      languages: {
        es: baseUrl,
        en: `${baseUrl}/en`,
        'x-default': baseUrl,
      },
    },
    icons: {
      icon: [
        { url: '/favicon-16x16.png', sizes: '16x16', type: 'image/png' },
        { url: '/favicon-32x32.png', sizes: '32x32', type: 'image/png' },
        { url: '/favicon-48x48.png', sizes: '48x48', type: 'image/png' },
        { url: '/favicon.ico', sizes: 'any' },
      ],
      shortcut: { url: '/favicon.ico', type: 'image/x-icon' },
      apple: { url: '/favicon-48x48.png', sizes: '48x48', type: 'image/png' },
    },
    openGraph: {
      type: 'website',
      locale: getOgLocale(locale),
      url: `${baseUrl}${path}`,
      siteName,
      title: siteName,
      description,
      images: [
        {
          url: '/images/logo/logo.jpg',
          width: 1200,
          height: 630,
          alt: siteName,
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title: siteName,
      description,
      images: ['/images/logo/logo.jpg'],
    },
  };
}

export default async function RootLayout({
  children,
  params
}: Readonly<{
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}>) {
  const { locale } = await params;

  if (!routing.locales.includes(locale as (typeof routing.locales)[number])) {
    notFound();
  }


  setRequestLocale(locale);
  const messages = await getMessages();
  // Single source of truth for the header: the public categories API
  // (published-only, ordered by `sort`). Fetched once here (SSR) and passed
  // down to desktop/tablet/mobile so the menu stays database-driven.
  // Empty/error results degrade to Home-only instead of blocking the page or
  // falling back to a hardcoded category list.
  const nav = await getNavCategories(locale);

  return (
    <>
      <Theme />

      <NextIntlClientProvider messages={messages}>
        <Providers>
          <div className="flex min-h-screen flex-col bg-[var(--color-bg-primary)] text-[var(--color-text-primary)]">
            <ScrollToTop />
            <SiteHeader categories={nav.categories} />
            <main className="flex-grow">{children}</main>
            <Footer />
          </div>
        </Providers>
      </NextIntlClientProvider>
    </>
  );
}
