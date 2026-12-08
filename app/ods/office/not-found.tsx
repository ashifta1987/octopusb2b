import { BackOfficeNotFound } from '@/components/backoffice/back-office-not-found';

/** ADDON-49 PART 4: 404 for /office/* (ODS frame) inside the staff frame (unknown URLs reach it via the catch-all page beside it). */
export default function NotFound() {
  return <BackOfficeNotFound />;
}
