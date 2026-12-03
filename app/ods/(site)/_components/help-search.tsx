'use client';

import { useMemo, useRef, useState } from 'react';
import { ChevronDown, Search } from 'lucide-react';
import { cx } from '@octopus/ui/cx';
import { Icon } from '@octopus/ui/icon';

type Group = { id: string; title: string; items: { q: string; a: string[] }[] };

/**
 * Help v2: client-side search over the answers, Open all / Close all, a live result count and an empty state
 * (design/site-v2/help.dc.html + site.js). The answers are rendered on the server and passed in; nothing is fetched.
 */
export function HelpSearch({
  groups,
  copy,
}: {
  groups: Group[];
  copy: { label: string; placeholder: string; openAll: string; closeAll: string; empty: string; emptyLink: string };
}) {
  const [q, setQ] = useState('');
  const [allOpen, setAllOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const term = q.trim().toLowerCase();
  const filtered = useMemo(() => {
    // simple plural forms, so "duty" finds "duties" and "pools" finds "pool"; the group title counts too
    const forms = term ? Array.from(new Set([term, term.replace(/y$/, 'ies'), term.replace(/ies$/, 'y'), term.replace(/s$/, '')])).filter(Boolean) : [];
    const hit = (text: string) => forms.some((f) => text.includes(f));
    return groups
      .map((g) => ({ ...g, items: term ? g.items.filter((it) => hit((g.title + ' ' + it.q + ' ' + it.a.join(' ')).toLowerCase())) : g.items }))
      .filter((g) => g.items.length > 0);
  }, [groups, term]);
  const shown = filtered.reduce((n, g) => n + g.items.length, 0);

  const toggleAll = () => {
    const next = !allOpen;
    setAllOpen(next);
    root.current?.querySelectorAll('details').forEach((d) => (d.open = next));
  };

  return (
    <>
      <section aria-label="Search and topics" className="bg-white py-9 min-[761px]:py-12">
        <div className="mx-auto w-full max-w-[1200px] px-5 min-[761px]:px-10">
          <div className="flex flex-wrap items-center gap-3">
            <label htmlFor="help-q" className="sr-only">
              {copy.label}
            </label>
            <span className="relative flex min-w-[240px] flex-1 items-center">
              <Icon icon={Search} size="sm" className="pointer-events-none absolute start-3.5 text-muted" />
              <input
                id="help-q"
                type="search"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder={copy.placeholder}
                autoComplete="off"
                className="min-h-11 w-full rounded-[10px] border border-line-strong bg-white ps-10 pe-3 text-[15px] text-black placeholder:text-muted"
                data-testid="help-search"
              />
            </span>
            <button type="button" onClick={toggleAll} className="site-btn site-btn--ghost" data-testid="help-expand">
              {allOpen ? copy.closeAll : copy.openAll}
            </button>
          </div>
          <p aria-live="polite" className="mt-3 min-h-5 text-[14px] text-muted" data-testid="help-count">
            {term ? `${shown} ${shown === 1 ? 'answer' : 'answers'} match “${q.trim()}”` : ''}
          </p>
          <nav aria-label="Help topics">
            <ul className="mt-2 flex flex-wrap gap-2">
              {groups.map((g) => (
                <li key={g.id}>
                  <a href={`#${g.id}`} className="inline-flex min-h-11 items-center rounded-full border border-line bg-white px-4 text-[14.5px] font-semibold text-ink hover:border-ink">
                    {g.title}
                  </a>
                </li>
              ))}
              <li>
                <a href="#contact" className="inline-flex min-h-11 items-center rounded-full border border-line bg-white px-4 text-[14.5px] font-semibold text-ink hover:border-ink">
                  Contact us
                </a>
              </li>
            </ul>
          </nav>
        </div>
      </section>

      <section id="faq" aria-labelledby="faq-t" className="scroll-mt-24 bg-pearl py-14 min-[761px]:py-22">
        <div ref={root} className="mx-auto grid w-full max-w-[1200px] gap-10 px-5 min-[761px]:px-10">
          <h2 id="faq-t" className="sr-only">
            Questions
          </h2>
          {filtered.map((g) => (
            <section key={g.id} id={g.id} aria-labelledby={`${g.id}-t`} className="scroll-mt-24">
              <h3 id={`${g.id}-t`} className="site-h3 mb-3.5 text-ink">
                {g.title}
              </h3>
              <div className="overflow-hidden rounded-[14px] border border-line bg-white">
                {g.items.map((f, i) => (
                  <details key={f.q} open={allOpen || undefined} className={cx('group', i > 0 && 'border-t border-fill')}>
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
            </section>
          ))}
          {shown === 0 ? (
            <p className="rounded-[14px] border border-line bg-white p-6 text-muted" data-testid="help-empty">
              {copy.empty}{' '}
              <a href="#contact" className="font-bold text-coral-text underline underline-offset-4">
                {copy.emptyLink}
              </a>
              .
            </p>
          ) : null}
        </div>
      </section>
    </>
  );
}
