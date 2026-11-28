'use client';
// Client fixture shell for ODS T9 Batch 6 Part A (Dropship staff). Zero Part B imports.
import { OfficeFrame } from '@/app/ods/office/_components/office-frame';
import { ApprovalsScreen } from '@/app/ods/office/dropship/_components/approvals-screen';
import { CatalogScreen } from '@/app/ods/office/dropship/_components/catalog-screen';
import { ComplianceScreen } from '@/app/ods/office/dropship/_components/compliance-screen';
import { DocsScreen } from '@/app/ods/office/dropship/_components/docs-screen';
import { MovedToWarehouseOds } from '@/app/ods/office/dropship/_components/ds-ods-ui';
import { FeesScreen } from '@/app/ods/office/dropship/_components/fees-screen';
import { InvoicingScreen } from '@/app/ods/office/dropship/_components/invoicing-screen';
import { MerchantsScreen } from '@/app/ods/office/dropship/_components/merchants-screen';
import { PartnersScreen } from '@/app/ods/office/dropship/_components/partners-screen';
import { ProblemsScreen } from '@/app/ods/office/dropship/_components/problems-screen';
import { RatesScreen } from '@/app/ods/office/dropship/_components/rates-screen';
import { RequestsScreen } from '@/app/ods/office/dropship/_components/requests-screen';
import { SuppliersScreen } from '@/app/ods/office/dropship/_components/suppliers-screen';
import { TestOrderScreen } from '@/app/ods/office/dropship/_components/test-order-screen';
import { SAMPLE_NOTIFICATIONS, SAMPLE_OFFICE, SAMPLE_RECORDS, SAMPLE_TABS } from '../office-frame/sample-data';
import { FixtureStates } from '../_office-screen-frame';
import {
  DS_FIXTURE_SCREENS,
  DS_PERMS,
  DS_SAMPLE_ROLES,
  DS_USER,
  SAMPLE_APPROVALS_PAGE,
  SAMPLE_APPROVAL_DETAIL,
  SAMPLE_COMPLETENESS,
  SAMPLE_CUSTOMS_POLICIES,
  SAMPLE_DOCS,
  SAMPLE_DS_ORGS,
  SAMPLE_DS_REQUESTS,
  SAMPLE_DS_SUPPLIERS,
  SAMPLE_DUTY_ENTRIES,
  SAMPLE_DUTY_VERSIONS,
  SAMPLE_FEE_VERSIONS,
  SAMPLE_INVOICES,
  SAMPLE_MARKUP,
  SAMPLE_MERCHANTS,
  SAMPLE_MERCHANT_REQUESTS,
  SAMPLE_PARTNERS,
  SAMPLE_PROBLEMS_BOARD,
  SAMPLE_RATE_CARDS,
  SAMPLE_RATE_IMPORTS,
  SAMPLE_STAFF_SUPPLIERS,
  sampleCatalogReview,
  sampleCatalogRows,
  type DsFixtureScreen,
  type DsRole,
} from './_sample';

const BASE = '/dev/ui/screens/office-dropship';

async function sampleSearch(q: string) {
  const t = q.trim().toLowerCase();
  return { items: SAMPLE_RECORDS.filter((r) => !t || `${r.label} ${r.description ?? ''}`.toLowerCase().includes(t)) };
}

export function DropshipStaffFixture({ screen, role, empty = false }: {
  screen: DsFixtureScreen;
  role: DsRole;
  empty?: boolean;
}) {
  const perms = DS_PERMS[role];
  const canEdit = perms.canEditDropship;
  const canSeeCosts = perms.isAdmin || role === 'finance';
  const isSupport = role === 'support';
  const pathname = DS_FIXTURE_SCREENS.find(([s]) => s === screen)?.[2] ?? '/office/dropship';

  const frameData = {
    ...SAMPLE_OFFICE,
    perms,
    user: { ...SAMPLE_OFFICE.user, name: DS_USER[role].name, role: DS_USER[role].role },
  };

  const links = [
    ...DS_FIXTURE_SCREENS.map(([id, text]) => ({
      href: `${BASE}?screen=${id}&role=${role}`,
      text,
      current: id === screen && !empty,
    })),
    ...DS_SAMPLE_ROLES.map(([r, text]) => ({
      href: `${BASE}?screen=${screen}&role=${r}`,
      text: `Role: ${text}`,
      current: r === role && !empty,
    })),
    {
      href: `${BASE}?screen=${screen}&role=${role}&state=empty`,
      text: 'Empty state',
      current: empty,
    },
  ];

  const rows = empty ? [] : sampleCatalogRows(canSeeCosts);
  const review = screen === 'catalog-review' && !empty ? sampleCatalogReview(canSeeCosts) : null;

  return (
    <OfficeFrame
      data={frameData}
      search={sampleSearch}
      fixture={{
        pathname,
        tabs: SAMPLE_TABS.slice(0, 3),
        activeId: 'dashboard',
        notifications: SAMPLE_NOTIFICATIONS,
        storageKey: `ods.office.fixture.t9.dropship.${screen}.${role}`,
      }}
    >
      <FixtureStates label="Dropship staff fixture states (sample data)" links={links} />

      {screen === 'catalog' || screen === 'catalog-review' ? (
        <CatalogScreen
          basePath={`${BASE}?screen=${screen}&role=${role}`}
          canEdit={canEdit}
          canSeeCosts={canSeeCosts}
          isSupportOnly={isSupport}
          supplierPausedCount={empty ? 0 : 1}
          counts={
            empty
              ? { all: 0, hsReview: 0, missingData: 0, drafts: 0 }
              : { all: rows.length, hsReview: 1, missingData: 1, drafts: 2 }
          }
          filters={{ q: '', status: '', supplier: '', view: '' }}
          suppliers={SAMPLE_DS_SUPPLIERS}
          rows={rows}
          selectedReview={review}
          orgs={SAMPLE_DS_ORGS}
          fixture
        />
      ) : null}

      {screen === 'merchants' ? (
        <MerchantsScreen
          requests={empty ? [] : SAMPLE_MERCHANT_REQUESTS}
          merchants={empty ? [] : SAMPLE_MERCHANTS}
          canEdit={canEdit}
          canProposeWalletAdjustment={!isSupport}
          fixture
        />
      ) : null}

      {screen === 'requests' ? (
        <RequestsScreen
          rows={empty ? [] : SAMPLE_DS_REQUESTS}
          canEdit={canEdit}
          canSeeSourcing={!isSupport}
          processingCents={150}
          fixture
        />
      ) : null}

      {screen === 'compliance' ? (
        <ComplianceScreen
          versions={empty ? [] : SAMPLE_DUTY_VERSIONS}
          entries={empty ? [] : SAMPLE_DUTY_ENTRIES}
          policies={empty ? [] : SAMPLE_CUSTOMS_POLICIES}
          completeness={empty ? { published: 0, hs_verified: 0, weight_and_box: 0 } : SAMPLE_COMPLETENESS}
          access={{
            userId: 'sample-staff',
            canEdit: perms.isAdmin,
            canPublish: perms.isAdmin,
            readOnly: isSupport,
          }}
          fixture
        />
      ) : null}

      {screen === 'rates' ? (
        <RatesScreen
          cards={empty ? [] : SAMPLE_RATE_CARDS}
          imports={empty ? [] : SAMPLE_RATE_IMPORTS}
          access={{
            userId: 'sample-staff',
            canEditRates: perms.isAdmin || role === 'finance',
          }}
          fixture
        />
      ) : null}

      {screen === 'fees' ? (
        <FeesScreen
          fees={empty ? [] : SAMPLE_FEE_VERSIONS}
          markup={SAMPLE_MARKUP}
          access={{
            userId: 'sample-staff',
            canProposeFee: !isSupport,
            canApproveFee: perms.isAdmin || role === 'finance',
            readOnly: isSupport,
          }}
          fixture
        />
      ) : null}

      {screen === 'problems' ? (
        <ProblemsScreen
          board={empty ? { ...SAMPLE_PROBLEMS_BOARD, open: [], done: [] } : SAMPLE_PROBLEMS_BOARD}
          selected={empty ? null : 'CLM-00018'}
          tab="open"
          fixture
        />
      ) : null}

      {screen === 'approvals' ? (
        <ApprovalsScreen
          tab="review"
          page={empty ? { ...SAMPLE_APPROVALS_PAGE, counts: { review: 0, changes: 0, approved: 0, rejected: 0 }, rows: [] } : SAMPLE_APPROVALS_PAGE}
          detail={empty ? null : SAMPLE_APPROVAL_DETAIL}
          canEdit={canEdit}
          fixture
        />
      ) : null}

      {screen === 'suppliers' ? (
        <SuppliersScreen
          data={empty ? { suppliers: [], link_candidates: [], unassigned: [], partner_orders: [] } : SAMPLE_STAFF_SUPPLIERS}
          canEdit={canEdit}
          fixture
        />
      ) : null}

      {screen === 'partners' ? (
        <PartnersScreen
          data={
            empty
              ? { ...SAMPLE_PARTNERS, partners: [], merchants: [] }
              : { ...SAMPLE_PARTNERS, can_edit: canEdit, can_rules: !isSupport }
          }
        />
      ) : null}

      {screen === 'invoicing' ? (
        <InvoicingScreen
          basePath={BASE}
          data={empty ? { ...SAMPLE_INVOICES, rows: [] } : SAMPLE_INVOICES}
          filters={{ type: '', q: '', from: '', to: '', status: '' }}
        />
      ) : null}

      {screen === 'docs' ? (
        <DocsScreen
          basePath={BASE}
          data={empty ? { ...SAMPLE_DOCS, docs: [] } : SAMPLE_DOCS}
          q=""
          status=""
          canEdit={canEdit}
        />
      ) : null}

      {screen === 'test-order' ? (
        <TestOrderScreen
          merchants={empty ? [] : [{ id: 'org-1', name: 'Anna Home Trading', status: 'on' }]}
        />
      ) : null}

      {screen === 'moved' ? (
        <MovedToWarehouseOds title="Fulfilment queue" what="Picking, packing and dispatch of Dropship orders" />
      ) : null}
    </OfficeFrame>
  );
}
