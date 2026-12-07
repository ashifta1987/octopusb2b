import { Suspense } from 'react';
import type { Metadata } from 'next';
import { submitTransfer } from '@/app/account/wallet/actions';
import type { SearchParamsRecord } from '../orders/_lib/commerce-format';
import { parseWalletFilterParams, parseWalletParams } from './_lib/wallet-logic';
import { loadWallet } from './_lib/loaders';
import { WalletPageView } from './_components/wallet-view';

export const metadata: Metadata = { title: 'Wallet', robots: { index: false, follow: false } };

/**
 * ODS /account/wallet — URL state: ?view=available|held|due, ?period=month|quarter|year, ?currency=&from=&to=&type=.
 * Multi-currency balances from my_wallet_balances, statement via my_wallet_statement(+summary),
 * explicit opt-in auto-debit controls, low-balance alerts, failed-charge recovery, and holds.
 */
export default function OdsWalletPage({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
  return (
    <Suspense fallback={<WalletPageView state={parseWalletParams({})} status="loading" />}>
      <Content searchParams={searchParams} />
    </Suspense>
  );
}

async function Content({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
  const sp = await searchParams;
  const state = parseWalletParams(sp);
  const filters = parseWalletFilterParams(sp);
  const wallet = await loadWallet(state.period, filters);
  return <WalletPageView state={state} status="ready" wallet={wallet} submitTransfer={submitTransfer} />;
}
