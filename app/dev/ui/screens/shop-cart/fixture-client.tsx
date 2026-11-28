'use client';

import dynamic from 'next/dynamic';
import { useState } from 'react';
import type { CartView } from '@/app/ods/shop/_lib/cart-types';

const MiniCart = dynamic(() => import('@/app/ods/shop/_components/mini-cart-drawer').then((m) => m.MiniCart));

/** Fixture only: the mini-cart drawer open on load (state "mini-cart"), closable. Sample data. */
export function FixtureMiniCart({ cart, added }: { cart: CartView; added: string }) {
  const [open, setOpen] = useState(true);
  return open ? <MiniCart open onClose={() => setOpen(false)} cart={cart} added={added} /> : null;
}
