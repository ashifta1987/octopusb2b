import { Skeleton } from '@octopus/ui/components/states';

export default function ShopLoading() {
  return (
    <div className="mx-auto min-h-screen w-full max-w-ods-content px-ods-pad-page py-6" aria-busy="true">
      <Skeleton className="h-8 w-56" label="Loading shop" />
      <Skeleton silent className="mt-4 h-24 w-full rounded-ods-card" />
      <div className="mt-6 grid grid-cols-1 gap-4 ods-tablet:grid-cols-2 ods-desktop:grid-cols-4">
        <Skeleton silent className="h-64 rounded-ods-card" />
        <Skeleton silent className="h-64 rounded-ods-card" />
        <Skeleton silent className="hidden h-64 rounded-ods-card ods-tablet:block" />
        <Skeleton silent className="hidden h-64 rounded-ods-card ods-desktop:block" />
      </div>
    </div>
  );
}
