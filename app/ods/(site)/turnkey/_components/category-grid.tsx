import Image from 'next/image';
import Link from 'next/link';
import { getTurnkeyCatalogue } from '@/lib/turnkey/catalogue';
import { TK_CATEGORY_TILES, tileImageSrc } from '@/lib/turnkey/category-grid';
import { Container } from '../../_components/blocks';

/** /turnkey category grid: image, category name, project count; each tile opens the catalogue filtered to it. */
export async function TurnkeyCategoryGrid() {
  const { projects } = await getTurnkeyCatalogue();
  const counts = new Map<string, number>();
  for (const p of projects) counts.set(p.category, (counts.get(p.category) ?? 0) + 1);

  return (
    <section aria-labelledby="tk-cat-h" className="bg-ods-canvas py-12" data-testid="tk-category-grid">
      <Container>
        <h2 id="tk-cat-h" className="m-0 text-ods-h1 font-bold text-ods-navy">
          Browse by category
        </h2>
        <ul className="m-0 mt-6 grid list-none grid-cols-1 gap-4 p-0 ods-tablet:grid-cols-2 ods-desktop:grid-cols-4">
          {TK_CATEGORY_TILES.map((t) => {
            const n = counts.get(t.category) ?? 0;
            const src = tileImageSrc(t);
            return (
              <li key={t.category} className="flex min-w-0">
                <Link
                  href={`/turnkey/catalogue?category=${encodeURIComponent(t.category)}#projects`}
                  data-testid="tk-category-tile"
                  data-category={t.category}
                  className="flex w-full flex-col overflow-hidden rounded-ods-card border border-ods-line bg-ods-surface no-underline shadow-ods-card transition-colors hover:border-ods-blue"
                >
                  {src ? (
                    <Image
                      src={src}
                      alt={`${t.category} turnkey projects`}
                      width={560}
                      height={374}
                      quality={80}
                      loading="lazy"
                      sizes="(max-width:768px) 50vw, 280px"
                      className="block aspect-[560/374] h-auto w-full object-cover"
                    />
                  ) : (
                    <span aria-hidden className="block aspect-[560/374] w-full bg-ods-canvas" />
                  )}
                  <span className="flex flex-1 flex-col gap-1 p-ods-pad-card">
                    <span className="text-ods-body leading-snug font-bold text-ods-navy">{t.category}</span>
                    <span className="text-ods-small text-ods-slate tabular-nums">
                      {n} project{n === 1 ? '' : 's'}
                    </span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
        <p className="m-0 mt-6">
          <Link href="/turnkey/catalogue" className="inline-flex min-h-11 items-center font-semibold text-ods-navy underline underline-offset-4">
            Browse all {projects.length || ''} projects →
          </Link>
        </p>
      </Container>
    </section>
  );
}
