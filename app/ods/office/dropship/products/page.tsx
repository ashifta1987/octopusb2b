// ODS T9 · /office/dropship/products redirect → /office/dropship. Replaces T8 re-export.
import { redirect } from 'next/navigation';

export default function OdsDropshipProductsIndexPage() {
  redirect('/office/dropship');
}
