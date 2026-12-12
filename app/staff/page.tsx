import { redirect } from 'next/navigation';

/** /staff → the admin dashboard (the proxy has already enforced sign-in + 2FA). */
export default function StaffIndex() {
  redirect('/office');
}
