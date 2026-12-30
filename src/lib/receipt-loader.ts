import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { ReceiptDoc } from "./receipt-document";
import { fromHistorical, fromSale, sourceImeis, type HistoricalSale } from "./receipt-source";
import type { ReceiptData } from "./sale-receipt";

export type ReceiptSource = { sale: HistoricalSale } | { receipt: ReceiptData };

/** Junta a venda, o cadastro do cliente e o estoque (leitura com a RLS do usuário). */
export function useReceiptDoc(source: ReceiptSource, storeId: string) {
  const imeis = sourceImeis(source);
  const clientId = "sale" in source ? source.sale.client_id : null;
  const key = "sale" in source ? source.sale.id : `recibo-${source.receipt.number}`;
  return useQuery({
    queryKey: ["receipt-draft", storeId, key, clientId, imeis],
    gcTime: 0,
    queryFn: () => loadReceiptDoc(source, storeId),
  });
}

export async function loadReceiptDoc(source: ReceiptSource, storeId: string): Promise<ReceiptDoc> {
  const imeis = sourceImeis(source);
  const clientId = "sale" in source ? source.sale.client_id : null;
      const c = clientId
        ? await supabase
            .from("clients")
            .select("name, document, whatsapp, email, address")
            .eq("store_id", storeId)
            .eq("id", clientId)
            .maybeSingle()
        : null;
      if (c?.error) throw c.error;
      const d = imeis.length
        ? await supabase
            .from("devices")
            .select(
              "imei1, imei2, storage, color, serial_number, internal_code, battery_health, brand, condition",
            )
            .eq("store_id", storeId)
            .in("imei1", imeis)
        : null;
      if (d?.error) throw d.error;
      const devices = d?.data ?? [];
      return "sale" in source
        ? fromHistorical(source.sale, c?.data ?? null, devices)
        : fromSale(source.receipt, devices);
}
