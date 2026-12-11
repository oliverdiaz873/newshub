import 'dotenv/config';
import { execSync } from 'node:child_process';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { PrismaClient } from '@prisma/client';
import { AppModule } from '../src/app.module';
import { ProblemExceptionFilter } from '../src/common/http/problem.filter';
import { CacheControlInterceptor } from '../src/common/http/cache-control.interceptor';

const TEST_URL = process.env.TEST_DATABASE_URL;
if (!TEST_URL) throw new Error('TEST_DATABASE_URL is required for e2e.');

const prisma = new PrismaClient({ datasourceUrl: TEST_URL });

interface TranslationInput {
  slug: string;
  label: string;
  description?: string | null;
}

/**
 * Seeds one category with optional EN translation and optional article.
 * `article: null` means "category without articles"; `'draft'` makes it
 * invisible to the public list without removing the category itself.
 */
async function seedCategory(
  sort: number,
  es: TranslationInput,
  en: TranslationInput | undefined,
  article: 'published' | 'draft' | null,
) {
  const category = await prisma.category.create({ data: { sort } });
  await prisma.categoryTranslation.create({
    data: { categoryId: category.id, locale: 'es', description: null, ...es },
  });
  if (en) {
    await prisma.categoryTranslation.create({
      data: { categoryId: category.id, locale: 'en', description: null, ...en },
    });
  }
  if (article) {
    await prisma.article.create({
      data: {
        categoryId: category.id,
        status: article,
        ...(article === 'published'
          ? { publishedAt: new Date('2026-01-01T00:00:00.000Z') }
          : {}),
      },
    });
  }
  return category;
}

async function fixture() {
  await prisma.$executeRawUnsafe(
    'TRUNCATE "users", "authors", "categories", "articles", "opinions", "media_assets" RESTART IDENTITY CASCADE',
  );

  // Intentionally inserted out of order to prove the API sorts by `sort`.
  await seedCategory(
    20,
    { slug: 'economia', label: 'Economía', description: 'Econ.' },
    undefined,
    'published',
  );
  await seedCategory(
    10,
    { slug: 'politica', label: 'Política', description: 'Pol.' },
    { slug: 'politics', label: 'Politics', description: 'Pol.' },
    'published',
  );
  // Not part of the public list: no published article yet.
  await seedCategory(5, { slug: 'borrador', label: 'Borrador' }, undefined, 'draft');
  // Not part of the public list: empty category.
  await seedCategory(0, { slug: 'vacia', label: 'Vacía' }, undefined, null);
}

describe('GET /categories public contract (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_URL;
    execSync('npx prisma migrate deploy', {
      env: { ...process.env, DATABASE_URL: TEST_URL },
      stdio: 'pipe',
    });
    await fixture();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }),
    );
    app.useGlobalFilters(new ProblemExceptionFilter());
    app.useGlobalInterceptors(new CacheControlInterceptor());
    await app.init();
  }, 120000);

  afterAll(async () => {
    await prisma.$disconnect();
    await app.close();
  });

  it('lists only categories with published articles, ordered by sort', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/categories?locale=es&limit=100')
      .expect(200);

    expect(res.headers['cache-control']).toContain('s-maxage=60');
    expect(res.body.meta).toMatchObject({ page: 1, limit: 100, total: 2, totalPages: 1 });
    expect(res.body.localeRequested).toBe('es');
    expect(res.body.localeResolved).toBe('es');
    expect(res.body.fallback).toBe(false);

    expect(res.body.data.map((item: { slug: string }) => item.slug)).toEqual([
      'politica',
      'economia',
    ]);
    expect(res.body.data.map((item: { label: string }) => item.label)).toEqual([
      'Política',
      'Economía',
    ]);
    expect(res.body.data.map((item: { sort: number }) => item.sort)).toEqual([10, 20]);

    // Navigation contract: lean items, no detail-only fields.
    for (const item of res.body.data) {
      expect(item).toEqual(
        expect.objectContaining({
          id: expect.any(String),
          slug: expect.any(String),
          label: expect.any(String),
          sort: expect.any(Number),
          fallback: false,
        }),
      );
      expect(item).not.toHaveProperty('articleCount');
    }
  });

  it('localizes EN slugs/labels and flags ES fallback per item', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/categories?locale=en&limit=100')
      .expect(200);

    expect(res.body.localeResolved).toBe('en');
    expect(res.body.fallback).toBe(true);
    expect(
      res.body.data.map((item: { slug: string; label: string; fallback: boolean }) => [
        item.slug,
        item.label,
        item.fallback,
      ]),
    ).toEqual([
      ['politics', 'Politics', false],
      ['economia', 'Economía', true],
    ]);
  });

  it('resolves a category detail with published articleCount', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/categories/politica?locale=es')
      .expect(200);

    expect(res.body).toMatchObject({
      slug: 'politica',
      label: 'Política',
      articleCount: 1,
      localeResolved: 'es',
      fallback: false,
    });
  });

  it('resolves EN detail by EN slug and falls back to ES when missing', async () => {
    const translated = await request(app.getHttpServer())
      .get('/api/v1/categories/politics?locale=en')
      .expect(200);
    expect(translated.body).toMatchObject({
      slug: 'politics',
      label: 'Politics',
      localeResolved: 'en',
      fallback: false,
    });

    const fallback = await request(app.getHttpServer())
      .get('/api/v1/categories/economia?locale=en')
      .expect(200);
    expect(fallback.body).toMatchObject({
      slug: 'economia',
      label: 'Economía',
      localeResolved: 'es',
      fallback: true,
    });
  });

  it('rejects a limit above MAX_LIMIT with the validation envelope', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/categories?locale=es&limit=101')
      .expect(400);
    expect(res.body.code).toBe('validation_failed');
  });
});
