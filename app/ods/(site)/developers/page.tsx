import type { Metadata } from 'next';
import { buttonClass } from '@octopus/ui/styles';
import { OdsExplainerPage } from '../_components/explainer-page';

export const metadata: Metadata = {
  title: 'API and integrations — connect your shop or ERP',
  description: 'The Octopus B2B REST API: products, RFQs, quotes, orders, shipments and wallet, with OAuth, webhooks, an OpenAPI spec and a Postman collection.',
  alternates: { canonical: '/developers' },
};

export default function DevelopersPage() {
  return (
    <OdsExplainerPage
      name="API and integrations"
      h1="Connect your shop or ERP to Octopus B2B"
      intro="Send orders from your systems, pull product data and get webhooks when quotes arrive or shipments move. Create API keys in your account."
      next="/account/developer"
      points={[
        ['REST API', 'Products, categories, RFQs, quotes, orders, service requests, shipments and wallet under /api/v1.'],
        ['Webhooks', 'Get notified when a quote arrives, an order changes status or a shipment is updated.'],
        ['OAuth and API keys', 'Use a key for your own systems or OAuth to connect an app on behalf of your team.'],
        ['Test keys first', 'Build against test keys; live keys unlock after your company is verified.'],
        ['Shop connectors', 'Store connection: coming soon — upload orders as a sheet meanwhile. Shopify and WooCommerce first.'],
      ]}
      extra={
        <div className="mt-8 flex flex-wrap gap-3">
          <a href="/api/v1/openapi.json" className={buttonClass('secondary')}>
            OpenAPI spec (JSON)
          </a>
          <a href="/api/v1/postman.json" className={buttonClass('secondary')}>
            Postman collection
          </a>
        </div>
      }
    />
  );
}
