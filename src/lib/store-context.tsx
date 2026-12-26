import { createContext, useContext } from "react";
import type { Database } from "@/integrations/supabase/types";

export type Store = Database["public"]["Tables"]["stores"]["Row"];
export type Member = Database["public"]["Tables"]["store_members"]["Row"];

export type Perms = {
  viewCosts: boolean;
  viewFinance: boolean;
  giveDiscounts: boolean;
  approveEvaluations: boolean;
  manageInventory: boolean;
  manageTeam: boolean;
  registerSales: boolean;
  cancelSales: boolean;
  registerPayments: boolean;
  reversePayments: boolean;
  approveCredit: boolean;
  renegotiate: boolean;
  viewContracts: boolean;
  attendChats: boolean;
  useAi: boolean;
  mdmClients: boolean;
  mdmFullData: boolean;
  mdmRemote: boolean;
  /** Perfil Vendedor: só Atendimento + CRM do atendimento (o banco aplica o mesmo limite). */
  attendanceOnly: boolean;
  /** Vê quem atende cada conversa e redistribui: proprietário ou gestão de equipe com atendimento. */
  redistributeLeads: boolean;
};

export type StoreCtx = {
  store: Store;
  member: Member;
  perms: Perms;
  stores: Array<{ store: Store; member: Member }>;
  selectStore: (id: string) => void;
  userId: string;
  email: string | null;
  isPlatformAdmin: boolean;
};

export function permsFor(m: Member): Perms {
  const o = m.role === "owner";
  // Vendedor: espelha has_store_permission no banco — só atende conversas, as demais flags não valem.
  if (m.role === "seller") {
    return {
      viewCosts: false, viewFinance: false, giveDiscounts: false, approveEvaluations: false, manageInventory: false,
      manageTeam: false, registerSales: false, cancelSales: false, registerPayments: false, reversePayments: false,
      approveCredit: false, renegotiate: false, viewContracts: false, attendChats: true, useAi: false, mdmClients: false, mdmFullData: false, mdmRemote: false,
      attendanceOnly: true, redistributeLeads: false,
    };
  }
  return {
    viewCosts: o || m.can_view_costs,
    viewFinance: o || m.can_view_finance,
    giveDiscounts: o || m.can_give_discounts,
    approveEvaluations: o || m.can_approve_evaluations,
    manageInventory: o || m.can_manage_inventory,
    manageTeam: o || m.can_manage_team,
    registerSales: o || m.can_register_sales,
    cancelSales: o || m.can_cancel_sales,
    registerPayments: o || m.can_register_payments,
    reversePayments: o || m.can_reverse_payments,
    approveCredit: o || m.can_approve_credit,
    renegotiate: o || m.can_renegotiate,
    viewContracts: o || m.can_view_contracts,
    attendChats: o || m.can_attend_chats,
    useAi: o || m.can_use_ai,
    mdmClients: o || m.can_mdm_clients,
    mdmFullData: o || m.can_mdm_full_data,
    mdmRemote: o || m.can_mdm_remote,
    attendanceOnly: false,
    redistributeLeads: o || (m.can_manage_team && m.can_attend_chats),
  };
}

export const ROLE_LABEL = { owner: "Proprietário", manager: "Gerente", seller: "Vendedor" } as const;

export const StoreContext = createContext<StoreCtx | null>(null);

export function useStore(): StoreCtx {
  const v = useContext(StoreContext);
  if (!v) throw new Error("useStore fora da loja");
  return v;
}
