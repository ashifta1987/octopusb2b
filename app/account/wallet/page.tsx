import { Suspense } from 'react';
import { WalletView } from '@/components/account/wallet-view';
import { PageSkeleton } from '@/components/shell/skeletons';

export const metadata = { title: 'Wallet' };

type SP = Promise<{ currency?: string; from?: string; to?: string; type?: string }>;

async function Content({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  return <WalletView next="/account/wallet" searchParams={sp} />;
}

/** Multi-currency customer wallet (shared with the Dropship shell). */
export default function WalletPage({ searchParams }: { searchParams: SP }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Content searchParams={searchParams} />
    </Suspense>
  );
}
