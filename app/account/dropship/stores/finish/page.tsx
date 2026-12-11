import { Suspense } from 'react';
import { DsPageHeader, DsNotice, DsCard, DsButton } from '@/components/dropship-ui';
import { requireDropshipV2Merchant } from '@/lib/dropship';
import { finishShopifyConnect } from './actions';

export const metadata = {
  title: 'Connect your Shopify store · Octopus Dropship',
  robots: { index: false, follow: false },
};

const SHOP_RE = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;

/** Plain words for what went wrong; the codes come from the Shopify app or the database. */
const MESSAGES: Record<string, string> = {
  RECEIPT_EXPIRED:
    'That connection link has expired. Open Octopus Dropship in your Shopify admin and press Continue again.',
  RECEIPT_INVALID:
    'That connection link is not valid. Open Octopus Dropship in your Shopify admin and press Continue again.',
  NOT_INSTALLED:
    'Octopus Dropship is no longer installed on that store. Install it again in Shopify, then come back.',
  SHOP_INVALID: 'That does not look like a .myshopify.com address.',
  SHOP_MISMATCH: 'The store details did not match the store you came from. Please start again from Shopify.',
  ALREADY_LINKED: 'That store is already connected to a different Octopus account.',
  PLAN_LIMIT: 'Your plan does not allow another connected store. Disconnect one, or change your plan.',
  NO_COMPANY: 'Your account is not attached to a company yet.',
  APP_UNREACHABLE: 'We could not reach the Shopify app just now. Please try again in a moment.',
  NOT_CONFIGURED: 'This is not set up on our side yet. Please contact support.',
  ACTIVATE_FAILED: 'The store could not be connected. Please try again.',
  CLAIM_REFUSED: 'Shopify would not confirm that install. Please start again from Shopify.',
  CLAIM_INVALID: 'The Shopify app sent store details we could not accept. Please start again from Shopify, or contact support.',
  NO_TOKEN: 'Octopus Dropship has no working access to that store. Install it again in Shopify, then come back.',
  SHOP_UNREADABLE: 'We could not read that store from Shopify just now. Please try again in a moment.',
  FEATURE_OFF: 'Store connections are not switched on for your account yet.',
  ROLE_FORBIDDEN: 'Your team role can\u2019t connect stores. Ask the account owner or a manager.',
  ACCESS_CHECK_FAILED: 'We could not check your permissions just now. Please try again in a moment.',
};

async function Guarded({
  searchParams,
}: {
  searchParams: Promise<{ receipt?: string; shop?: string; error?: string }>;
}) {
  const { session } = await requireDropshipV2Merchant('/account/dropship/stores');

  // Next 16: searchParams is a Promise. Reading it without awaiting silently
  // yields undefined for every field, which looked like "no receipt sent".
  const sp = await searchParams;
  const receipt = (sp.receipt ?? '').trim();
  const shop = (sp.shop ?? '').trim().toLowerCase();
  const error = (sp.error ?? '').trim();
  const companyName = session.org?.name ?? 'your company';

  const usable = Boolean(receipt) && receipt.length <= 1024 && SHOP_RE.test(shop);

  return (
    <div className="flex flex-col gap-5">
      <DsPageHeader
        title="Connect your Shopify store"
        subtitle="One last step, so we know which company this store belongs to."
        icon="store"
      />

      {error && (
        <DsNotice tone="bad" title="That did not work" testId="finish-error">
          <p>{MESSAGES[error] ?? 'Something went wrong connecting that store. Please try again.'}</p>
        </DsNotice>
      )}

      {!usable ? (
        <DsNotice tone="info" title="Start from Shopify" testId="finish-no-receipt">
          <p>
            To connect a store, open the Octopus Dropship app inside your Shopify admin and press
            Continue to Octopus. That carries the details we need over to this page.
          </p>
        </DsNotice>
      ) : (
        <DsCard title="Confirm the connection" icon="store">
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1">
              <div className="ds-mut text-[13px]">Shopify store</div>
              <div className="text-[15px] font-semibold text-ink" data-testid="finish-shop">
                {shop}
              </div>
            </div>
            <div className="flex flex-col gap-1">
              <div className="ds-mut text-[13px]">Will be connected to</div>
              <div className="text-[15px] font-semibold text-ink" data-testid="finish-company">
                {companyName}
              </div>
            </div>

            <p className="ds-mut m-0 text-[13px]">
              Once connected, products you push appear in this store, and orders for Octopus items
              come back to us to pack and ship.
            </p>

            {/* The organisation is taken from your signed-in session when this is
                submitted — never from anything carried in the link. */}
            <form action={finishShopifyConnect} className="flex flex-wrap items-center gap-3 pt-1">
              <input type="hidden" name="receipt" value={receipt} />
              <input type="hidden" name="shop" value={shop} />
              <DsButton type="submit" variant="primary" icon="store" testId="finish-confirm-btn">
                Connect this store
              </DsButton>
            </form>
          </div>
        </DsCard>
      )}
    </div>
  );
}

export default function Page({
  searchParams,
}: {
  searchParams: Promise<{ receipt?: string; shop?: string; error?: string }>;
}) {
  return (
    <Suspense fallback={<div className="ds-card">Loading…</div>}>
      <Guarded searchParams={searchParams} />
    </Suspense>
  );
}
