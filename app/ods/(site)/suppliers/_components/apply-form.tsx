'use client';

import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Button } from '@octopus/ui/components/button';
import { Card } from '@octopus/ui/components/card';
import { Field } from '@octopus/ui/components/field';
import { Input, Textarea } from '@octopus/ui/components/input';
import { cx } from '@octopus/ui/cx';
import { createClient } from '@/lib/supabase/client';
import { supplierApplySchema, SHEET_EXT, SHEET_MAX_BYTES, type SupplierApplyValues } from '@/lib/supplier-apply/schema';
import { createSheetUpload, submitSupplierApplication } from '@/app/(store)/suppliers/actions';

/**
 * ODS supplier application form (`/suppliers#apply`). Keeps exact schema, signed Storage upload,
 * `submitSupplierApplication` server action, `#sa-*` IDs, error text, and `data-testid`s.
 */
export function OdsSupplierApplyForm({ categories }: { categories: string[] }) {
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<SupplierApplyValues>({
    resolver: zodResolver(supplierApplySchema),
    mode: 'onTouched',
    defaultValues: {
      company_name: '',
      uscc: '',
      city: '',
      province: '',
      categories: [],
      contact_name: '',
      contact_email: '',
      contact_phone: '',
      wechat: '',
      website: '',
      store_url: '',
      product_sheet_path: '',
      notes: '',
    },
  });

  const onSubmit = handleSubmit(
    async (values) => {
      setErr(null);
      let product_sheet_path = '';
      if (file) {
        if (!SHEET_EXT.test(file.name) || file.size > SHEET_MAX_BYTES) {
          setErr('Product sheets must be PDF, Excel, CSV, JPG or PNG, up to 20 MB.');
          return;
        }
        setBusy('Uploading product sheet…');
        const up = await createSheetUpload({ name: file.name, size: file.size });
        if (!up.ok) {
          setBusy(null);
          setErr(up.error);
          return;
        }
        const { error } = await createClient()
          .storage.from('supplier-applications')
          .uploadToSignedUrl(up.path, up.token, file, { contentType: file.type || 'application/octet-stream' });
        if (error) {
          setBusy(null);
          setErr(`Upload failed: ${error.message}. Remove the file or try again.`);
          return;
        }
        product_sheet_path = up.path;
      }
      setBusy('Sending your application…');
      const r = await submitSupplierApplication({ ...values, product_sheet_path });
      setBusy(null);
      if (!r.ok) {
        if (r.field && r.field in values) setError(r.field as keyof SupplierApplyValues, { message: r.error });
        setErr(r.error);
        return;
      }
      setDone(r.reference);
    },
    () => setErr('Please complete the highlighted fields, then try again.'),
  );

  if (done) {
    return (
      <div role="status" className="rounded-ods-card border border-ods-success bg-ods-success-tint p-ods-pad-card" data-testid="apply-done">
        <h3 className="m-0 text-ods-h2 font-bold text-ods-navy">Application received</h3>
        <p className="m-0 mt-1 text-ods-body text-ods-text">
          Your reference is <b className="tabular-nums text-ods-navy">{done}</b>. We sent a confirmation email and will contact you within 3 working days.
        </p>
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} noValidate className="grid gap-4 ods-tablet:grid-cols-2" data-testid="supplier-apply-form">
      <Field id="sa-company_name" label="Company name" required error={errors.company_name?.message ? String(errors.company_name.message) : undefined}>
        <Input {...register('company_name')} autoComplete="organization" placeholder="e.g. Shenzhen Example Electronics Co., Ltd." />
      </Field>
      <Field id="sa-uscc" label="USCC (统一社会信用代码)" error={errors.uscc?.message ? String(errors.uscc.message) : undefined}>
        <Input {...register('uscc')} maxLength={18} placeholder="18 letters and digits" className="uppercase tabular-nums" />
      </Field>
      <Field id="sa-city" label="City" required error={errors.city?.message ? String(errors.city.message) : undefined}>
        <Input {...register('city')} placeholder="e.g. Shenzhen" />
      </Field>
      <Field id="sa-province" label="Province" error={errors.province?.message ? String(errors.province.message) : undefined}>
        <Input {...register('province')} placeholder="e.g. Guangdong" />
      </Field>

      <fieldset className="m-0 border-0 p-0 ods-tablet:col-span-2" aria-describedby={errors.categories ? 'sa-categories-err' : undefined}>
        <legend className="mb-2 text-ods-label font-semibold text-ods-navy">
          What do you make?
          <span aria-hidden="true" className="ms-0.5 text-ods-danger">
            *
          </span>
          <span className="sr-only"> (required)</span>
        </legend>
        <div className="flex flex-wrap gap-2">
          {[...categories, 'Other'].map((c) => (
            <label
              key={c}
              className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-ods-pill border border-ods-line-strong bg-ods-surface px-4 text-ods-table font-medium text-ods-navy has-[:checked]:border-ods-blue has-[:checked]:bg-ods-blue-tint"
            >
              <input type="checkbox" value={c} {...register('categories')} className="size-4 accent-ods-blue" />
              <span>{c}</span>
            </label>
          ))}
        </div>
        {errors.categories ? (
          <p id="sa-categories-err" role="alert" className="m-0 mt-1 text-ods-small font-medium text-ods-danger">
            {String(errors.categories.message)}
          </p>
        ) : null}
      </fieldset>

      <Field id="sa-contact_name" label="Contact name" required error={errors.contact_name?.message ? String(errors.contact_name.message) : undefined}>
        <Input {...register('contact_name')} autoComplete="name" />
      </Field>
      <Field id="sa-contact_email" label="Email" required error={errors.contact_email?.message ? String(errors.contact_email.message) : undefined}>
        <Input {...register('contact_email')} type="email" autoComplete="email" inputMode="email" />
      </Field>
      <Field id="sa-contact_phone" label="Phone" error={errors.contact_phone?.message ? String(errors.contact_phone.message) : undefined}>
        <Input {...register('contact_phone')} type="tel" autoComplete="tel" inputMode="tel" placeholder="+86 …" />
      </Field>
      <Field id="sa-wechat" label="WeChat ID" error={errors.wechat?.message ? String(errors.wechat.message) : undefined}>
        <Input {...register('wechat')} />
      </Field>
      <Field id="sa-website" label="Website" error={errors.website?.message ? String(errors.website.message) : undefined}>
        <Input {...register('website')} inputMode="url" placeholder="www.example.com" />
      </Field>
      <Field id="sa-store_url" label="1688 / Alibaba store" error={errors.store_url?.message ? String(errors.store_url.message) : undefined}>
        <Input {...register('store_url')} inputMode="url" placeholder="example.1688.com" />
      </Field>

      <div className="ods-tablet:col-span-2">
        <Field id="sa-sheet" label="Product sheet or catalogue" hint="PDF, Excel, CSV, JPG or PNG, up to 20 MB. A price list with MOQ helps us review faster.">
          <input
            id="sa-sheet"
            type="file"
            accept=".pdf,.xls,.xlsx,.csv,.jpg,.jpeg,.png"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            className="block w-full text-ods-table text-ods-text file:me-3 file:min-h-11 file:rounded-ods-control file:border file:border-ods-line-strong file:bg-ods-surface file:px-4 file:font-semibold file:text-ods-navy"
          />
        </Field>
      </div>

      <Field id="sa-notes" label="Anything else?" className="ods-tablet:col-span-2" error={errors.notes?.message ? String(errors.notes.message) : undefined}>
        <Textarea {...register('notes')} rows={3} placeholder="Export markets, certifications, factory size…" />
      </Field>

      {err ? (
        <div className="ods-tablet:col-span-2">
          <Card className="border-ods-danger bg-ods-danger-tint">
            <p role="alert" className={cx('m-0 text-ods-table font-medium text-ods-danger')}>
              {err}
            </p>
          </Card>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-3 ods-tablet:col-span-2">
        <Button type="submit" loading={!!busy} loadingText={busy ?? 'Sending…'}>
          Apply to sell →
        </Button>
        <span className="text-ods-small text-ods-slate">Free to apply. We only use these details to review your application.</span>
      </div>
    </form>
  );
}
