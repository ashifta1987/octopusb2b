import { Figtree, Inter, Jost } from 'next/font/google';

/**
 * ODS 1.0 font: Inter 400/500/600/700 (Part 2.2), with tabular figures available for numbers and money.
 * Exposed only as the CSS variable --font-ods-inter, which tokens.css reads inside [data-theme="ods"] (--ods-font).
 * The class is put on ODS roots by <OdsThemeRoot>, never on <html>, so the current Rubik site does not load or
 * preload Inter while the ods_theme_v1 flag is off.
 */
export const odsInter = Inter({
  subsets: ['latin'],
  variable: '--font-ods-inter',
  display: 'swap',
});

/**
 * Public site v2 (brand system v1): Figtree stands in for Degular / Degular Display and Jost for Futura, until the
 * licences arrive; swap these two calls for next/font/local then. Exposed only as CSS variables, put on the
 * [data-brand="site"] wrapper in app/ods/(site)/layout.tsx and read by packages/ui/src/brand-site.css. The Shop,
 * My account and Back Office keep Inter.
 */
export const siteText = Figtree({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700', '800'],
  variable: '--font-site-text',
  display: 'swap',
});

export const siteLabel = Jost({
  subsets: ['latin'],
  weight: ['500', '600'],
  variable: '--font-site-label',
  display: 'swap',
});
