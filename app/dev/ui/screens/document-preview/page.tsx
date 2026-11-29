import { Suspense } from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { OdsThemeRoot } from '@octopus/ui/theme-root';
import { isStaging } from '@/lib/core/account';

export const metadata: Metadata = {
  title: 'Document HTML preview · UAE entity & VAT (staging)',
  robots: { index: false, follow: false },
};

const STATES = [
  ['proforma-ae', 'UAE Proforma Invoice (5% VAT)'],
  ['tax-invoice-ae', 'UAE Tax Invoice (5% VAT)'],
  ['tax-invoice-export', 'UAE Tax Invoice (0% Zero-rated export)'],
  ['sz-legacy', 'Historical SZ Invoice (preserved)'],
] as const;

type SP = Promise<Record<string, string | string[] | undefined>>;

export default function DocumentPreviewFixturePage({ searchParams }: { searchParams: SP }) {
  if (!isStaging()) notFound();
  return (
    <OdsThemeRoot density="comfortable" className="min-h-screen bg-ods-canvas p-6">
      <Suspense fallback={<div aria-busy="true" className="min-h-screen" />}>
        <Content searchParams={searchParams} />
      </Suspense>
    </OdsThemeRoot>
  );
}

async function Content({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const raw = Array.isArray(sp.kind) ? sp.kind[0] : sp.kind;
  const kind = STATES.find(([k]) => k === raw)?.[0] ?? 'proforma-ae';
  return (
    <div className="mx-auto max-w-ods-content space-y-4">
      <nav aria-label="Document preview states" data-testid="doc-preview-nav" className="rounded-ods-card border border-ods-line bg-ods-surface p-4">
        <div className="text-ods-small font-semibold text-ods-navy">Sample documents · design &amp; VAT review (staging only):</div>
        <div className="mt-2 flex flex-wrap gap-3 text-ods-small">
          {STATES.map(([k, label]) => (
            <Link
              key={k}
              href={`/dev/ui/screens/document-preview?kind=${k}`}
              aria-current={k === kind ? 'page' : undefined}
              className={k === kind ? 'font-bold text-ods-navy underline underline-offset-4' : 'text-ods-blue underline underline-offset-4'}
            >
              {label}
            </Link>
          ))}
          <a href={`/dev/ui/screens/document-preview/html?kind=${kind}`} className="ms-auto font-semibold text-ods-blue underline underline-offset-4">
            Open raw HTML
          </a>
        </div>
      </nav>
      <iframe
        title="Document HTML preview"
        src={`/dev/ui/screens/document-preview/html?kind=${kind}`}
        className="h-[1120px] w-full rounded-ods-card border border-ods-line bg-white"
      />
    </div>
  );
}
