import type { Metadata, Viewport } from 'next';
import { Jost, Rubik } from 'next/font/google';
import { block, getSiteContent } from '@/lib/content';
import { getCurrencyContext } from '@/lib/currency';
import { withCurrency } from '@/lib/format';
import { revealTimeout } from '@/lib/password-reveal';
import { PasswordRevealProvider } from '@/components/password/password-input';
import { BRAND } from '@/lib/brand';
import { OG_DEFAULT } from '@/lib/og';
import './globals.css';

// ADDON-46 fonts (brand guidelines p.7–8): Degular Display (headings) / Degular (text) / Futura (labels). Until the licences arrive:
// Figtree stands in for Degular (text), Plus Jakarta Sans for Degular Display (headings), Jost for Futura (labels).
// Each one is a CSS variable, so swapping in licensed Degular later is a one-line change here (next/font/local).
// Owner 27 Nov: Rubik everywhere — headings ExtraBold/Black (800–900), body and buttons Regular–Bold (400–700).
const text = Rubik({ subsets: ['latin'], variable: '--font-text', weight: ['400', '500', '600', '700', '800', '900'], display: 'swap' });
const label = Jost({ subsets: ['latin'], variable: '--font-label', weight: ['500', '600'], display: 'swap' });

/** Default title/description come from CMS (company profile + home copy with the active {currency}), SPEC §8.4 / §15.1. */
export async function generateMetadata(): Promise<Metadata> {
  const [{ blocks, company }, ctx] = await Promise.all([getSiteContent(), getCurrencyContext()]);
  const brand = company?.brand ?? company?.legal_name ?? '';
  // ADDON-44-D (audit 19): site description names every service; editable as content block `site.description`.
  const description = withCurrency(block(blocks, 'site.description', 'Source from verified factories in China, put your brand on proven products, dropship to your customers and store stock near your buyers. Paid from your US dollar wallet.'), ctx.currency).slice(0, 200);
  const title = [brand, company?.tagline].filter(Boolean).join(' · ');
  return {
    // og:image / twitter:image resolve against the live site so link previews always get an absolute https URL
    metadataBase: new URL('https://www.hostoctopus.com'),
    title: { default: title, template: `%s · ${brand}` },
    description,
    // Link previews (WhatsApp, LinkedIn): pages without their own Open Graph image inherit og-home.jpg (lib/og.ts).
    openGraph: { type: 'website', siteName: brand || undefined, title, description, images: [OG_DEFAULT] },
    twitter: { card: 'summary_large_image', title, description, images: [OG_DEFAULT] },
    // brand kit: favicon / apple-touch / manifest icons from public/brand
    icons: { icon: [{ url: '/brand/favicon-32.png', sizes: '32x32', type: 'image/png' }], apple: [{ url: '/brand/apple-touch-icon-180.png', sizes: '180x180' }] },
    manifest: '/manifest.webmanifest',
  };
}

/** Browser UI colour = Octopus Ink (brand kit). */
export const viewport: Viewport = { themeColor: BRAND.ink };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // ADDON-25: how long a revealed password stays visible (site_settings auth.password_reveal_timeout_s, cached)
  const { settings } = await getSiteContent();
  return (
    <html lang="en" className={`${text.variable} ${label.variable}`}>
      <body className="antialiased">
        <PasswordRevealProvider timeoutS={revealTimeout(settings['auth.password_reveal_timeout_s'])}>{children}</PasswordRevealProvider>
      </body>
    </html>
  );
}
