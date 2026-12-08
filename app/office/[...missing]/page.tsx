import { notFound } from 'next/navigation';

/**
 * ADDON-49 PART 4: an unknown /office/* URL. Without this the request falls through to the storefront 404 (root
 * app/not-found.tsx, outside the staff frame). A catch-all only matches when no other route does, so no existing page
 * changes; it renders not-found.tsx inside the area's layout instead.
 */
export default function UnknownBackOfficePage(): never {
  notFound();
}
