// Lista de Vendas: uma venda do Mercado Phone que entrou por engano como venda do PDV e foi cancelada
// já está no histórico (concluída, com faturamento, lucro e baixa no estoque). A cópia cancelada só
// aparece no filtro "Canceladas"; nas outras visões a venda aparece uma vez, pelo histórico.

/** Venda do PDV cancelada cuja venda do Mercado Phone de origem já está no histórico. */
export function isReplacedMercadoPhoneCopy(
  sale: { id: string; status: string },
  remoteBySale: ReadonlyMap<string, string>,
  historySourceIds: ReadonlySet<string>,
): boolean {
  if (sale.status !== "cancelada") return false;
  const remote = remoteBySale.get(sale.id);
  return remote !== undefined && historySourceIds.has(remote);
}

/** Mostra a venda do PDV na lista com o filtro de situação escolhido. */
export function showGestaoSale(
  sale: { id: string; status: string },
  statusFilter: string,
  remoteBySale: ReadonlyMap<string, string>,
  historySourceIds: ReadonlySet<string>,
): boolean {
  if (statusFilter !== "todas" && sale.status !== statusFilter) return false;
  if (statusFilter === "cancelada") return true;
  return !isReplacedMercadoPhoneCopy(sale, remoteBySale, historySourceIds);
}
