import { storeHasReceiptTerms } from "@/lib/receipt-terms";

/** Logo no lugar do nome da loja no topo: só nesta conta e com a loja DELUCCA aberta. É só visual, não dá permissão. */
const LOGO_ACCOUNT = "support@deluccaprime.com";

export function storeHeaderLogo(email: string | null | undefined, document: string | null | undefined): string | null {
  return email?.trim().toLowerCase() === LOGO_ACCOUNT && storeHasReceiptTerms(document) ? "/delucca-logo.png" : null;
}
