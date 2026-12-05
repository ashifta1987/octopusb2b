import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { paymentChoices, payLaterChoice, computeOrderPayState } from '@/app/ods/account/orders/_lib/order-logic';

describe('SRC-002 · Sourcing order payment protection does not deadlock remaining 70% balance', () => {
  const opts = [
    { option: 'pay_now', enabled: true, min_amount_cents: 0, max_amount_cents: null },
    { option: 'payment_protection', enabled: true, min_amount_cents: 0, max_amount_cents: null },
    { option: 'pay_later', enabled: true, min_amount_cents: 0, max_amount_cents: null },
  ];
  const credit = {
    eligible: true,
    available_cents: 500000,
    credit_limit_cents: 500000,
    unpaid_invoices_cents: 0,
    reserved_cents: 0,
    net_days: 30,
  };

  it('at deposit_pending funded with a 30% hold, deposit is covered (blockingHold=true, amountToPay=0)', () => {
    const state = computeOrderPayState({
      due: null,
      totalCents: 100000,
      paidCents: 0,
      activeHeldCents: 30000,
    });
    expect(state).toEqual({ amountToPay: 0, blockingHold: true });
  });

  it('at balance_pending after 30% deposit hold is RELEASED (held=0, paid=30000), remaining 70% (70000) is payable via all options', () => {
    const state = computeOrderPayState({
      due: { purpose: 'balance', amount: 70000 },
      totalCents: 100000,
      paidCents: 30000,
      activeHeldCents: 0,
    });
    expect(state).toEqual({ amountToPay: 70000, blockingHold: false });

    const choices = paymentChoices({
      dueAmount: state.amountToPay,
      amountCents: state.amountToPay,
      walletEnabled: true,
      hasHold: state.blockingHold,
      hasReservation: false,
      options: opts,
      hasProvider: true,
      cancelled: false,
    });
    expect(choices).toEqual({
      wallet: true,
      online: true,
      protection: true,
      protectionWallet: true,
      protectionOnline: true,
    });

    const later = payLaterChoice({
      amountCents: state.amountToPay,
      options: opts,
      credit,
      hasHold: state.blockingHold,
      reservationReserved: false,
      cancelled: false,
    });
    expect(later).toEqual({ show: true, allowed: true });
  });

  it('at balance_pending while 30% deposit hold is STILL HELD (held=30000, paid=0), remaining 70% (70000) is still payable', () => {
    const state = computeOrderPayState({
      due: { purpose: 'balance', amount: 100000 },
      totalCents: 100000,
      paidCents: 0,
      activeHeldCents: 30000,
    });
    expect(state).toEqual({ amountToPay: 70000, blockingHold: false });
  });

  it('when active hold covers the full balance (held=100000, paid=0), blockingHold is true and amountToPay is 0', () => {
    const state = computeOrderPayState({
      due: { purpose: 'balance', amount: 100000 },
      totalCents: 100000,
      paidCents: 0,
      activeHeldCents: 100000,
    });
    expect(state).toEqual({ amountToPay: 0, blockingHold: true });
  });

  it('classic and ODS UI pages allow balance payment when amountToPay > 0 despite an existing deposit hold', () => {
    const root = process.cwd();
    const loaders = fs.readFileSync(path.join(root, 'app/ods/account/orders/_lib/loaders.ts'), 'utf8');
    const orderPayment = fs.readFileSync(path.join(root, 'app/ods/account/orders/_components/order-payment.tsx'), 'utf8');
    const classicOrder = fs.readFileSync(path.join(root, 'app/account/orders/[id]/page.tsx'), 'utf8');
    const choose = fs.readFileSync(path.join(root, 'components/account/choose-how-to-pay.tsx'), 'utf8');
    expect(loaders).toMatch(/computeOrderPayState/);
    expect(orderPayment).toMatch(/!p\.blockingHold|p\.choices\.wallet \|\| p\.choices\.online/);
    expect(classicOrder).toMatch(/computeOrderPayState/);
    expect(choose).toMatch(/existingHold[\s\S]*amountCents\s*<=\s*0|amountCents\s*>\s*0/);
  });
});
