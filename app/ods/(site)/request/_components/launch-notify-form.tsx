'use client';

import { useId, useState, useTransition } from 'react';
import Link from 'next/link';
import { Button } from '@octopus/ui/components/button';
import { Input } from '@octopus/ui/components/input';
import { subscribeLaunch, type LaunchFeature } from '@/app/(store)/launch-actions';

const PURPOSE: Record<LaunchFeature, string> = { dropship: 'dropshipping' };

/**
 * ODS launch sign-up form ("Notify me when it launches"). Keeps exact `subscribeLaunch` action,
 * honeypot (`launch-notify-trap`), privacy line (`launch-notify-privacy`), and `launch-notify-dropship` testid.
 */
export function OdsLaunchNotifyForm({
  feature,
  source,
  defaultEmail = '',
}: {
  feature: LaunchFeature;
  source: string;
  defaultEmail?: string;
}) {
  const id = useId();
  const [email, setEmail] = useState(defaultEmail);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();

  return (
    <form
      data-testid={`launch-notify-${feature}`}
      className="flex flex-wrap items-start gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        const trap = String(new FormData(e.currentTarget).get('website') ?? '');
        start(async () => {
          const r = await subscribeLaunch(feature, email, source, trap);
          setMsg(r.ok ? { ok: true, text: r.message } : { ok: false, text: r.error });
          if (r.ok) setEmail('');
        });
      }}
    >
      <label htmlFor={id} className="sr-only">
        Email address
      </label>
      <Input
        id={id}
        type="email"
        required
        autoComplete="email"
        inputMode="email"
        placeholder="you@company.com"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        className="min-w-[220px] flex-1"
      />
      {/* honeypot: off-screen, not focusable, hidden from screen readers */}
      <div aria-hidden="true" style={{ position: 'absolute', left: '-10000px', top: 'auto', width: 1, height: 1, overflow: 'hidden' }}>
        <label htmlFor={`${id}-website`}>Website</label>
        <input id={`${id}-website`} type="text" name="website" tabIndex={-1} autoComplete="off" defaultValue="" data-testid="launch-notify-trap" />
      </div>
      <Button type="submit" loading={pending} loadingText="Saving…">
        Notify me when it launches
      </Button>
      <p className="m-0 basis-full text-ods-small text-ods-slate" data-testid="launch-notify-privacy">
        We’ll only use your email to tell you when {PURPOSE[feature]} launches.{' '}
        <Link href="/legal/privacy" className="font-semibold text-ods-blue underline underline-offset-4 hover:text-ods-navy">
          Privacy policy
        </Link>
      </p>
      {msg ? (
        <p role={msg.ok ? 'status' : 'alert'} className={`m-0 basis-full text-ods-small font-medium ${msg.ok ? 'text-ods-success' : 'text-ods-danger'}`}>
          {msg.text}
        </p>
      ) : null}
    </form>
  );
}
