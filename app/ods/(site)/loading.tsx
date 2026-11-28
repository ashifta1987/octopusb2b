import { Skeleton } from '@octopus/ui/components/states';

export default function SiteLoading() {
  return (
    <div className="mx-auto min-h-screen w-full max-w-ods-content px-ods-pad-page py-10" aria-busy="true">
      <Skeleton className="h-10 w-64" label="Loading page" />
      <Skeleton silent className="mt-4 h-40 w-full rounded-ods-card" />
      <div className="mt-6 grid gap-4 ods-tablet:grid-cols-3">
        <Skeleton silent className="h-36 rounded-ods-card" />
        <Skeleton silent className="h-36 rounded-ods-card" />
        <Skeleton silent className="h-36 rounded-ods-card" />
      </div>
    </div>
  );
}
