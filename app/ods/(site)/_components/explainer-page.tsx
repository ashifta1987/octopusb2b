import Link from 'next/link';
import type { ReactNode } from 'react';
import { Card } from '@octopus/ui/components/card';
import { buttonClass } from '@octopus/ui/styles';
import { Container, FinalCta } from './blocks';
import { PageHeader } from './page-header';

export type OdsExplainerProps = {
  name: string;
  h1: string;
  intro: string;
  points: [string, string][];
  next: string;
  extra?: ReactNode;
};

/**
 * ODS public explainer (/developers, /wallet, /assistant): PageHeader + point cards + sign-in links.
 * Keeps `data-testid="explainer-signin"` and exact query `/login?next=...`.
 */
export function OdsExplainerPage({ name, h1, intro, points, next, extra }: OdsExplainerProps) {
  return (
    <>
      <PageHeader title={h1} intro={intro} crumbs={[{ label: 'Home', href: '/' }, { label: name }]}>
        <div className="mt-6 flex flex-wrap gap-3">
          <Link href={`/login?next=${encodeURIComponent(next)}`} className={buttonClass('primary')} data-testid="explainer-signin">
            Sign in to use it
          </Link>
          <Link href={`/signup?next=${encodeURIComponent(next)}`} className={buttonClass('secondary')}>
            Create a free account
          </Link>
        </div>
      </PageHeader>
      <section aria-labelledby="highlights-h" className="bg-ods-canvas py-12">
        <Container>
          <h2 id="highlights-h" className="sr-only">
            Key features
          </h2>
          <ul className="grid gap-4 ods-tablet:grid-cols-2 ods-desktop:grid-cols-3">
            {points.map(([title, body]) => (
              <li key={title} className="flex min-w-0">
                <Card as="article" className="flex-1" title={title} headingLevel={3}>
                  <p className="m-0 text-ods-table text-ods-slate">{body}</p>
                </Card>
              </li>
            ))}
          </ul>
          {extra}
        </Container>
      </section>
      <FinalCta />
    </>
  );
}
