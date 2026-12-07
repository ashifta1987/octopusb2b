'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import Image from 'next/image';
import { Briefcase, Search } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { Card } from '@octopus/ui/components/card';
import { Field } from '@octopus/ui/components/field';
import { Input, Select } from '@octopus/ui/components/input';
import { Modal } from '@octopus/ui/components/modal';
import { EmptyState } from '@octopus/ui/components/states';
import { cx } from '@octopus/ui/cx';
import { isOptimizableImage } from '@octopus/ui/image-url';
import { buttonClass } from '@octopus/ui/styles';
import { categoryLabel, projectFrom, type TkProject } from '@/lib/turnkey/format';

type ProjectCard = TkProject & { image: string | null };
const PAGE = 48;

/**
 * ODS Turnkey catalogue grid (`/turnkey/catalogue`). Preserves `tk-search`, `tk-count`, `tk-chip-*`,
 * `tk-empty`, `tk-cards`, `tk-card-*`, `tk-more`, and `tk-dialog` (Escape closes, Book a consultation link).
 */
export function OdsCatalogueClient({ projects }: { projects: ProjectCard[] }) {
  const [q, setQ] = useState('');
  // ?category=<exact category> pre-selects a filter (links from the /turnkey category grid); unknown values are ignored
  const wanted = useSearchParams().get('category') ?? '';
  const [cat, setCat] = useState(() => (projects.some((p) => p.category === wanted) ? wanted : ''));
  const [size, setSize] = useState('');
  const [shown, setShown] = useState(PAGE);
  const [open, setOpen] = useState<ProjectCard | null>(null);

  const cats = useMemo(() => [...new Set(projects.map((p) => p.category))].sort((a, b) => categoryLabel(a).localeCompare(categoryLabel(b))), [projects]);
  const hasArea = projects.some((p) => p.floor_area_m2 != null);
  const list = useMemo(() => {
    const term = q.trim().toLowerCase();
    return projects.filter(
      (p) =>
        (!cat || p.category === cat) &&
        (!term || p.title.toLowerCase().includes(term) || categoryLabel(p.category).toLowerCase().includes(term) || (p.short_reason ?? '').toLowerCase().includes(term)) &&
        (!size || (p.floor_area_m2 != null && (size === 's' ? p.floor_area_m2 < 100 : size === 'm' ? p.floor_area_m2 >= 100 && p.floor_area_m2 <= 500 : p.floor_area_m2 > 500))),
    );
  }, [projects, q, cat, size]);

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 id="tk-projects-h" className="m-0 text-ods-h1 font-bold text-ods-navy">
            Projects
          </h2>
          <p className="m-0 mt-1 text-ods-table text-ods-slate" role="status" data-testid="tk-count">
            {list.length} project{list.length === 1 ? '' : 's'}
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          {hasArea ? (
            <Field id="tk-size" label="Space size">
              <Select
                value={size}
                onChange={(e) => {
                  setSize(e.target.value);
                  setShown(PAGE);
                }}
                className="min-w-44"
              >
                <option value="">Any size</option>
                <option value="s">Under 100 m²</option>
                <option value="m">100–500 m²</option>
                <option value="l">Over 500 m²</option>
              </Select>
            </Field>
          ) : null}
          <div className="w-full ods-tablet:w-[320px]">
            <Field id="tk-search" label={<span className="sr-only">Search projects</span>}>
              <Input
                type="search"
                iconStart={Search}
                value={q}
                onChange={(e) => {
                  setQ(e.target.value);
                  setShown(PAGE);
                }}
                placeholder="Search projects"
                data-testid="tk-search"
              />
            </Field>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap gap-2" role="group" aria-label="Project categories">
        {[['', 'All'], ...cats.map((c) => [c, categoryLabel(c)])].map(([c, label]) => (
          <button
            key={c || 'all'}
            type="button"
            aria-pressed={cat === c}
            onClick={() => {
              setCat(c);
              setShown(PAGE);
            }}
            data-testid={`tk-chip-${c || 'all'}`}
            className={cx(
              'inline-flex min-h-11 items-center rounded-ods-pill border px-4 text-ods-small font-semibold ods-tablet:min-h-[calc(var(--ods-control-h)-6px)]',
              cat === c ? 'border-ods-navy bg-ods-navy text-white' : 'border-ods-line-strong bg-ods-surface text-ods-navy hover:border-ods-navy',
            )}
          >
            {label}
          </button>
        ))}
      </div>

      {list.length === 0 ? (
        <Card data-testid="tk-empty">
          <EmptyState
            icon={Briefcase}
            title="No project matches."
            description="Tell us what you want to open and we’ll plan it with you."
            action={
              <Link href="/account/turnkey/new" className={buttonClass('primary')}>
                Ask for a new project
              </Link>
            }
          />
        </Card>
      ) : (
        <ul className="m-0 grid list-none grid-cols-1 gap-4 p-0 ods-tablet:grid-cols-2 ods-desktop:grid-cols-4" data-testid="tk-cards">
          {list.slice(0, shown).map((p) => (
            <li key={p.project_id} className="flex min-w-0">
              <button
                type="button"
                onClick={() => setOpen(p)}
                data-testid={`tk-card-${p.project_id}`}
                aria-haspopup="dialog"
                className="flex w-full cursor-pointer flex-col overflow-hidden rounded-ods-card border border-ods-line bg-ods-surface text-start shadow-ods-card transition-colors hover:border-ods-blue"
              >
                <span className="relative block aspect-[3/2] w-full bg-ods-canvas">
                  {p.image ? (
                    <Image
                      src={p.image}
                      alt={p.hero_image_alt ?? p.title}
                      fill
                      sizes="(min-width:1280px) 290px, (min-width:1024px) 33vw, (min-width:768px) 50vw, 100vw"
                      className="object-cover"
                      unoptimized={!isOptimizableImage(p.image)}
                    />
                  ) : (
                    <span className="absolute inset-0 flex items-center justify-center text-ods-small text-ods-slate">Photo coming</span>
                  )}
                </span>
                <span className="flex flex-1 flex-col gap-1 p-ods-pad-card">
                  <span className="text-ods-small font-semibold text-ods-svc-turnkey">{categoryLabel(p.category)}</span>
                  <span className="text-ods-body leading-snug font-bold text-ods-navy">{p.title}</span>
                  {projectFrom(p) ? <span className="mt-auto pt-1 text-ods-table font-semibold text-ods-navy tabular-nums">{projectFrom(p)}</span> : null}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {shown < list.length ? (
        <div className="text-center">
          <Button variant="secondary" onClick={() => setShown((n) => n + PAGE)} data-testid="tk-more">
            Show more projects ({list.length - shown} left)
          </Button>
        </div>
      ) : null}

      <Modal
        open={!!open}
        onClose={() => setOpen(null)}
        title={open?.title ?? 'Project'}
        size="md"
        data-testid="tk-dialog"
        footer={
          open ? (
            <>
              <Button variant="secondary" onClick={() => setOpen(null)}>
                Close
              </Button>
              <Link href={`/account/turnkey/new?project=${encodeURIComponent(open.project_id)}`} data-testid="tk-dialog-start" className={buttonClass('primary')}>
                Book a consultation
              </Link>
            </>
          ) : null
        }
      >
        {open ? (
          <div className="flex flex-col gap-4">
            <div className="relative aspect-[3/2] overflow-hidden rounded-ods-control bg-ods-canvas">
              {open.image ? (
                <Image
                  src={open.image}
                  alt={open.hero_image_alt ?? open.title}
                  fill
                  sizes="560px"
                  className="object-cover"
                  unoptimized={!isOptimizableImage(open.image)}
                />
              ) : (
                <span className="absolute inset-0 flex items-center justify-center text-ods-small text-ods-slate">Photo coming</span>
              )}
            </div>
            <div className="flex flex-col gap-2">
              <span className="text-ods-small font-semibold text-ods-svc-turnkey">{categoryLabel(open.category)}</span>
              {open.short_reason ? <p className="m-0 text-ods-body text-ods-text">{open.short_reason}</p> : null}
              <dl className="m-0 grid grid-cols-[140px_1fr] gap-y-1.5 text-ods-table">
                {projectFrom(open) ? (
                  <>
                    <dt className="text-ods-slate">Starting budget</dt>
                    <dd className="m-0 font-semibold text-ods-navy tabular-nums">{projectFrom(open)}</dd>
                  </>
                ) : null}
                {open.floor_area_m2 != null ? (
                  <>
                    <dt className="text-ods-slate">Space</dt>
                    <dd className="m-0 text-ods-text">About {open.floor_area_m2} m²</dd>
                  </>
                ) : null}
              </dl>
              <p className="m-0 text-ods-small text-ods-slate">
                The enquiry is free. The first paid step is a consultation, and we set the exact fee with you before any work starts.
              </p>
            </div>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
