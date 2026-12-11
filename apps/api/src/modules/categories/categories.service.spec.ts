import { CategoriesService } from './categories.service';
import type { CategoriesRepository } from './categories.repository';

/**
 * Contract of the public category list consumed by the storefront header
 * (`GET /api/v1/categories?locale=…&limit=100`).
 *
 * The repository owns the SQL policy (published-only, `sort` ordering); the
 * service owns locale resolution/fallback and the response envelope. These
 * tests pin both halves of that contract without a database.
 */
describe('CategoriesService.list (public contract)', () => {
  const countPublished = jest.fn();
  const listPublished = jest.fn();
  // Only the read methods used by `list` are needed.
  const repository = { countPublished, listPublished } as unknown as CategoriesRepository;

  const service = new CategoriesService(repository);

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('preserves repository order and returns localized labels without articleCount', async () => {
    countPublished.mockResolvedValue(2);
    listPublished.mockResolvedValue([
      {
        id: 'cat-politics',
        sort: 10,
        translations: [
          { locale: 'es', slug: 'politica', label: 'Política', description: 'Pol.' },
          { locale: 'en', slug: 'politics', label: 'Politics', description: 'Pol.' },
        ],
      },
      {
        id: 'cat-sports',
        sort: 20,
        translations: [
          { locale: 'es', slug: 'deporte', label: 'Deporte', description: null },
          { locale: 'en', slug: 'sports', label: 'Sports', description: null },
        ],
      },
    ]);

    const res = await service.list(
      { page: 1, limit: 20 },
      { requested: 'en', resolved: 'en', fallback: false },
    );

    expect(listPublished).toHaveBeenCalledWith(0, 20);
    expect(res.localeRequested).toBe('en');
    expect(res.localeResolved).toBe('en');
    expect(res.fallback).toBe(false);
    expect(res.meta).toMatchObject({ page: 1, limit: 20, total: 2, totalPages: 1 });
    expect(res.data).toEqual([
      expect.objectContaining({
        slug: 'politics',
        label: 'Politics',
        sort: 10,
        fallback: false,
      }),
      expect.objectContaining({
        slug: 'sports',
        label: 'Sports',
        sort: 20,
        fallback: false,
      }),
    ]);
    // List items stay lean; articleCount belongs to the detail contract.
    expect(res.data[0]).not.toHaveProperty('articleCount');
  });

  it('falls back to ES slug/label and flags the fallback when EN is missing', async () => {
    countPublished.mockResolvedValue(2);
    listPublished.mockResolvedValue([
      {
        id: 'cat-politics',
        sort: 10,
        translations: [
          { locale: 'es', slug: 'politica', label: 'Política', description: null },
          { locale: 'en', slug: 'politics', label: 'Politics', description: null },
        ],
      },
      {
        id: 'cat-economy',
        sort: 20,
        translations: [
          { locale: 'es', slug: 'economia', label: 'Economía', description: null },
        ],
      },
    ]);

    const res = await service.list(
      { page: 1, limit: 20 },
      { requested: 'en', resolved: 'en', fallback: false },
    );

    expect(res.data.map((item) => [item.slug, item.label, item.fallback])).toEqual([
      ['politics', 'Politics', false],
      ['economia', 'Economía', true],
    ]);
    expect(res.fallback).toBe(true);
  });

  it('computes pagination offsets and an explicit empty page', async () => {
    countPublished.mockResolvedValue(0);
    listPublished.mockResolvedValue([]);

    const res = await service.list(
      { page: 2, limit: 20 },
      { requested: 'es', resolved: 'es', fallback: false },
    );

    expect(listPublished).toHaveBeenCalledWith(20, 20);
    expect(res.meta).toMatchObject({ page: 2, limit: 20, total: 0, totalPages: 1 });
    expect(res.data).toEqual([]);
    expect(res.fallback).toBe(false);
  });
});
