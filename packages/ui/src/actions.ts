/**
 * Semantic action buttons for the staff back office — the class API over packages/ui/src/actions.css.
 * Pure (no 'use client'), so server components can style links and forms:  <Link className={actionClass('create')}>…</Link>
 * Intent is always chosen explicitly by the page from what the button DOES (never derived from its text at runtime).
 */
import {
  Archive, ArrowLeft, ArrowRight, Ban, CircleCheck, CircleMinus, CirclePause, CirclePlus, CircleX, CloudUpload, Copy, CreditCard,
  Download, Eye, FileCog, FileInput, FileOutput, FilePenLine, KeyRound, Link2Off, MapPin, Pencil, Play, Plus, Printer, RefreshCw,
  RotateCcw, Save, ScanEye, Send, Settings, ShieldCheck, Trash2, Truck, Upload, X, type LucideIcon,
} from 'lucide-react';

export type ActionIntent = 'create' | 'edit' | 'success' | 'verify' | 'publish' | 'warning' | 'destructive' | 'utility' | 'secondary';
export type ActionAppearance = 'solid' | 'soft' | 'outline' | 'ghost';
export type ActionSize = 'sm' | 'md' | 'lg' | 'icon';

export const ACTION_INTENTS: readonly ActionIntent[] = ['create', 'edit', 'success', 'verify', 'publish', 'warning', 'destructive', 'utility', 'secondary'];
export const ACTION_APPEARANCES: readonly ActionAppearance[] = ['solid', 'soft', 'outline', 'ghost'];

export function actionClass(intent: ActionIntent, appearance: ActionAppearance = 'solid', size: ActionSize = 'md', block = false): string {
  return [
    'act',
    `act-${intent}`,
    `act-${appearance}`,
    size === 'sm' ? 'act-sm' : size === 'lg' ? 'act-lg' : size === 'icon' ? 'act-icon' : '',
    block ? 'act-block' : '',
  ].filter(Boolean).join(' ');
}

/** Standard icon per action (Lucide). Pages pass the icon explicitly; this map keeps the choice consistent. */
export const ACTION_ICONS = {
  add: Plus, create: CirclePlus, edit: Pencil, save: Save, update: Save, approve: CircleCheck, verify: ShieldCheck,
  publish: CloudUpload, reject: CircleX, delete: Trash2, remove: CircleMinus, view: Eye, preview: ScanEye, download: Download,
  upload: Upload, export: FileOutput, import: FileInput, print: Printer, hold: CirclePause, archive: Archive, cancel: X,
  back: ArrowLeft, next: ArrowRight, refresh: RefreshCw, duplicate: Copy, settings: Settings, draft: FilePenLine, generate: FileCog,
  sync: RefreshCw, track: MapPin, dispatch: Truck, payment: CreditCard, send: Send, revoke: Ban, disconnect: Link2Off,
  run: Play, reopen: RotateCcw, credentials: KeyRound,
} satisfies Record<string, LucideIcon>;
export type ActionIconName = keyof typeof ACTION_ICONS;

/**
 * True when an icon prop is a component (lucide icons are forwardRef objects) rather than a ready element. Elements sent
 * from a server component can arrive in the client as lazy references, which are neither valid elements nor components,
 * so anything that is not a component is rendered as a node.
 */
export function isIconComponent(i: unknown): boolean {
  return typeof i === 'function' || (typeof i === 'object' && i !== null && 'render' in i && typeof (i as { render: unknown }).render === 'function');
}
