import { redirect } from 'next/navigation';
import { WORKSPACES } from '@/lib/staff/workspaces';

export const metadata = { title: 'Admin' };

// The proxy enforces the authenticated admin session on both URLs.
export default function StaffWorkspacePage() {
  redirect(WORKSPACES[0].href);
}
