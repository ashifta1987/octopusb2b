'use client';
// ODS T9 · Staging-only test order intake screen (Part A Dropship staff).
import { useState, useTransition } from 'react';
import { Send } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { Field } from '@octopus/ui/components/field';
import { Input, Select } from '@octopus/ui/components/input';
import { createTestOrderAction } from '@/app/office/dropship/test-order/actions';
import { DsFeedback, DsPanel, SalesPageHead } from './ds-ods-ui';

const COUNTRIES = ['AE', 'SA', 'US', 'GB', 'DE', 'FR', 'NL', 'AU', 'CA', 'SG', 'KW', 'QA', 'BH', 'OM'];

export function TestOrderScreen({ merchants }: { merchants: { id: string; name: string; status: string }[] }) {
  const [f, setF] = useState({
    org_id: merchants[0]?.id ?? '',
    external_order_id: '',
    model_no: 'DS-000001-01',
    qty: '1',
    buyer_price: '24.99',
    other_items: '0',
    risk: 'low',
    address_check: 'ok',
    address_issue: '',
    buyer_name: 'Test Buyer',
    line1: '12 Marina Walk',
    city: 'Dubai',
    postcode: '',
    country: 'AE',
  });
  const [res, setRes] = useState<{ ok: boolean; message: string } | null>(null);
  const [pending, start] = useTransition();

  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setF((x) => ({ ...x, [k]: e.target.value }));

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setRes(null);
    start(async () => {
      setRes(
        await createTestOrderAction({
          ...f,
          qty: Number(f.qty),
          other_items: Number(f.other_items),
          risk: f.risk as 'low' | 'medium' | 'high',
          address_check: f.address_check as 'ok' | 'failed',
        }),
      );
    });
  }

  return (
    <div className="grid min-w-0 gap-4" data-testid="ds-test-order">
      <SalesPageHead
        crumbs={[{ label: 'Dropshipping', href: '/office/dropship' }, { label: 'Test order (staging)' }]}
        title="Test order (staging)"
        subtitle="Creates a store order for a merchant through the same intake the store connection will use. Staging only; the order is marked as a test."
      />

      <DsFeedback
        msg={res ? { ok: res.ok, text: `${res.ok ? 'Order sent to intake: ' : 'Not created: '}${res.message}` } : null}
        testId="test-order-result"
      />

      <DsPanel title="Order payload" subtitle="Sent through ds_test_order_create → ds_order_intake_core">
        <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Field label="Merchant" id="to-merchant">
              <Select value={f.org_id} onChange={set('org_id')}>
                {merchants.map((m) => (
                  <option key={m.id} value={m.id}>{`${m.name}${m.status !== 'on' ? ` (${m.status})` : ''}`}</option>
                ))}
              </Select>
            </Field>
          </div>
          <Field label="Store order number (optional)" id="to-ext-id" hint="Same number twice = duplicate, ignored.">
            <Input value={f.external_order_id} onChange={set('external_order_id')} />
          </Field>
          <Field label="DS variant model no." id="to-model-no">
            <Input value={f.model_no} onChange={set('model_no')} />
          </Field>
          <Field label="Quantity" id="to-qty">
            <Input type="number" min={1} max={50} value={f.qty} onChange={set('qty')} />
          </Field>
          <Field label="Price the buyer paid, each (US$)" id="to-buyer-price" hint="Customs declares what the buyer paid; an order without it is refused.">
            <Input inputMode="decimal" value={f.buyer_price} onChange={set('buyer_price')} />
          </Field>
          <Field label="Items not from Octopus" id="to-other-items">
            <Input type="number" min={0} max={20} value={f.other_items} onChange={set('other_items')} />
          </Field>
          <Field label="Store risk rating" id="to-risk">
            <Select value={f.risk} onChange={set('risk')}>
              <option value="low">Low</option>
              <option value="medium">Medium</option>
              <option value="high">High</option>
            </Select>
          </Field>
          <Field label="Store address check" id="to-address-check">
            <Select value={f.address_check} onChange={set('address_check')}>
              <option value="ok">Passed</option>
              <option value="failed">Failed</option>
            </Select>
          </Field>
          <div className="sm:col-span-2">
            <Field label="Address check message" id="to-address-issue">
              <Input value={f.address_issue} onChange={set('address_issue')} />
            </Field>
          </div>
          <Field label="Buyer name" id="to-buyer-name">
            <Input value={f.buyer_name} onChange={set('buyer_name')} />
          </Field>
          <Field label="Street address" id="to-line1">
            <Input value={f.line1} onChange={set('line1')} />
          </Field>
          <Field label="City" id="to-city">
            <Input value={f.city} onChange={set('city')} />
          </Field>
          <Field label="Postcode" id="to-postcode">
            <Input value={f.postcode} onChange={set('postcode')} />
          </Field>
          <Field label="Country" id="to-country">
            <Select value={f.country} onChange={set('country')}>
              {COUNTRIES.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </Select>
          </Field>
          <div className="pt-2 sm:col-span-2">
            <Button
              type="submit"
              intent="create"
              appearance="solid"
              iconStart={Send}
              loading={pending}
              disabled={pending || !f.org_id}
              disabledReason={!f.org_id ? 'No Dropship merchant yet.' : undefined}
              data-testid="test-order-submit"
            >
              Send to intake
            </Button>
          </div>
        </form>
      </DsPanel>
    </div>
  );
}
