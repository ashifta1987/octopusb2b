/**
 * Pure business logic for B2B Sourcing order inspection, payment/conformity separation,
 * DDP pre-shipment balance gates, and FOB/CIF Order Bill of Lading release gates (CISG Art 58).
 * Safe on both server and client; integer minor units (cents) only.
 */

export const NON_CONFORMITY_NOTICE =
  'Paying the balance is not an acceptance that the goods conform and does not affect your claim period.';

export type InspectionStatus =
  | 'not_started'
  | 'report_draft'
  | 'window_open'
  | 'defect_raised'
  | 'resolved'
  | 'window_elapsed'
  | 'accepted';

export type BlType = 'order' | 'straight' | 'seaway';
export type BlReleaseState = 'not_applicable' | 'held' | 'released' | 'telex_released' | 'surrendered';

export const INSPECTION_STATUS_LABEL: Record<InspectionStatus, string> = {
  not_started: 'Not issued yet',
  report_draft: 'Draft uploaded (not issued to buyer)',
  window_open: 'Inspection window open',
  defect_raised: 'Defect raised — due date paused',
  resolved: 'Defect resolved',
  window_elapsed: 'Window ended — balance due',
  accepted: 'Accepted for payment',
};

export const BL_RELEASE_STATE_LABEL: Record<BlReleaseState, string> = {
  not_applicable: 'Not applicable',
  held: 'Held until balance clears',
  released: 'Original BL released',
  telex_released: 'Telex released',
  surrendered: 'Surrendered',
};

export const BL_TYPE_LABEL: Record<BlType, string> = {
  order: 'Order BL (consignee "To order")',
  straight: 'Straight BL',
  seaway: 'Seaway bill',
};

/** Extract the canonical uppercase Incoterm code (e.g. "CIF Jebel Ali" -> "CIF", "ddp" -> "DDP"). */
export function normalizeIncotermCode(incoterm: string | null | undefined): string | null {
  const first = (incoterm ?? '').trim().split(/\s+/)[0]?.toUpperCase() ?? '';
  return first || null;
}

export function isDdpIncoterm(incoterm: string | null | undefined): boolean {
  return normalizeIncotermCode(incoterm) === 'DDP';
}

export function isOrderBlIncoterm(incoterm: string | null | undefined): boolean {
  const code = normalizeIncotermCode(incoterm);
  return code === 'FOB' || code === 'CIF';
}

export function isBalanceCleared(o: {
  totalCents: number;
  paidCents: number;
  balanceClearedAt?: string | null;
}): boolean {
  if (o.balanceClearedAt) return true;
  return Number(o.totalCents) > 0 && Number(o.paidCents) >= Number(o.totalCents);
}

/** Validate FOB/CIF Order Bill of Lading fields before booking or releasing. */
export function validateOrderBl(input: {
  incoterm: string | null | undefined;
  blType: string | null | undefined;
  blConsignee: string | null | undefined;
  buyerName?: string | null;
}): string | null {
  const code = normalizeIncotermCode(input.incoterm);
  if (code !== 'FOB' && code !== 'CIF') return null;
  if (input.blType !== 'order') {
    return `${code} orders require an ORDER Bill of Lading (consignee "To order"), not a straight or seaway bill.`;
  }
  const consignee = (input.blConsignee ?? '').trim();
  if (!/^to\s+order(\b|$)/i.test(consignee)) {
    return `Bill of Lading consignee for ${code} orders must be "To order", not the buyer.`;
  }
  const buyer = (input.buyerName ?? '').trim().toLowerCase();
  if (buyer && consignee.toLowerCase().includes(buyer)) {
    return `Bill of Lading consignee for ${code} orders cannot name the buyer — it must be an ORDER bill ("To order").`;
  }
  return null;
}

/** Validate whether a DDP shipment can be booked or dispatched. */
export function ddpShipmentGateError(o: {
  incoterm: string | null | undefined;
  totalCents: number;
  paidCents: number;
  balanceClearedAt?: string | null;
  inspectionStatus?: string | null;
}): string | null {
  if (o.inspectionStatus === 'defect_raised') {
    return 'Resolve the open inspection defect before booking or dispatching shipment.';
  }
  if (isDdpIncoterm(o.incoterm) && !isBalanceCleared(o)) {
    return 'DDP orders require the full balance payment to clear before booking or dispatching a B2B shipment.';
  }
  return null;
}

/** Validate whether a Bill of Lading can be released / telex-released / surrendered. */
export function blReleaseGateError(input: {
  totalCents: number;
  paidCents: number;
  balanceClearedAt?: string | null;
  blNumber: string | null | undefined;
  incoterm?: string | null;
  blType?: string | null;
  blConsignee?: string | null;
  buyerName?: string | null;
}): string | null {
  if (!isBalanceCleared(input)) {
    return 'Bill of Lading release, telex release, and surrender are blocked until the balance payment has cleared.';
  }
  const blErr = validateOrderBl({
    incoterm: input.incoterm,
    blType: input.blType ?? 'order',
    blConsignee: input.blConsignee ?? 'To order',
    buyerName: input.buyerName,
  });
  if (blErr) return blErr;
  if (!(input.blNumber ?? '').trim()) {
    return 'Enter the Bill of Lading number before releasing or surrendering it.';
  }
  return null;
}

export type GateTimelineStep = {
  id: 'inspection_report' | 'inspection_window' | 'balance_due' | 'documents_released';
  label: string;
  detail: string;
  state: 'done' | 'current' | 'paused' | 'blocked' | 'upcoming';
  date?: string | null;
};

export type OrderGateSnapshot = {
  status: string;
  incoterm: string | null;
  totalCents: number;
  paidCents: number;
  inspectionStatus: InspectionStatus | string;
  inspectionWindowDays: number;
  inspectionIssuedAt: string | null;
  inspectionWindowEndsAt: string | null;
  inspectionPausedAt: string | null;
  inspectionRemainingSeconds: number | null;
  defectRaisedAt: string | null;
  defectSummary: string | null;
  defectResolvedAt: string | null;
  defectResolution: string | null;
  balanceDueAt: string | null;
  balanceClearedAt: string | null;
  acceptedForPayment: boolean;
  acceptedForPaymentAt: string | null;
  acceptedAsConforming: boolean;
  acceptedAsConformingAt: string | null;
  claimWindowDays: number;
  claimWindowEndsAt: string | null;
  deliveredAt: string | null;
  qcDocNumber?: string | null;
  shipment?: {
    blType: string | null;
    blNumber: string | null;
    blConsignee: string | null;
    blReleaseState: string | null;
    blReleasedAt: string | null;
  } | null;
};

/**
 * Builds the plain-language 4-stage payment & document gate timeline required on buyer and staff screens:
 * inspection report -> window ends on <date> -> balance due -> documents released.
 */
export function buildPaymentDocumentTimeline(
  g: OrderGateSnapshot,
  fmt: (iso: string | null | undefined) => string,
): GateTimelineStep[] {
  const cleared = isBalanceCleared({ totalCents: g.totalCents, paidCents: g.paidCents, balanceClearedAt: g.balanceClearedAt });
  const inco = normalizeIncotermCode(g.incoterm);
  const st = g.inspectionStatus || 'not_started';

  // 1. Inspection report
  const reportStep: GateTimelineStep = g.inspectionIssuedAt
    ? {
        id: 'inspection_report',
        label: 'Inspection report issued',
        detail: `${g.qcDocNumber ? `${g.qcDocNumber} · ` : ''}Issued ${fmt(g.inspectionIssuedAt)}`,
        state: 'done',
        date: g.inspectionIssuedAt,
      }
    : st === 'report_draft'
      ? {
          id: 'inspection_report',
          label: 'Inspection report',
          detail: 'Report draft uploaded — waiting to be issued to buyer',
          state: 'current',
        }
      : {
          id: 'inspection_report',
          label: 'Inspection report',
          detail: 'QC inspection report will appear here when issued',
          state: g.status === 'qc' || g.status === 'in_production' ? 'current' : 'upcoming',
        };

  // 2. Inspection window
  let windowStep: GateTimelineStep;
  if (st === 'defect_raised') {
    const remDays = g.inspectionRemainingSeconds != null ? Math.ceil(g.inspectionRemainingSeconds / 86400) : null;
    windowStep = {
      id: 'inspection_window',
      label: 'Inspection window paused',
      detail: `Defect raised ${fmt(g.defectRaisedAt)} — due date paused until staff resolve${remDays != null ? ` (${remDays} day${remDays === 1 ? '' : 's'} remaining when resumed)` : ''}`,
      state: 'paused',
      date: g.defectRaisedAt,
    };
  } else if (st === 'window_open' && g.inspectionWindowEndsAt) {
    windowStep = {
      id: 'inspection_window',
      label: `Window ends on ${fmt(g.inspectionWindowEndsAt)}`,
      detail: `${g.inspectionWindowDays}-day inspection window open — raise any defect before ${fmt(g.inspectionWindowEndsAt)}, or balance falls due automatically.`,
      state: 'current',
      date: g.inspectionWindowEndsAt,
    };
  } else if (st === 'window_elapsed' || st === 'accepted' || st === 'resolved' || cleared || g.status === 'balance_pending' || g.status === 'balance_paid') {
    const endLabel =
      st === 'accepted'
        ? `Accepted for payment ${fmt(g.acceptedForPaymentAt) || ''}`.trim()
        : g.inspectionWindowEndsAt
          ? `Window ended ${fmt(g.inspectionWindowEndsAt)}`
          : 'Inspection step completed';
    windowStep = {
      id: 'inspection_window',
      label: g.inspectionWindowEndsAt ? `Window ended ${fmt(g.inspectionWindowEndsAt)}` : 'Inspection window complete',
      detail: endLabel,
      state: 'done',
      date: g.inspectionWindowEndsAt ?? g.acceptedForPaymentAt,
    };
  } else {
    windowStep = {
      id: 'inspection_window',
      label: `Inspection window (${g.inspectionWindowDays} days)`,
      detail: `Starts once the QC report is issued (${g.inspectionWindowDays} calendar days).`,
      state: 'upcoming',
    };
  }

  // 3. Balance due / cleared
  let balanceStep: GateTimelineStep;
  if (cleared) {
    balanceStep = {
      id: 'balance_due',
      label: 'Balance cleared',
      detail: `Paid ${fmt(g.balanceClearedAt) || 'in full'} · Accepted for payment (does not admit conformity)`,
      state: 'done',
      date: g.balanceClearedAt,
    };
  } else if (st === 'defect_raised') {
    balanceStep = {
      id: 'balance_due',
      label: 'Balance due (paused)',
      detail: 'Due date paused while open inspection defect is reviewed.',
      state: 'paused',
    };
  } else if (g.status === 'balance_pending' || g.balanceDueAt || (['ready_to_ship', 'shipped', 'delivered'].includes(g.status) && !cleared)) {
    balanceStep = {
      id: 'balance_due',
      label: 'Balance due',
      detail: `${g.balanceDueAt ? `Due since ${fmt(g.balanceDueAt)} · ` : ''}Pay balance to unlock ${inco === 'DDP' ? 'shipment booking & dispatch' : inco === 'FOB' || inco === 'CIF' ? 'Bill of Lading release' : 'document release'}.`,
      state: 'current',
      date: g.balanceDueAt,
    };
  } else {
    balanceStep = {
      id: 'balance_due',
      label: 'Balance due',
      detail: g.inspectionWindowEndsAt ? `Falls due automatically on ${fmt(g.inspectionWindowEndsAt)} unless a defect is raised.` : 'Due after inspection window ends.',
      state: 'upcoming',
      date: g.inspectionWindowEndsAt,
    };
  }

  // 4. Documents / shipment release
  const rel = g.shipment?.blReleaseState ?? 'not_applicable';
  const isBlReleased = rel === 'released' || rel === 'telex_released' || rel === 'surrendered';
  let docsStep: GateTimelineStep;
  if (inco === 'DDP') {
    if (!cleared) {
      docsStep = {
        id: 'documents_released',
        label: 'Documents & DDP shipment locked',
        detail: 'DDP gate: full balance must clear before shipment can be booked or dispatched.',
        state: 'blocked',
      };
    } else if (g.shipment) {
      docsStep = {
        id: 'documents_released',
        label: 'DDP shipment & documents unlocked',
        detail: 'Balance cleared — shipment booked and documents released.',
        state: 'done',
        date: g.balanceClearedAt,
      };
    } else {
      docsStep = {
        id: 'documents_released',
        label: 'Ready for DDP shipment',
        detail: 'Balance cleared — shipment booking is now unlocked.',
        state: 'current',
      };
    }
  } else if (inco === 'FOB' || inco === 'CIF') {
    if (isBlReleased) {
      docsStep = {
        id: 'documents_released',
        label: 'Documents released',
        detail: `${BL_RELEASE_STATE_LABEL[rel as BlReleaseState] ?? 'Released'}${g.shipment?.blNumber ? ` · BL ${g.shipment.blNumber}` : ''}${g.shipment?.blReleasedAt ? ` · ${fmt(g.shipment.blReleasedAt)}` : ''}`,
        state: 'done',
        date: g.shipment?.blReleasedAt,
      };
    } else if (g.shipment) {
      docsStep = {
        id: 'documents_released',
        label: cleared ? 'Documents ready for release' : 'Bill of Lading held',
        detail: cleared
          ? `Balance cleared — staff can release Order BL${g.shipment.blNumber ? ` (${g.shipment.blNumber})` : ''}.`
          : `Order BL (consignee "To order"${g.shipment.blNumber ? ` · ${g.shipment.blNumber}` : ''}) held until balance clears.`,
        state: cleared ? 'current' : 'blocked',
      };
    } else {
      docsStep = {
        id: 'documents_released',
        label: 'Documents released (Order BL)',
        detail: cleared
          ? 'Balance cleared — Order BL will release upon shipment.'
          : `${inco} orders use an ORDER Bill of Lading (consignee "To order"); release/telex release is blocked until balance clears.`,
        state: 'upcoming',
      };
    }
  } else {
    docsStep = {
      id: 'documents_released',
      label: isBlReleased ? 'Documents released' : 'Documents & shipment',
      detail: cleared ? 'Balance cleared — shipping documents released.' : 'Shipping documents release after balance clears.',
      state: isBlReleased || (cleared && !!g.shipment) ? 'done' : 'upcoming',
    };
  }

  return [reportStep, windowStep, balanceStep, docsStep];
}
