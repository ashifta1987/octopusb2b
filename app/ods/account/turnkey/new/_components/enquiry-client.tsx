'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@octopus/ui/components/button';
import { Card } from '@octopus/ui/components/card';
import { Field } from '@octopus/ui/components/field';
import { Input, Select, Textarea } from '@octopus/ui/components/input';
import { COUNTRY_NAMES } from '@/lib/format';
import { usdToCents } from '@/lib/turnkey/format';
import { submitEnquiryAction } from '@/app/account/turnkey/actions';

const COUNTRIES = Object.entries(COUNTRY_NAMES).sort((a, b) => a[1].localeCompare(b[1]));
const NEW = '__new__';

/**
 * ODS Turnkey T2 new project enquiry form (`/account/turnkey/new`).
 * Uses ODS Card/Field/Input/Select/Textarea/Button while preserving exact `submitEnquiryAction`,
 * `tk-enquiry*` testids, honeypot, and validation.
 */
export function OdsEnquiryClient({
  projects,
  initialProject,
  defaultCountry,
}: {
  projects: { id: string; title: string; category: string }[];
  initialProject: string;
  defaultCountry: string;
}) {
  const router = useRouter();
  const [f, setF] = useState({
    project: initialProject,
    title: '',
    country: defaultCountry,
    city: '',
    targetOpenOn: '',
    floorArea: '',
    budgetUsd: '',
    plan: '',
    website: '',
  });
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  const isNew = f.project === NEW;
  const budgetBad = Number.isNaN(usdToCents(f.budgetUsd));
  const missing = [!f.project && 'a project', isNew && !f.title.trim() && 'what you want to open', f.plan.trim().length < 20 && 'your plan (20 characters or more)'].filter(
    Boolean,
  ) as string[];

  const onSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (missing.length || budgetBad) return;
    setErr(null);
    start(async () => {
      const r = await submitEnquiryAction({
        catalogueProject: isNew ? '' : f.project,
        title: isNew ? f.title : '',
        country: f.country,
        city: f.city,
        targetOpenOn: f.targetOpenOn,
        floorArea: f.floorArea,
        budgetUsd: f.budgetUsd,
        plan: f.plan,
        website: f.website,
      });
      if (!r.ok || !r.code) {
        setErr(r.error ?? 'Something went wrong. Please try again.');
        return;
      }
      router.push(`/account/turnkey/${r.code}?created=1`);
      router.refresh();
    });
  };

  return (
    <Card className="max-w-[760px]">
      <form onSubmit={onSubmit} className="flex flex-col gap-5" data-testid="tk-enquiry" noValidate>
        <Field id="tk-project" label="Project" required>
          <Select value={f.project} onChange={set('project')} required data-testid="tk-enquiry-project">
            <option value="">Choose a project</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title} · {p.category}
              </option>
            ))}
            <option value={NEW}>Something else: a new project</option>
          </Select>
        </Field>

        {isNew ? (
          <Field id="tk-title" label="What do you want to open?" required>
            <Input value={f.title} onChange={set('title')} maxLength={160} placeholder="For example: robotic coffee kiosk" required data-testid="tk-enquiry-title" />
          </Field>
        ) : null}

        <div className="grid grid-cols-1 gap-4 ods-tablet:grid-cols-2">
          <Field id="tk-country" label="Country where it opens">
            <Select value={f.country} onChange={set('country')} autoComplete="country">
              <option value="">Choose a country</option>
              {COUNTRIES.map(([code, name]) => (
                <option key={code} value={code}>
                  {name}
                </option>
              ))}
            </Select>
          </Field>
          <Field id="tk-city" label="City">
            <Input value={f.city} onChange={set('city')} maxLength={120} autoComplete="address-level2" />
          </Field>
        </div>

        <div className="grid grid-cols-1 gap-4 ods-tablet:grid-cols-3">
          <Field id="tk-open" label="Planned opening">
            <Input type="date" value={f.targetOpenOn} onChange={set('targetOpenOn')} />
          </Field>
          <Field id="tk-area" label="Space (m²)">
            <Input inputMode="decimal" value={f.floorArea} onChange={set('floorArea')} placeholder="120" />
          </Field>
          <Field
            id="tk-budget"
            label="Budget (US$)"
            hint={!budgetBad ? 'Optional. Leave empty if you are not sure yet.' : undefined}
            error={budgetBad ? 'Enter an amount in US dollars, for example 35000.' : undefined}
          >
            <Input inputMode="decimal" value={f.budgetUsd} onChange={set('budgetUsd')} placeholder="35000" />
          </Field>
        </div>

        <Field id="tk-plan" label="Your plan" required hint={`${f.plan.trim().length}/4000 · at least 20 characters`}>
          <Textarea
            value={f.plan}
            onChange={set('plan')}
            maxLength={4000}
            required
            rows={5}
            data-testid="tk-enquiry-plan"
            placeholder="What you want to open, who your customers are, the space you have and when you want to start."
          />
        </Field>

        {/* honeypot */}
        <div aria-hidden="true" style={{ position: 'absolute', left: '-10000px', top: 'auto', width: 1, height: 1, overflow: 'hidden' }}>
          <label htmlFor="tk-website">Website</label>
          <input id="tk-website" tabIndex={-1} autoComplete="off" value={f.website} onChange={set('website')} />
        </div>

        <p className="m-0 text-ods-small text-ods-slate">You deal only with Octopus. We reply with the consultation fee; no work starts before you pay.</p>

        {err ? (
          <p role="alert" className="m-0 rounded-ods-control border border-ods-danger bg-ods-danger-tint px-4 py-3 text-ods-table text-ods-danger" data-testid="tk-enquiry-error">
            {err}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" variant="primary" disabled={missing.length > 0 || budgetBad} loading={pending} loadingText="Sending…" data-testid="tk-enquiry-send">
            Send enquiry
          </Button>
          {missing.length > 0 ? <span className="text-ods-small text-ods-slate">Still needed: {missing.join(', ')}.</span> : null}
        </div>
      </form>
    </Card>
  );
}
