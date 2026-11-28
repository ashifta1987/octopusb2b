'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Button } from '@octopus/ui/components/button';
import { Field } from '@octopus/ui/components/field';
import { Input } from '@octopus/ui/components/input';
import { Skeleton } from '@octopus/ui/components/states';
import { buttonClass } from '@octopus/ui/styles';
import { createClient } from '@/lib/supabase/client';
import { afterCustomerPasswordReset } from '@/app/(auth)/actions';

type Phase = 'checking' | 'ready' | 'invalid';

export function OdsResetPasswordForm() {
  const sp = useSearchParams();
  const router = useRouter();
  const started = useRef(false);
  const [phase, setPhase] = useState<Phase>('checking');
  const [email, setEmail] = useState<string | null>(null);
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    (async () => {
      const sb = createClient();
      const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
      try {
        const linkError = sp.get('error_description') ?? hash.get('error_description');
        if (linkError) throw new Error(linkError);
        const tokenHash = sp.get('token_hash');
        const code = sp.get('code');
        if (tokenHash) {
          const { error } = await sb.auth.verifyOtp({ token_hash: tokenHash, type: 'recovery' });
          if (error) throw error;
        } else if (hash.get('access_token') && hash.get('refresh_token')) {
          const { error } = await sb.auth.setSession({ access_token: hash.get('access_token')!, refresh_token: hash.get('refresh_token')! });
          if (error) throw error;
        } else if (code) {
          const { data: s } = await sb.auth.getSession();
          if (!s.session) {
            const { error } = await sb.auth.exchangeCodeForSession(code);
            if (error) throw error;
          }
        }
        const { data: u } = await sb.auth.getUser();
        if (!u.user) throw new Error('This link is invalid or has expired.');
        setEmail(u.user.email ?? null);
        window.history.replaceState(null, '', '/reset-password');
        setPhase('ready');
      } catch (e) {
        setErr((e as Error).message || 'This link is invalid or has expired.');
        setPhase('invalid');
      }
    })();
  }, [sp]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (pw.length < 8 || !/\d/.test(pw)) return setErr('Password needs at least 8 characters, with a number.');
    if (pw !== pw2) return setErr('The two passwords do not match.');
    setBusy(true);
    setErr(null);
    const { error } = await createClient().auth.updateUser({ password: pw });
    if (error) {
      setBusy(false);
      return setErr(/same|different from the old/i.test(error.message) ? 'Choose a password you have not used before.' : error.message);
    }
    const { next } = await afterCustomerPasswordReset();
    router.replace(next);
    router.refresh();
  }

  if (phase === 'checking') {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="m-0 text-[28px] leading-tight font-bold text-ods-navy">Checking your link…</h1>
        <Skeleton className="h-32" label="Checking reset link" />
      </div>
    );
  }

  if (phase === 'invalid') {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="m-0 text-[28px] leading-tight font-bold text-ods-navy">This link no longer works</h1>
        <p className="m-0 text-ods-body text-ods-slate">{err} Reset links work once and expire after 1 hour.</p>
        <Link href="/forgot" className={buttonClass('primary', 'md', true)}>
          Send a new link
        </Link>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <div>
        <h1 className="m-0 text-[28px] leading-tight font-bold text-ods-navy">Choose a new password</h1>
        {email ? <p className="m-0 mt-1 text-ods-small text-ods-slate">For {email}. You will be signed out on your other devices.</p> : null}
      </div>
      <Field id="np" label="New password" required hint="At least 8 characters, with a number.">
        <Input type="password" required autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} />
      </Field>
      <Field id="np2" label="Repeat new password" required>
        <Input type="password" required autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} />
      </Field>
      {err ? (
        <p className="m-0 text-ods-small font-medium text-ods-danger" role="alert">
          {err}
        </p>
      ) : null}
      <Button type="submit" variant="primary" fullWidth loading={busy} loadingText="Saving…">
        Save new password
      </Button>
    </form>
  );
}
