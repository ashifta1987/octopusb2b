import { Skeleton } from '@octopus/ui/components/states';

export default function ShopLoading() {
  return (
    <div className="flex min-h-screen flex-col" aria-busy="true">
      <div className="border-b border-ods-line bg-ods-surface">
        <div className="mx-auto flex min-h-[38px] max-w-ods-content items-center justify-between gap-3 px-ods-pad-page py-1.5 ods-tablet:h-[56px]">
          <Skeleton className="h-4 w-40" label="Loading shop" />
          <Skeleton silent className="h-5 w-28 rounded-ods-pill" />
        </div>
      </div>
      <div className="mx-auto flex w-full max-w-ods-content flex-col gap-4 px-ods-pad-page py-4 ods-tablet:py-6">
        <Skeleton silent className="h-8 w-56" />
        <div className="flex gap-2">
          <Skeleton silent className="h-11 w-32 rounded-ods-pill" />
          <Skeleton silent className="h-11 w-28 rounded-ods-pill" />
          <Skeleton silent className="h-11 w-28 rounded-ods-pill" />
        </div>
        <div className="grid grid-cols-2 gap-2.5 ods-tablet:grid-cols-3 ods-tablet:gap-4 ods-desktop:grid-cols-4">
          <Skeleton silent className="h-72 rounded-ods-card" />
          <Skeleton silent className="h-72 rounded-ods-card" />
          <Skeleton silent className="hidden h-72 rounded-ods-card ods-tablet:block" />
          <Skeleton silent className="hidden h-72 rounded-ods-card ods-desktop:block" />
        </div>
      </div>
    </div>
  );
}
