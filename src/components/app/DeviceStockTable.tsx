import { Link } from "@tanstack/react-router";
import { useCallback, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronDown, ChevronLeft, ChevronRight, Columns3, Download, ImageOff, RotateCcw, SquarePen, ZoomIn } from "lucide-react";
import { toast } from "sonner";
import { useStore } from "@/lib/store-context";
import { daysInStock, STATUS_LABEL, STATUS_VARIANT } from "@/lib/devices";
import { csvText, saveBlob, xlsxBlob } from "@/lib/download";
import { formatDate, todayISO } from "@/lib/format";
import { formatBRL, formatCents, toCents } from "@/lib/money";
import { pageWindow } from "@/lib/sale-period";
import { clampPhoto, DEFAULT_VIEW, entryDay, nextSort, parseStockView, photoColumn, PHOTO_MAX, PHOTO_MIN, PHOTO_PADDING, PHOTO_SIZES, sortStock, STOCK_COLUMNS, stockCode, stockDetail, stockTable, stockViewKey, type StockColumn, type StockRow, type StockSort, type StockView } from "@/lib/stock-view";
import { cn } from "@/lib/utils";
import { DeviceEditor } from "@/components/app/DeviceEditor";
import { DevicePhotoViewer } from "@/components/app/DevicePhotoViewer";
import { DeviceStockActions } from "@/components/app/StockItemActions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

type Row = StockRow & { photoUrl: string | null; photoCount: number };
const PAGE = 20;
const ACTIONS_WIDTH = 132;
const DESCRIPTION_MIN = 280;
const RIGHT: StockColumn[] = ["price", "cost", "quantity", "days"];
const plain = (v: string | number | null) => (v == null ? "" : formatCents(toCents(v)).replace(/^R\$\s*/, ""));
const nameOf = (d: Row) => [d.model, d.storage].filter(Boolean).join(" ");

/** Preferência guardada neste navegador, por usuário e loja. */
function useStockView(): [StockView, (v: StockView, save?: boolean) => void] {
  const { store, userId } = useStore();
  const key = stockViewKey(userId, store.id);
  const read = () => { try { return parseStockView(localStorage.getItem(key)); } catch { return DEFAULT_VIEW; } };
  const [state, setState] = useState(() => ({ key, view: read() }));
  // Trocou de loja: vale a preferência daquela loja.
  const view = state.key === key ? state.view : read();
  const update = useCallback((v: StockView, save = true) => {
    setState({ key, view: v });
    if (save) try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* sem armazenamento: vale só nesta visita */ }
  }, [key]);
  return [view, update];
}

function Photo({ d, size, onOpen }: { d: Row; size: number; onOpen: () => void }) {
  const [failed, setFailed] = useState<string | null>(null);
  const box = "relative block shrink-0 overflow-hidden rounded-md bg-muted";
  if (!d.photoUrl || failed === d.photoUrl)
    return <div role="img" aria-label="Sem foto" title="Sem foto" className={cn(box, "grid place-items-center text-muted-foreground/50")} style={{ width: size, height: size }}><ImageOff className="h-5 w-5" /></div>;
  return (
    <button type="button" className={cn(box, "cursor-zoom-in focus-visible:outline-2 focus-visible:outline-ring")} style={{ width: size, height: size }} aria-label={`Ampliar foto de ${nameOf(d)}`} onClick={onOpen}>
      <img src={d.photoUrl} alt={nameOf(d)} loading="lazy" draggable={false} className="h-full w-full object-contain object-center" onError={() => setFailed(d.photoUrl)} />
      {d.photoCount > 1 && size >= 72 && <span className="absolute bottom-1 right-1 rounded bg-background/85 px-1 text-[10px] font-medium">{d.photoCount} fotos</span>}
    </button>
  );
}

/** Lista de aparelhos em tabela, na ordem do Mercado Phone, com coluna de fotos ajustável. No celular, em cartões. */
export function DeviceStockTable({ rows, page, onPage }: { rows: Row[]; page: number; onPage: (page: number) => void }) {
  const { perms } = useStore();
  const [view, setView] = useStockView();
  const [sort, setSort] = useState<StockSort>(null);
  const [open, setOpen] = useState<Row | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const drag = useRef<{ x: number; photo: number } | null>(null);

  const allowed = STOCK_COLUMNS.filter((c) => c.key !== "cost" || perms.viewCosts);
  const cols = allowed.filter((c) => !view.hidden.includes(c.key));
  // "Cód." fica antes da descrição, como no Mercado Phone; as outras, depois.
  const before = cols.filter((c) => c.key === "code"), after = cols.filter((c) => c.key !== "code");
  const sorted = sortStock(rows, sort);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const current = Math.min(page, pages);
  const shown = sorted.slice((current - 1) * PAGE, current * PAGE);
  const minWidth = ACTIONS_WIDTH + photoColumn(view.photo) + DESCRIPTION_MIN + cols.reduce((a, c) => a + c.width, 0);
  const total = (k: "sale_price" | "cost") => plain(rows.reduce((a, d) => a + toCents(d[k] ?? 0), 0) / 100);
  const isDefault = JSON.stringify(view) === JSON.stringify(DEFAULT_VIEW);
  const setPhoto = (px: number, save = true) => setView({ ...view, photo: clampPhoto(px) }, save);

  function down(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, photo: view.photo };
  }
  function move(e: PointerEvent<HTMLDivElement>) { if (drag.current) setPhoto(drag.current.photo + e.clientX - drag.current.x, false); }
  function up(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    drag.current = null;
    if (d) setPhoto(e.type === "pointerup" ? d.photo + e.clientX - d.x : view.photo);
  }
  function keys(e: KeyboardEvent<HTMLDivElement>) {
    const step = e.key === "ArrowRight" ? 8 : e.key === "ArrowLeft" ? -8 : 0;
    if (step) { e.preventDefault(); setPhoto(view.photo + step); }
  }
  async function exportFile(kind: "csv" | "xlsx") {
    try {
      const table = stockTable(sorted, perms.viewCosts);
      saveBlob(kind === "csv" ? new Blob([csvText(table)], { type: "text/csv;charset=utf-8" }) : await xlsxBlob(table, "Estoque"), `estoque-${todayISO()}.${kind}`);
    } catch { toast.error("Não foi possível exportar."); }
  }
  const header = (key: NonNullable<StockSort>["key"], label: string, right = false) => {
    const on = sort?.key === key;
    const Icon = !on ? ArrowUpDown : sort.dir === 1 ? ArrowUp : ArrowDown;
    return (
      <th key={key} scope="col" aria-sort={on ? (sort.dir === 1 ? "ascending" : "descending") : "none"} className={cn("px-3 py-2 font-medium", right && "text-right")}>
        <button type="button" className="inline-flex max-w-full items-center gap-1 whitespace-nowrap hover:text-foreground" onClick={() => { setSort(nextSort(sort, key)); onPage(1); }}>{label}<Icon className={cn("h-3 w-3 shrink-0", !on && "opacity-40")} /></button>
      </th>
    );
  };
  const status = (d: Row) => <Badge className={cn("rounded-full", STATUS_VARIANT[d.status])} variant="secondary">{STATUS_LABEL[d.status]}</Badge>;
  const cell = (d: Row, key: StockColumn) => {
    switch (key) {
      case "code": return stockCode(d) || "—";
      case "imei": return d.imei1 ?? "—";
      case "price": return d.sale_price != null ? <span className="font-semibold">{plain(d.sale_price)}</span> : <span className="text-muted-foreground">Pendente</span>;
      case "cost": return d.cost != null ? plain(d.cost) : <span className="text-muted-foreground">Não informado</span>;
      case "quantity": return 1;
      case "entry": return formatDate(entryDay(d));
      case "days": return daysInStock(d.acquired_at, d.created_at);
      case "status": return status(d);
    }
  };
  const td = (d: Row, c: { key: StockColumn }) => <td key={c.key} className={cn("truncate px-3 py-1.5", RIGHT.includes(c.key) && "text-right tabular-nums")}>{cell(d, c.key)}</td>;
  const actions = (d: Row) => {
    const round = "h-8 w-8 shrink-0 rounded-full";
    return (
      <div className="flex gap-1">
        <Button asChild variant="outline" size="icon" className={round}><Link to="/app/estoque/$id" params={{ id: d.id }} title="Ver ficha" aria-label={`Ver ficha de ${nameOf(d)}`}><ZoomIn className="h-4 w-4" /></Link></Button>
        {perms.manageInventory && <>
          <Button variant="outline" size="icon" className={round} title="Editar" aria-label={`Editar ${nameOf(d)}`} onClick={() => setEditing(d.id)}><SquarePen className="h-4 w-4" /></Button>
          <DeviceStockActions deviceId={d.id} triggerClassName={round} />
        </>}
      </div>
    );
  };
  const pill = "h-9 rounded-full";

  return (
    <div className="rounded-xl border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-2 p-3">
        <h2 className="font-semibold">Listagem de estoque</h2>
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label="Tamanho das fotos" className="flex items-center gap-1 rounded-full bg-muted p-0.5 pl-3">
            <span className="mr-1 text-xs text-muted-foreground">Tamanho das fotos</span>
            {PHOTO_SIZES.map(([label, px]) => <button key={px} type="button" aria-pressed={view.photo === px} title={`${px} px`} onClick={() => setPhoto(px)} className={cn("rounded-full px-3 py-1.5 text-xs font-medium", view.photo === px ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}>{label}</button>)}
          </div>
          {!isDefault && <Button variant="ghost" size="sm" className={pill} onClick={() => setView(DEFAULT_VIEW)}><RotateCcw className="mr-1 h-4 w-4" />Restaurar visualização padrão</Button>}
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button variant="outline" size="sm" className={cn(pill, "hidden md:inline-flex")}><Columns3 className="mr-1 h-4 w-4" />Colunas<ChevronDown className="ml-1 h-3 w-3" /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">{allowed.map((c) => <DropdownMenuCheckboxItem key={c.key} checked={!view.hidden.includes(c.key)} onSelect={(e) => e.preventDefault()} onCheckedChange={(v) => setView({ ...view, hidden: v ? view.hidden.filter((k) => k !== c.key) : [...view.hidden, c.key] })}>{c.label}</DropdownMenuCheckboxItem>)}</DropdownMenuContent>
          </DropdownMenu>
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button variant="outline" size="sm" className={pill}><Download className="mr-1 h-4 w-4" />Exportar<ChevronDown className="ml-1 h-3 w-3" /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end"><DropdownMenuItem onSelect={() => void exportFile("csv")}>CSV</DropdownMenuItem><DropdownMenuItem onSelect={() => void exportFile("xlsx")}>Excel (XLSX)</DropdownMenuItem></DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <div className="hidden overflow-x-auto md:block">
        <table className="w-full table-fixed text-sm" style={{ minWidth }}>
          {/* A descrição não tem largura fixa: fica com o espaço que sobra, nunca menos que DESCRIPTION_MIN. */}
          <colgroup><col style={{ width: ACTIONS_WIDTH }} /><col style={{ width: photoColumn(view.photo) }} />{before.map((c) => <col key={c.key} style={{ width: c.width }} />)}<col />{after.map((c) => <col key={c.key} style={{ width: c.width }} />)}</colgroup>
          <thead><tr className="border-b text-left text-xs text-muted-foreground">
            <th scope="col" className="px-3 py-2"><span className="sr-only">Ações</span></th>
            <th scope="col" className="relative px-3 py-2 font-medium">Foto
              <div role="separator" tabIndex={0} aria-orientation="vertical" aria-label="Largura da coluna Foto" aria-valuenow={view.photo} aria-valuemin={PHOTO_MIN} aria-valuemax={PHOTO_MAX} title="Arraste para ajustar a foto"
                className="group absolute inset-y-0 -right-1.5 z-10 flex w-3 cursor-col-resize touch-none select-none justify-center focus-visible:outline-none"
                onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onClick={(e) => e.stopPropagation()} onKeyDown={keys}>
                <span className="my-1.5 w-0.5 rounded bg-border group-hover:bg-gold group-focus-visible:bg-gold group-active:bg-gold" />
              </div>
            </th>
            {before.map((c) => header(c.key, c.label))}
            {header("description", "Descrição completa")}
            {after.map((c) => header(c.key, c.label, RIGHT.includes(c.key)))}
          </tr></thead>
          <tbody>{shown.map((d) => (
            <tr key={d.id} className="border-b hover:bg-muted/40">
              <td className="px-3 py-1.5">{actions(d)}</td>
              <td className="py-1.5" style={{ paddingInline: PHOTO_PADDING / 2 }}><Photo d={d} size={view.photo} onOpen={() => setOpen(d)} /></td>
              {before.map((c) => td(d, c))}
              <td className="px-3 py-1.5"><Link to="/app/estoque/$id" params={{ id: d.id }} className="line-clamp-2 font-medium underline-offset-2 hover:underline">{nameOf(d)}</Link><p className="line-clamp-2 text-xs text-muted-foreground" title={stockDetail(d)}>{stockDetail(d)}</p></td>
              {after.map((c) => td(d, c))}
            </tr>))}</tbody>
          <tfoot><tr className="font-semibold"><td colSpan={3 + before.length} className="px-3 py-2">Total dos {rows.length} aparelhos</td>{after.map((c) => <td key={c.key} className={cn("truncate px-3 py-2", RIGHT.includes(c.key) && "text-right tabular-nums")}>{c.key === "price" ? total("sale_price") : c.key === "cost" ? total("cost") : c.key === "quantity" ? rows.length : ""}</td>)}</tr></tfoot>
        </table>
      </div>

      <ul className="divide-y border-t md:hidden">{shown.map((d) => (
        <li key={d.id} className="flex gap-3 p-3">
          {/* No celular a foto vai até 160 px, para sobrar espaço para os dados. */}
          <Photo d={d} size={Math.min(view.photo, 160)} onOpen={() => setOpen(d)} />
          <div className="min-w-0 flex-1 space-y-1">
            <Link to="/app/estoque/$id" params={{ id: d.id }} className="block break-words font-medium leading-tight">{nameOf(d)}</Link>
            <p className="break-words text-xs text-muted-foreground">{stockDetail(d)}</p>
            {d.imei1 && <p className="break-all text-xs text-muted-foreground">IMEI {d.imei1}</p>}
            <p className="font-display font-semibold">{d.sale_price != null ? formatBRL(d.sale_price) : "Preço pendente"}</p>
            {perms.viewCosts && <p className="text-xs text-muted-foreground">Custo: {d.cost != null ? formatBRL(d.cost) : "não informado"}</p>}
            <div className="flex flex-wrap items-center gap-2">{status(d)}<span className="text-xs text-muted-foreground">{daysInStock(d.acquired_at, d.created_at)} dias</span></div>
            {actions(d)}
          </div>
        </li>))}</ul>

      <div className="space-y-2 border-t p-3 text-center">
        <p className="text-sm text-muted-foreground">{(current - 1) * PAGE + 1} a {(current - 1) * PAGE + shown.length} de {rows.length} registros</p>
        {pages > 1 && <nav aria-label="Páginas" className="flex flex-wrap justify-center gap-1">
          <Button variant="ghost" size="icon" className="h-8 w-8 rounded-full" aria-label="Página anterior" disabled={current === 1} onClick={() => onPage(current - 1)}><ChevronLeft className="h-4 w-4" /></Button>
          {pageWindow(current, pages).map((n) => <Button key={n} variant={n === current ? "default" : "ghost"} size="icon" className="h-8 w-8 rounded-full" aria-label={`Página ${n}`} {...(n === current ? { "aria-current": "page" as const } : {})} onClick={() => onPage(n)}>{n}</Button>)}
          <Button variant="ghost" size="icon" className="h-8 w-8 rounded-full" aria-label="Próxima página" disabled={current === pages} onClick={() => onPage(current + 1)}><ChevronRight className="h-4 w-4" /></Button>
        </nav>}
      </div>
      {editing && <DeviceEditor deviceId={editing} onClose={() => setEditing(null)} />}
      {open && <DevicePhotoViewer device={{ id: open.id, name: nameOf(open) }} onClose={() => setOpen(null)} />}
    </div>
  );
}
