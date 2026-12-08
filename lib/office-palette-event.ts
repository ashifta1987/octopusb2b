/**
 * Window event asking the Back Office frame to open its command palette (e.g. from the Back Office 404 page). The
 * frame calls preventDefault() when it handles it, so callers can tell whether a palette exists.
 */
export const OPEN_PALETTE_EVENT = 'octopus:open-command-palette';
