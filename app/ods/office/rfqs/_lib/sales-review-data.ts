import 'server-only';
import { createClient } from '@/lib/supabase/server';
import type { Stage } from '../_components/workflow-panel';
import type { SalesOffer } from '../_components/sales-review';

/** Scope and role checks also run inside the RPC. The record page remains read-only. */
export async function loadSalesReview(rfq: string, isAdmin: boolean) {
  const sb = await createClient();
  const { data: workspace, error } = await sb.rpc('ops_v1_rfq_workspace',{p_rfq:rfq});
  if(error)return {managed:true,unavailable:true,stages:[] as Stage[],offer:null};
  const stages:Stage[]=workspace?.stages??[];
  let offer:SalesOffer|null=null;
  if(isAdmin&&stages.some(t=>t.kind==='sales.prepare_quote')){
    const {data}=await sb.rpc('ops_v1_sales_quote',{p_rfq:rfq,p_action:'read'});
    if(data&&!data.restricted)offer=data as SalesOffer;
  }
  return {managed:!!workspace,unavailable:false,stages,offer};
}
