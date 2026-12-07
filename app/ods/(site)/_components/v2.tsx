import type { ReactNode } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { AlertTriangle, ArrowRight, Check, ChevronDown, ChevronRight, Globe, Info, MessageCircle } from 'lucide-react';
import { cx } from '@octopus/ui/cx';
import { Icon } from '@octopus/ui/icon';
import type { SiteSettings } from '@/lib/ods-site';
import { SITE_SERVICES } from './services';

/*
 * Public site v2 building blocks (design/site-v2, brand.css), server components. Colours only through the brand
 * utilities (bg-ink → var(--ink), text-coral-text, bg-tint, border-line …) and the ODS aliases scoped by brand-site.css.
 * Ink surfaces carry data-surface="ink" so the focus ring switches to the on-Ink colour.
 */

export function Wrap({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx('mx-auto w-full max-w-[1200px] px-5 min-[761px]:px-10', className)}>{children}</div>;
}

type Tone = 'pearl' | 'white' | 'ink';
const toneCls: Record<Tone, string> = {
  pearl: 'bg-pearl',
  white: 'bg-white',
  ink: 'bg-ink text-on-ink',
};

/** `.sec` + `.sec-head`: label, H2 (guide scale), lede. */
export function Sec({
  id,
  tone = 'pearl',
  label,
  title,
  lede,
  children,
}: {
  id: string;
  tone?: Tone;
  label: string;
  title: string;
  lede?: ReactNode;
  children?: ReactNode;
}) {
  const ink = tone === 'ink';
  return (
    <section id={id} aria-labelledby={`${id}-t`} data-surface={ink ? 'ink' : undefined} className={cx('scroll-mt-24 py-14 min-[761px]:py-22', toneCls[tone])}>
      <Wrap>
        <div className="max-w-[680px]">
          <span className={cx('site-label block', ink ? 'text-on-ink-link' : 'text-muted')}>{label}</span>
          <h2 id={`${id}-t`} className={cx('site-h2 mt-2.5', ink ? 'text-white' : 'text-ink')}>
            {title}
          </h2>
          {lede ? <p className={cx('mt-3.5 text-[18px] leading-[1.55]', ink ? 'text-on-ink' : 'text-muted')}>{lede}</p> : null}
        </div>
        {children ? <div className="mt-9 min-[761px]:mt-12">{children}</div> : null}
      </Wrap>
    </section>
  );
}

/** Full-bleed photo hero with Ink veil and the four-item fact strip. */
export function Hero({
  img,
  eyebrow,
  title,
  lede,
  ctas,
  note,
  facts,
}: {
  img: { src: string; alt: string };
  eyebrow: string;
  title: string;
  lede: string;
  ctas: ReactNode;
  note: string;
  facts: { big: string; small: string }[];
}) {
  return (
    <section aria-labelledby="hero-title" data-surface="ink" className="relative isolate overflow-hidden bg-ink text-on-ink">
      <Image src={img.src} alt={img.alt} fill priority sizes="100vw" quality={82} className="-z-20 object-cover" data-testid="home-hero-photo" />
      <div
        aria-hidden
        className="absolute inset-0 -z-10 bg-[color-mix(in_srgb,var(--ink)_84%,transparent)] min-[900px]:bg-[linear-gradient(90deg,color-mix(in_srgb,var(--ink)_95%,transparent)_0%,color-mix(in_srgb,var(--ink)_86%,transparent)_48%,color-mix(in_srgb,var(--ink)_42%,transparent)_100%)]"
      />
      <Wrap className="py-14 min-[761px]:py-24">
        <span className="site-label block text-on-ink-link">{eyebrow}</span>
        <h1 id="hero-title" className="site-h1 mt-3 max-w-[16ch] text-white">
          {title}
        </h1>
        <p className="mt-[18px] max-w-[54ch] text-[18px] leading-[1.55] text-on-ink">{lede}</p>
        <div className="mt-7 flex flex-wrap gap-3">{ctas}</div>
        <p className="mt-4 text-[13.5px] text-on-ink opacity-85">{note}</p>
        {facts.length ? (
          <ul
            className={cx(
              'mt-10 grid grid-cols-2 gap-px overflow-hidden rounded-[14px] border border-[color-mix(in_srgb,white_18%,transparent)] bg-[color-mix(in_srgb,white_18%,transparent)]',
              // an odd number of facts in two columns: the last one spans the row, so no empty box (one row from 860px)
              '[&>li:last-child:nth-child(odd)]:col-span-2 min-[860px]:[&>li:last-child:nth-child(odd)]:col-span-1',
              facts.length >= 4 ? 'min-[860px]:grid-cols-4' : facts.length === 3 ? 'min-[860px]:grid-cols-3' : '',
            )}
          >
            {facts.map((f) => (
              <li key={f.small} className="bg-ink p-[18px]">
                <strong className="site-num block text-[26px] leading-tight tracking-[-0.01em] text-white">{f.big}</strong>
                <span className="mt-1 block text-[13px] leading-[1.4] text-on-ink">{f.small}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </Wrap>
    </section>
  );
}

/** Data table (`.tbl`): scrolls inside its own box on narrow screens; first column is the row header. */
export function DataTable({ head, rows, hint, testId }: { head: readonly string[]; rows: string[][]; hint: string; testId?: string }) {
  return (
    <>
      <div data-testid={testId} tabIndex={0} role="region" aria-label={head.join(', ')} className="overflow-x-auto rounded-[14px] border border-line bg-white">
        <table className="w-full min-w-[720px] border-collapse text-[15px]">
          <thead>
            <tr>
              {head.map((h) => (
                <th key={h} scope="col" className="site-label border-b border-line px-4 py-3.5 text-start text-muted">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(([first, ...rest]) => (
              <tr key={first} className="group">
                <th scope="row" className="border-b border-fill px-4 py-3.5 text-start align-top font-bold text-ink group-last:border-b-0 group-hover:bg-tint-2">
                  {first}
                </th>
                {rest.map((c, i) => (
                  <td key={i} className="border-b border-fill px-4 py-3.5 align-top text-black group-last:border-b-0 group-hover:bg-tint-2">
                    {c}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-2.5 text-[13.5px] text-muted min-[1060px]:hidden">{hint}</p>
    </>
  );
}

/** "Importing goes wrong in six predictable ways" (home): the comparison table id stays for the e2e suite. */
export function ProblemTable({ head, rows, hint }: { head: readonly [string, string, string]; rows: [string, string, string][]; hint: string }) {
  return <DataTable head={head} rows={rows} hint={hint} testId="comparison-table" />;
}

/** The Octopus family: six cards, one logo only (services told apart by icon and name), facts from settings. */
export function FamilyGrid({
  settings,
  lines,
  rowLabels,
  more,
  note,
}: {
  settings: SiteSettings;
  lines: Record<string, string>;
  rowLabels: { minimum: string; you_pay: string; stock: string; good_for: string };
  more?: string;
  note?: string;
}) {
  return (
    <>
      <div className="grid grid-cols-1 gap-[18px] min-[700px]:grid-cols-2 min-[1000px]:grid-cols-3">
        {SITE_SERVICES.map((s) => {
          const f = settings.facts[s.slug];
          const rows: [string, string][] = [
            [rowLabels.minimum, f.minimum],
            [rowLabels.you_pay, f.you_pay_short],
            [rowLabels.stock, f.holds_stock],
            [rowLabels.good_for, f.best_for],
          ];
          return (
            <article key={s.slug} id={more ? s.slug : undefined} className="flex scroll-mt-24 flex-col overflow-hidden rounded-[14px] border border-line bg-white transition-[border-color,transform] duration-150 hover:-translate-y-0.5 hover:border-coral">
              <div className="flex items-center gap-[13px] px-[22px] pt-[22px]">
                <span aria-hidden className="grid size-[46px] shrink-0 place-items-center rounded-[10px] bg-tint text-coral-text">
                  <Icon icon={s.icon} size="xl" />
                </span>
                <h3 className="site-h3 text-ink">{s.name}</h3>
              </div>
              <div className="flex flex-1 flex-col px-[22px] pt-[18px] pb-6">
                <p className="text-[15px] leading-[1.55] text-muted">{lines[s.slug]}</p>
                <dl className="mt-4 border-t border-fill">
                  {rows.map(([k, v]) => (
                    <div key={k} className="flex justify-between gap-3.5 border-b border-fill py-[9px]">
                      <dt className="site-label shrink-0 text-muted">{k}</dt>
                      <dd className="text-end text-[14px] font-semibold text-black">{v}</dd>
                    </div>
                  ))}
                </dl>
                {more ? (
                  <Link href={s.href} className="group mt-4 inline-flex min-h-11 items-center gap-[7px] self-start font-bold text-coral-text">
                    {more}
                    <span className="sr-only">: {s.name}</span>
                    <Icon icon={ArrowRight} size="sm" className="transition-transform group-hover:translate-x-[3px] rtl:-scale-x-100" />
                  </Link>
                ) : null}
              </div>
            </article>
          );
        })}
      </div>
      {note ? <InfoNote className="mt-7">{note}</InfoNote> : null}
    </>
  );
}

/** Full-bleed photo band with an Ink fade (`.band`). */
export function PhotoBand({ id, img, alt, title, body, label }: { id: string; img: string; alt: string; title: string; body: string; label?: string }) {
  return (
    <section id={id} aria-labelledby={`${id}-t`} data-surface="ink" className="relative isolate grid min-h-[300px] scroll-mt-24 items-end overflow-hidden">
      <Image src={img} alt={alt} fill sizes="100vw" quality={75} loading="lazy" className="-z-20 object-cover" />
      <div aria-hidden className="absolute inset-0 -z-10 bg-[linear-gradient(180deg,transparent_25%,color-mix(in_srgb,var(--ink)_92%,transparent)_100%)]" />
      <Wrap className="py-9 text-on-ink">
        {label ? <span className="site-label mb-2.5 block text-on-ink-link">{label}</span> : null}
        <h2 id={`${id}-t`} className="site-h2 max-w-[22ch] text-white">
          {title}
        </h2>
        <p className="mt-2.5 max-w-[60ch]">{body}</p>
      </Wrap>
    </section>
  );
}

/** Teaching blocks: photo + explanation + takeaway, alternating sides on wide screens. */
export function TeachBlocks({
  blocks,
  onInk = false,
  startReversed = false,
}: {
  blocks: { img: string; alt: string; label: string; title: string; body: string[]; takeaway: string }[];
  onInk?: boolean;
  startReversed?: boolean;
}) {
  return (
    <div className="grid gap-14">
      {blocks.map((b, i) => (
        <div key={b.title} className="grid items-center gap-8 min-[900px]:grid-cols-2 min-[900px]:gap-14">
          <Image
            src={b.img}
            alt={b.alt}
            width={760}
            height={520}
            sizes="(min-width: 900px) 560px, 100vw"
            quality={75}
            loading="lazy"
            className={cx('h-auto w-full rounded-[14px]', (i + (startReversed ? 1 : 0)) % 2 === 1 && 'min-[900px]:order-2')}
          />
          <div>
            <span className={cx('site-label block', onInk ? 'text-on-ink-link' : 'text-coral-text')}>{b.label}</span>
            <h3 className={cx('site-h2 mt-2.5', onInk ? 'text-white' : 'text-ink')}>{b.title}</h3>
            {b.body.map((p, j) => (
              <p key={j} className={cx('text-[17px] leading-[1.6]', onInk ? 'text-on-ink' : 'text-muted', j === 0 ? 'mt-3.5' : 'mt-3')}>
                {p}
              </p>
            ))}
            <p className={cx('mt-5 rounded-[10px] px-[18px] py-4 text-[15px] font-semibold', onInk ? 'bg-[color-mix(in_srgb,white_10%,transparent)] text-white' : 'bg-tint text-ink')}>
              {b.takeaway}
            </p>
          </div>
        </div>
      ))}
    </div>
  );
}

/** "A trading company first": three photos pinned to one 4:3 ratio (the files are 16:9, 1:1 and 4:3). */
export function PeopleRow({ cards }: { cards: { img: string; alt: string; title: string; body: string }[] }) {
  return (
    <div className="grid grid-cols-1 gap-5 min-[700px]:grid-cols-2 min-[1000px]:grid-cols-3">
      {cards.map((c) => (
        <div key={c.title}>
          <div className="relative aspect-[4/3] w-full overflow-hidden rounded-[14px]">
            <Image src={c.img} alt={c.alt} fill sizes="(min-width: 1000px) 373px, (min-width: 700px) 50vw, 100vw" quality={75} loading="lazy" className="object-cover" />
          </div>
          <h3 className="site-h3 mt-4 text-white">{c.title}</h3>
          <p className="mt-2 text-on-ink">{c.body}</p>
        </div>
      ))}
    </div>
  );
}

/** Delivery countries as pills, from settings (honest empty state). */
export function CountryPills({ countries, empty, elsewhere, href = '/shipping#countries' }: { countries: string[]; empty: string; elsewhere: string; href?: string }) {
  const pill = 'inline-flex min-h-11 items-center gap-2 rounded-full border border-line bg-white px-4 text-[14.5px] font-semibold text-ink hover:border-ink';
  return (
    <ul className="flex flex-wrap gap-2.5">
      {countries.length ? (
        countries.map((c) => (
          <li key={c}>
            <Link href={href} className={pill}>
              <Icon icon={Globe} size="sm" className="text-coral-text" />
              {c}
            </Link>
          </li>
        ))
      ) : (
        <li className="self-center text-muted">{empty}</li>
      )}
      <li>
        <Link href="/contact" className={pill}>
          <Icon icon={MessageCircle} size="sm" className="text-coral-text" />
          {elsewhere}
        </Link>
      </li>
    </ul>
  );
}

/** FAQ (`.faq`): native details/summary, no client code. */
export function SiteFaq({ items }: { items: { q: string; a: string[] }[] }) {
  return (
    <div className="overflow-hidden rounded-[14px] border border-line bg-white">
      {items.map((f, i) => (
        <details key={f.q} className={cx('group', i > 0 && 'border-t border-fill')}>
          <summary className="flex min-h-11 cursor-pointer list-none items-center gap-3.5 px-[22px] py-[18px] text-[16px] font-bold text-ink hover:bg-pearl [&::-webkit-details-marker]:hidden">
            {f.q}
            <Icon icon={ChevronDown} size="sm" className="ms-auto shrink-0 text-coral-text transition-transform duration-150 group-open:rotate-180" />
          </summary>
          <div className="grid gap-3 px-[22px] pb-5 text-muted">
            {f.a.map((p, j) => (
              <p key={j}>{p}</p>
            ))}
          </div>
        </details>
      ))}
    </div>
  );
}

/** Final Ink call to action (`.cta`). */
export function CtaBand({ title, body, children }: { title: string; body: string; children: ReactNode }) {
  return (
    <section aria-labelledby="final-cta-title" data-surface="ink" className="bg-ink py-14 text-on-ink min-[761px]:py-20">
      <Wrap className="flex flex-col gap-6 min-[860px]:flex-row min-[860px]:items-center min-[860px]:justify-between">
        <div>
          <h2 id="final-cta-title" className="site-h2 max-w-[18ch] text-white">
            {title}
          </h2>
          <p className="mt-2.5">{body}</p>
        </div>
        <div className="flex flex-wrap gap-3">{children}</div>
      </Wrap>
    </section>
  );
}

/** Info note (`.info`): coral tint box with an icon; `warn` for the amber variant (status colour, not decoration). */
export function InfoNote({ children, warn = false, onInk = false, className }: { children: ReactNode; warn?: boolean; onInk?: boolean; className?: string }) {
  return (
    <p
      className={cx(
        'flex gap-3 rounded-[10px] p-4 text-[15px]',
        warn ? 'bg-warn-bg text-warn' : onInk ? 'bg-[color-mix(in_srgb,white_10%,transparent)] text-white' : 'bg-tint text-ink',
        className,
      )}
    >
      <Icon icon={warn ? AlertTriangle : Info} size="sm" className={cx('mt-[3px] shrink-0', warn ? 'text-warn' : onInk ? 'text-on-ink-link' : 'text-coral-text')} />
      <span>{children}</span>
    </p>
  );
}

/** Ink page head (`.phead`): breadcrumbs, H1, lede, optional buttons. */
export function InkPageHead({ crumbs, title, lede, children }: { crumbs: { label: string; href?: string }[]; title: string; lede: string; children?: ReactNode }) {
  return (
    <section aria-labelledby="page-title" data-surface="ink" className="bg-ink text-on-ink">
      <Wrap className="py-10 min-[761px]:py-16">
        <nav aria-label="Breadcrumb">
          <ol className="flex flex-wrap items-center gap-1.5 text-[13.5px]">
            {crumbs.map((c, i) => (
              <li key={c.label} className="flex items-center gap-1.5">
                {i > 0 ? <Icon icon={ChevronRight} size="xs" className="rtl:-scale-x-100" /> : null}
                {c.href ? (
                  <Link href={c.href} className="inline-flex min-h-11 items-center hover:text-white hover:underline">
                    {c.label}
                  </Link>
                ) : (
                  <span aria-current="page" className="font-semibold text-white">
                    {c.label}
                  </span>
                )}
              </li>
            ))}
          </ol>
        </nav>
        <h1 id="page-title" className="site-h1 mt-3.5 max-w-[18ch] text-white">
          {title}
        </h1>
        <p className="mt-4 max-w-[60ch] text-[18px] leading-[1.55] text-on-ink">{lede}</p>
        {children ? <div className="mt-[26px] flex flex-wrap gap-3">{children}</div> : null}
      </Wrap>
    </section>
  );
}

/** Light fact strip (`.facts--light`) under a page head. */
export function FactStripLight({ facts }: { facts: { big: string; small: string }[] }) {
  return (
    <section aria-label="Key facts" className="bg-white py-9 min-[761px]:py-12">
      <Wrap>
        <ul
          className={cx(
            'grid grid-cols-2 gap-px overflow-hidden rounded-[14px] border border-line bg-line',
            '[&>li:last-child:nth-child(odd)]:col-span-2 min-[860px]:[&>li:last-child:nth-child(odd)]:col-span-1',
            facts.length >= 4 ? 'min-[860px]:grid-cols-4' : facts.length === 3 ? 'min-[860px]:grid-cols-3' : '',
          )}
        >
          {facts.map((f) => (
            <li key={f.small} className="bg-white p-[18px]">
              <strong className="site-num block text-[26px] leading-tight tracking-[-0.01em] text-ink">{f.big}</strong>
              <span className="mt-1 block text-[13px] leading-[1.4] text-muted">{f.small}</span>
            </li>
          ))}
        </ul>
      </Wrap>
    </section>
  );
}

/** Numbered journey (`.steps` / `.step`): photo + number + body + tags, alternating sides on wide screens. */
export function JourneySteps({ steps }: { steps: { img: string; alt: string; title: string; body: string; tags: string[] }[] }) {
  return (
    <ol className="grid gap-0.5">
      {steps.map((st, i) => (
        <li
          key={st.title}
          className={cx(
            'grid overflow-hidden border border-line bg-white first:rounded-t-[14px] last:rounded-b-[14px]',
            i % 2 === 0 ? 'min-[820px]:grid-cols-[minmax(0,300px)_minmax(0,1fr)]' : 'min-[820px]:grid-cols-[minmax(0,1fr)_minmax(0,300px)]',
          )}
        >
          <div className={cx('relative min-h-[190px]', i % 2 === 1 && 'min-[820px]:order-2')}>
            <Image src={st.img} alt={st.alt} fill sizes="(min-width: 820px) 300px, 100vw" quality={75} loading="lazy" className="object-cover" />
          </div>
          <div className="flex flex-col justify-center p-[26px] min-[761px]:p-[34px]">
            <span className="inline-flex items-center gap-2.5">
              <b aria-hidden className="site-num grid size-8 place-items-center rounded-full bg-coral text-[14px] text-white">
                {i + 1}
              </b>
              <span className="site-label text-muted">
                Step {i + 1} of {steps.length}
              </span>
            </span>
            <h3 className="site-h3 mt-3 text-ink">{st.title}</h3>
            <p className="mt-2.5 text-muted">{st.body}</p>
            {st.tags.length ? (
              <ul className="mt-4 flex flex-wrap gap-2">
                {st.tags.map((t) => (
                  <li key={t} className="inline-flex items-center gap-1.5 rounded-full border border-line bg-pearl px-3 py-1.5 text-[13px] font-semibold text-black">
                    <Icon icon={Check} size="xs" className="text-coral-text" />
                    {t}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </li>
      ))}
    </ol>
  );
}

/** Three translucent cards on an Ink section (money moments). */
export function InkCards({ cards }: { cards: { label: string; big: string; body: string }[] }) {
  return (
    <div className="grid grid-cols-1 gap-5 min-[700px]:grid-cols-2 min-[1000px]:grid-cols-3">
      {cards.map((c) => (
        <div key={c.label} className="rounded-[14px] border border-[color-mix(in_srgb,white_16%,transparent)] bg-[color-mix(in_srgb,white_7%,transparent)] p-[26px]">
          <span className="site-label block text-on-ink-link">{c.label}</span>
          <p className="site-num mt-2.5 text-[30px] leading-tight text-white">{c.big}</p>
          <p className="mt-2.5 text-on-ink">{c.body}</p>
        </div>
      ))}
    </div>
  );
}

/** Two-column key/value table on an Ink section (MOQ Pool "What you pay"). */
export function InkKeyValues({ rows }: { rows: [string, string][] }) {
  return (
    <div className="overflow-hidden rounded-[14px] border border-[color-mix(in_srgb,white_16%,transparent)] bg-[color-mix(in_srgb,white_7%,transparent)]">
      <table className="w-full border-collapse text-[15px]">
        <tbody>
          {rows.map(([k, v]) => (
            <tr key={k} className="group">
              <th scope="row" className="border-b border-[color-mix(in_srgb,white_12%,transparent)] px-4 py-3.5 text-start align-top font-bold text-white group-last:border-b-0">
                {k}
              </th>
              <td className="border-b border-[color-mix(in_srgb,white_12%,transparent)] px-4 py-3.5 align-top text-on-ink group-last:border-b-0">{v}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** White cards with a badge (EXW / FOB). */
export function BadgeCards({ cards, weLabel }: { cards: { badge: string; title: string; body: string; we: string }[]; weLabel: string }) {
  return (
    <div className="grid grid-cols-1 gap-5 min-[700px]:grid-cols-2">
      {cards.map((c) => (
        <div key={c.badge} className="rounded-[14px] border border-line bg-white p-7">
          <span className="site-label inline-flex rounded-full bg-tint px-2.5 py-[5px] text-coral-text">{c.badge}</span>
          <h3 className="site-h3 mt-3.5 text-ink">{c.title}</h3>
          <p className="mt-2.5 text-muted">{c.body}</p>
          <p className="mt-3 text-[15px] text-black">
            <strong>{weLabel}</strong> {c.we}
          </p>
        </div>
      ))}
    </div>
  );
}

/** Photo cards with a short list (sea / air). */
export function PhotoCards({ cards }: { cards: { img: string; alt: string; title: string; body: string; points: string[] }[] }) {
  return (
    <div className="grid grid-cols-1 gap-5 min-[700px]:grid-cols-2">
      {cards.map((c) => (
        <div key={c.title} className="overflow-hidden rounded-[14px] border border-line bg-white">
          <div className="relative aspect-[16/10] w-full">
            <Image src={c.img} alt={c.alt} fill sizes="(min-width: 700px) 50vw, 100vw" quality={75} loading="lazy" className="object-cover" />
          </div>
          <div className="px-[26px] pt-6 pb-7">
            <h3 className="site-h3 text-ink">{c.title}</h3>
            <p className="mt-2.5 text-muted">{c.body}</p>
            <ul className="mt-3.5 grid gap-2">
              {c.points.map((p) => (
                <li key={p} className="flex items-center gap-2 text-[14px] text-black">
                  <Icon icon={Check} size="sm" className="text-coral-text" />
                  {p}
                </li>
              ))}
            </ul>
          </div>
        </div>
      ))}
    </div>
  );
}
