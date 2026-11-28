// ODS T10: compact ODS skeleton while this Admin page streams.
import { Skeleton } from '@octopus/ui/components/states';

export default function AdminLoading() {
  return (
    <div className="flex flex-col gap-ods-gap" aria-busy="true">
      <Skeleton className="h-7 w-56" label="Loading page" />
      <Skeleton silent className="h-40 rounded-ods-card" />
    </div>
  );
}
