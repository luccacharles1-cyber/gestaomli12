// Documentos do cliente do MDM — regras puras (o banco, 0060, é quem valida e decide).
export const CLIENT_FILES_BUCKET = "client-documents";
export const MAX_FILE_BYTES = 10 * 1024 * 1024;

export type FileKind = "documento" | "selfie_documento" | "comprovante_bancario";
export type FileSlot = {
  key: string;
  kind: FileKind;
  month: string | null;
  label: string;
  hint: string;
  accept: string;
};
export type ClientFile = {
  id: string;
  kind: FileKind;
  ref_month: string | null;
  filename: string;
  mime: string;
  size: number;
  created_at: string;
};

const EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "application/pdf": "pdf",
};
const PHOTO = "image/jpeg,image/png,image/webp";
const PHOTO_PDF = `${PHOTO},application/pdf`;
const MONTHS = [
  "janeiro",
  "fevereiro",
  "março",
  "abril",
  "maio",
  "junho",
  "julho",
  "agosto",
  "setembro",
  "outubro",
  "novembro",
  "dezembro",
];

export const monthLabel = (iso: string) =>
  `${MONTHS[Number(iso.slice(5, 7)) - 1]}/${iso.slice(0, 4)}`;

/** Os 3 últimos meses fechados (o atual ainda não tem extrato completo), do mais recente ao mais antigo. */
export function lastThreeMonths(today: string): string[] {
  const [y, m] = today.split("-").map(Number) as [number, number];
  return [1, 2, 3].map((n) => new Date(Date.UTC(y, m - 1 - n, 1)).toISOString().slice(0, 10));
}

const bankSlot = (month: string): FileSlot => ({
  key: `comprovante_bancario:${month}`,
  kind: "comprovante_bancario",
  month,
  label: `Comprovante bancário de ${monthLabel(month)}`,
  hint: "Foto ou PDF",
  accept: PHOTO_PDF,
});

/** Itens pedidos no cadastro; meses antigos que já têm arquivo continuam aparecendo na ficha. */
export function fileSlots(
  today: string,
  existing: Pick<ClientFile, "ref_month">[] = [],
): FileSlot[] {
  const recent = lastThreeMonths(today);
  const older = [
    ...new Set(
      existing.map((f) => f.ref_month).filter((m): m is string => !!m && !recent.includes(m)),
    ),
  ]
    .sort()
    .reverse();
  return [
    {
      key: "documento",
      kind: "documento",
      month: null,
      label: "Foto do documento",
      hint: "RG ou CNH, frente e verso",
      accept: PHOTO_PDF,
    },
    {
      key: "selfie_documento",
      kind: "selfie_documento",
      month: null,
      label: "Cliente segurando o documento",
      hint: "Foto com o rosto e o documento visíveis",
      accept: PHOTO,
    },
    ...[...recent, ...older].map(bankSlot),
  ];
}
export const slotKey = (f: Pick<ClientFile, "kind" | "ref_month">) =>
  f.ref_month ? `${f.kind}:${f.ref_month}` : f.kind;

export function fileError(
  file: { name: string; type: string; size: number },
  slot: Pick<FileSlot, "accept">,
): string | null {
  if (!slot.accept.split(",").includes(file.type))
    return `${file.name}: formato não aceito. Use ${slot.accept.includes("pdf") ? "foto (JPG, PNG, WEBP) ou PDF" : "foto JPG, PNG ou WEBP"}.`;
  if (file.size === 0) return `${file.name}: arquivo vazio.`;
  if (file.size > MAX_FILE_BYTES) return `${file.name}: maior que 10 MB.`;
  return null;
}

export const clientFilePath = (storeId: string, clientId: string, id: string, mime: string) =>
  `${storeId}/${clientId}/${id}.${EXT[mime] ?? "bin"}`;
