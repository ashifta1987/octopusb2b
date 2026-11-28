'use client';

import dynamic from 'next/dynamic';
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import type { CartView } from '../_lib/cart-types';

const LazyMiniCart = dynamic(() => import('./mini-cart-drawer').then((m) => m.MiniCart), { ssr: false });
export { MiniCart, type MiniCartProps } from './mini-cart-drawer';

/**
 * ODS T5a · Mini-cart (Part 5.8 "Mini-cart drawer", States-Cart "Added to cart (side panel)").
 *  - `MiniCartProvider` (mounted once by the Shop layout): holds the latest CartView returned by any cart action, so the
 *    header Cart (n) and the BottomNav count follow every add without a reload, and opens the drawer after an add.
 *  - `useMiniCart()` → { cart, show(cart, added?), sync(cart), close } | null (null outside the provider, e.g. fixtures).
 *  - `MiniCart` (presentational): 380 px Drawer — code-split dynamically so initial shop load doesn't bundle Drawer/Modal.
 */

type MiniCartCtx = {
  cart: CartView | null;
  /** Replace the cart (after any action) and open the drawer with an optional "… added" line. */
  show: (cart: CartView, added?: string | null) => void;
  /** Replace the cart without opening anything (the cart page after its own actions). */
  sync: (cart: CartView) => void;
  close: () => void;
};

const Ctx = createContext<MiniCartCtx | null>(null);

export function useMiniCart(): MiniCartCtx | null {
  return useContext(Ctx);
}

export function MiniCartProvider({ children }: { children: ReactNode }) {
  const [cart, setCart] = useState<CartView | null>(null);
  const [open, setOpen] = useState(false);
  const [everOpened, setEverOpened] = useState(false);
  const [added, setAdded] = useState<string | null>(null);
  const show = useCallback((c: CartView, a?: string | null) => {
    setCart(c);
    setAdded(a ?? null);
    setEverOpened(true);
    setOpen(true);
  }, []);
  const sync = useCallback((c: CartView) => setCart(c), []);
  const close = useCallback(() => setOpen(false), []);
  const value = useMemo(() => ({ cart, show, sync, close }), [cart, show, sync, close]);
  return (
    <Ctx.Provider value={value}>
      {children}
      {cart && everOpened ? <LazyMiniCart open={open} onClose={close} cart={cart} added={added} /> : null}
    </Ctx.Provider>
  );
}
