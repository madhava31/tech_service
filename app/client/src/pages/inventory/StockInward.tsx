import { MovementDateField, todayIST } from '../../components/MovementDateField';
import { QuickEntryModal } from '../../components/QuickEntryModal';
import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  api,
  StockReceipt,
  Warehouse,
  Product,
  ExcelAnalyzeResponse,
  ExcelPreviewResponse,
} from '../../api';
import { Pagination } from '../../components/Pagination';
import { CompanySelect } from '../../components/CompanySelect';
import SearchableSelect from '../../components/SearchableSelect';

const PAGE_SIZE = 20;

function formatNumber(n: number | undefined | null) {
  return Number(n || 0).toLocaleString('en-IN');
}

function formatDate(d: string | null | undefined) {
  if (!d) return '—';
  return new Date(d).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function ReceiptStatusBadge({ status }: { status: string }) {
  if (status === 'CONFIRMED') {
    return (
      <span className="px-2 py-0.5 bg-goodbg text-good border border-goodbg rounded text-[11px] font-medium">
        Confirmed
      </span>
    );
  }
  if (status === 'DRAFT') {
    return (
      <span className="px-2 py-0.5 bg-warnbg text-warn border border-warnbg rounded text-[11px] font-medium">
        Draft (Staged)
      </span>
    );
  }
  return (
    <span className="px-2 py-0.5 bg-badbg text-bad border border-badbg rounded text-[11px] font-medium">
      Cancelled
    </span>
  );
}

interface ManualLineItem {
  productId: number;
  partNo: string;
  quantity: string;
  notes: string;
  /** Serial numbers, one per line (Mettler only). */
  serials: string;
  /** A product that is not in the list yet: it is added to the catalogue when the receipt is saved. */
  isNew?: boolean;
  newPartNo?: string;
  newDescription?: string;
  newUnit?: string;
}

/** Serial numbers typed or pasted: one per line (commas and semicolons also separate them). */
const parseSerials = (text: string) => text.split(/[\r\n,;]+/).map((s) => s.trim().replace(/\s+/g, ' ')).filter(Boolean);
const isMettler = (make: string) => /mettler/i.test(make);

export default function StockInward() {
  const navigate = useNavigate();

  const [receipts, setReceipts] = useState<StockReceipt[]>([]);
  const [total, setTotal] = useState(0);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [quickOpen, setQuickOpen] = useState(false);
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Filters
  const [search, setSearch] = useState('');
  const [selectedWarehouse, setSelectedWarehouse] = useState('');
  const [selectedStatus, setSelectedStatus] = useState('');
  const [selectedSource, setSelectedSource] = useState('');
  const [page, setPage] = useState(1);

  // Manual Receipt Modal State
  const [manualModalOpen, setManualModalOpen] = useState(false);
  const [manualWarehouseId, setManualWarehouseId] = useState<number | ''>('');
  const [manualReceiptNumber, setManualReceiptNumber] = useState('');
  const [manualSourceType, setManualSourceType] = useState('MANUAL');
  const [manualSourceRef, setManualSourceRef] = useState('');
  const [manualDate, setManualDate] = useState(todayIST());
  const [manualNotes, setManualNotes] = useState('');
  const [manualItems, setManualItems] = useState<ManualLineItem[]>([]);
  const [manualConfirmImmediately, setManualConfirmImmediately] = useState(true);
  const [manualMake, setManualMake] = useState('');
  // The product list follows the company chosen: only that company's products, unless "show all products" is ticked.
  const [manualShowAll, setManualShowAll] = useState(false);
  const [manualSaving, setManualSaving] = useState(false);
  const [manualError, setManualError] = useState('');

  // Excel Wizard Modal State
  const [excelModalOpen, setExcelModalOpen] = useState(false);
  const [excelStep, setExcelStep] = useState<'upload' | 'mapping' | 'preview' | 'success'>('upload');
  const [excelFile, setExcelFile] = useState<File | null>(null);
  const [excelAnalysis, setExcelAnalysis] = useState<ExcelAnalyzeResponse | null>(null);
  const [excelWarehouseId, setExcelWarehouseId] = useState<number | ''>('');
  const [excelSheetName, setExcelSheetName] = useState('');
  const [excelPartNoCol, setExcelPartNoCol] = useState('');
  const [excelQtyCol, setExcelQtyCol] = useState('');
  const [excelDescCol, setExcelDescCol] = useState('');
  const [excelNotesCol, setExcelNotesCol] = useState('');
  const [excelAutoCreate, setExcelAutoCreate] = useState(true);
  const [excelMake, setExcelMake] = useState('');
  const [excelPreview, setExcelPreview] = useState<ExcelPreviewResponse | null>(null);
  const [excelReceiptNumber, setExcelReceiptNumber] = useState('');
  const [excelSourceRef, setExcelSourceRef] = useState('');
  const [excelDate, setExcelDate] = useState(todayIST());
  const [excelNotes, setExcelNotes] = useState('');
  const [excelBusy, setExcelBusy] = useState(false);
  const [excelError, setExcelError] = useState('');
  const [createdReceiptId, setCreatedReceiptId] = useState<number | null>(null);

  // Load initial data
  const loadReceipts = () => {
    setLoading(true);
    setError('');

    const offset = (page - 1) * PAGE_SIZE;
    api.inventory.receipts
      .list({
        warehouseId: selectedWarehouse ? Number(selectedWarehouse) : undefined,
        status: selectedStatus || undefined,
        sourceType: selectedSource || undefined,
        q: search.trim() || undefined,
        limit: PAGE_SIZE,
        offset,
      })
      .then((res) => {
        setReceipts(res.receipts);
        setTotal(res.total);
      })
      .catch((err) => {
        console.error('Failed to load receipts:', err);
        setError(err.message || 'Failed to load stock receipts');
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadReceipts();
  }, [page, selectedWarehouse, selectedStatus, selectedSource]);

  useEffect(() => {
    api.inventory
      .listWarehouses(true)
      .then((whs) => {
        setWarehouses(whs);
        if (whs.length === 1) {
          setManualWarehouseId(whs[0].id);
          setExcelWarehouseId(whs[0].id);
        } else {
          const def = whs.find((w) => w.is_default === 1);
          if (def) {
            setManualWarehouseId(def.id);
            setExcelWarehouseId(def.id);
          }
        }
      })
      .catch((err) => console.error('Failed to load warehouses:', err));

    api.products
      .list()
      .then(setProducts)
      .catch((err) => console.error('Failed to load product catalogue:', err));
  }, []);

  // --- Manual Receipt Handlers ---
  const openManualModal = () => {
    const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const rand = Math.floor(1000 + Math.random() * 9000);
    setManualReceiptNumber(`SR-${today}-${rand}`);
    setManualSourceType('MANUAL');
    setManualSourceRef('');
    setManualNotes('');
    setManualItems([
      { productId: products[0]?.id || 0, partNo: products[0]?.part_no || '', quantity: '10', notes: '', serials: '' },
    ]);
    setManualConfirmImmediately(true);
    setManualMake('');
    setManualShowAll(false);
    setManualError('');
    setManualModalOpen(true);
  };

  const companyProducts = useMemo(
    () => (manualMake && !manualShowAll ? products.filter((p) => (p.make || '').trim().toLowerCase() === manualMake.trim().toLowerCase()) : products),
    [products, manualMake, manualShowAll]
  );

  // The choices of the product picker: "part number — name (unit)". Typing part of the part number or the name narrows the list.
  const productOptions = useMemo(
    () => companyProducts.map((p) => ({ value: String(p.id), label: `${p.part_no} — ${p.description} (${p.unit || 'Nos'})` })),
    [companyProducts]
  );

  // Choosing a company narrows the product lists; lines that hold a product of another company move to the first product of this one.
  const chooseCompany = (value: string) => {
    setManualMake(value);
    setManualShowAll(false);
    const list = value ? products.filter((p) => (p.make || '').trim().toLowerCase() === value.trim().toLowerCase()) : products;
    setManualItems((prev) =>
      prev.map((it) => (list.some((p) => p.id === it.productId) ? it : { ...it, productId: list[0]?.id || 0, partNo: list[0]?.part_no || '' }))
    );
  };

  const addManualItem = () => {
    const firstProd = companyProducts[0];
    setManualItems([
      ...manualItems,
      { productId: firstProd?.id || 0, partNo: firstProd?.part_no || '', quantity: '1', notes: '', serials: '' },
    ]);
  };

  const removeManualItem = (index: number) => {
    if (manualItems.length <= 1) return;
    setManualItems(manualItems.filter((_, idx) => idx !== index));
  };

  const updateManualItem = (index: number, field: keyof ManualLineItem, value: any) => {
    const updated = [...manualItems];
    if (field === 'productId') {
      const prod = products.find((p) => p.id === Number(value));
      updated[index] = {
        ...updated[index],
        productId: Number(value),
        partNo: prod?.part_no || '',
      };
    } else if (field === 'serials') {
      // The quantity follows the serial numbers: one unit each.
      const n = parseSerials(String(value)).length;
      updated[index] = { ...updated[index], serials: String(value), ...(n > 0 ? { quantity: String(n) } : {}) };
    } else {
      updated[index] = { ...updated[index], [field]: value };
    }
    setManualItems(updated);
  };

  const handleManualSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualWarehouseId) {
      setManualError('Please select a warehouse facility');
      return;
    }
    if (!manualMake.trim()) {
      setManualError('Please select the company these products belong to');
      return;
    }
    if (manualItems.length === 0) {
      setManualError('At least one product line item is required');
      return;
    }

    // A new product needs its part number and description; a line picking from the list needs a product.
    for (let i = 0; i < manualItems.length; i++) {
      const it = manualItems[i];
      if (it.isNew) {
        if (!it.newPartNo?.trim()) return setManualError(`Row ${i + 1}: enter the part number of the new product.`);
        if (!it.newDescription?.trim()) return setManualError(`Row ${i + 1}: enter the description of the new product.`);
        if (it.newPartNo.trim().length > 60) return setManualError(`Row ${i + 1}: the part number can be at most 60 characters.`);
      } else if (!it.productId) {
        return setManualError(`Row ${i + 1}: choose a product, or add it as a new product.`);
      }
    }

    // Validate quantities
    for (let i = 0; i < manualItems.length; i++) {
      const q = Number(manualItems[i].quantity);
      if (isNaN(q) || q <= 0) {
        setManualError(`Row ${i + 1} has an invalid quantity: must be greater than zero`);
        return;
      }
    }

    // Mettler units are received one serial number each: one serial number per unit, none typed twice.
    if (isMettler(manualMake)) {
      if (!manualConfirmImmediately) {
        setManualError('Mettler stock is saved with its serial numbers, so confirm the receipt straight away.');
        return;
      }
      const seen = new Set<string>();
      for (let i = 0; i < manualItems.length; i++) {
        const list = parseSerials(manualItems[i].serials);
        if (list.length !== Number(manualItems[i].quantity)) {
          setManualError(`Row ${i + 1}: enter ${manualItems[i].quantity} serial number${Number(manualItems[i].quantity) === 1 ? '' : 's'}, one per unit (${list.length} entered).`);
          return;
        }
        for (const s of list) {
          const it = manualItems[i];
          const k = `${it.isNew ? `new:${(it.newPartNo || '').trim().toUpperCase()}` : it.productId}|${s.toLowerCase()}`;
          if (seen.has(k)) {
            setManualError(`Serial number ${s} is entered twice for the same product.`);
            return;
          }
          seen.add(k);
        }
      }
    }

    setManualSaving(true);
    setManualError('');

    // New products are added to the catalogue first (a part number that already exists is used as it is), so the lines
    // below can refer to them. The receipt then saves the company on them like on every other product.
    let lines = manualItems;
    try {
      const added: Product[] = [];
      lines = [];
      for (const it of manualItems) {
        if (!it.isNew) { lines.push(it); continue; }
        const partNo = (it.newPartNo || '').trim();
        const known = [...products, ...added].find((p) => (p.part_no || '').trim().toUpperCase() === partNo.toUpperCase());
        const prod = known || (await api.products.create({ part_no: partNo, description: (it.newDescription || '').trim(), unit: (it.newUnit || '').trim() || 'Nos', default_price: 0 }));
        if (!known) added.push(prod);
        lines.push({ ...it, isNew: false, productId: prod.id, partNo: prod.part_no });
      }
      if (added.length) {
        setProducts((prev) => [...prev, ...added.filter((a) => !prev.some((p) => p.id === a.id))]);
        setManualItems(lines);
      }
    } catch (err: any) {
      setManualError(`Could not add the new product: ${err.message || 'please try again.'}`);
      setManualSaving(false);
      return;
    }

    // Aggregate duplicate products before submission
    const aggregated = new Map<number, { productId: number; quantity: number; notes: string; serials: string[] }>();
    for (const item of lines) {
      const qty = Number(item.quantity);
      if (aggregated.has(item.productId)) {
        const existing = aggregated.get(item.productId)!;
        existing.quantity += qty;
        existing.serials.push(...(isMettler(manualMake) ? parseSerials(item.serials) : []));
        if (item.notes && !existing.notes) existing.notes = item.notes;
      } else {
        aggregated.set(item.productId, {
          productId: item.productId,
          quantity: qty,
          notes: item.notes,
          serials: isMettler(manualMake) ? parseSerials(item.serials) : [],
        });
      }
    }

    try {
      const res = await api.inventory.receipts.create({
        warehouseId: Number(manualWarehouseId),
        receiptNumber: manualReceiptNumber.trim() || undefined,
        sourceType: manualSourceType,
        sourceReference: manualSourceRef.trim() || undefined,
        receiptDate: manualDate || undefined,
        notes: manualNotes.trim() || undefined,
        items: Array.from(aggregated.values()).map((it) => ({ ...it, serials: it.serials.length ? it.serials : undefined })),
        confirmImmediately: manualConfirmImmediately,
        make: manualMake.trim(),
      });

      setManualModalOpen(false);
      loadReceipts();
      navigate(`/inventory/stock-inward/${res.id}`);
    } catch (err: any) {
      console.error('Failed to create manual receipt:', err);
      setManualError(err.message || 'Failed to create manual stock receipt');
    } finally {
      setManualSaving(false);
    }
  };

  // --- Excel Wizard Handlers ---
  const openExcelModal = () => {
    setExcelStep('upload');
    setExcelFile(null);
    setExcelAnalysis(null);
    setExcelPreview(null);
    setExcelError('');
    setCreatedReceiptId(null);
    const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const rand = Math.floor(1000 + Math.random() * 9000);
    setExcelReceiptNumber(`SR-EXCEL-${today}-${rand}`);
    setExcelSourceRef('');
    setExcelNotes('');
    setExcelMake('');
    setExcelModalOpen(true);
  };

  const handleExcelFileSelect = async (file: File) => {
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      setExcelError('File exceeds 5MB limit');
      return;
    }
    const ext = file.name.toLowerCase();
    if (!ext.endsWith('.xlsx') && !ext.endsWith('.xls')) {
      setExcelError('Please select a valid Excel file (.xlsx or .xls)');
      return;
    }

    setExcelFile(file);
    setExcelError('');
    setExcelBusy(true);

    try {
      const analysis = await api.inventory.receipts.analyzeExcel(file);
      setExcelAnalysis(analysis);
      if (analysis.sheets.length > 0) {
        setExcelSheetName(analysis.sheets[0].name);
      }
      setExcelPartNoCol(analysis.suggestedPartNoColumn || analysis.sheets[0]?.headers[0] || '');
      setExcelQtyCol(analysis.suggestedQuantityColumn || analysis.sheets[0]?.headers[1] || '');
      setExcelNotesCol(analysis.suggestedNotesColumn || '');

      const descRegex = /^(discription|description|material|product[_\s-]?name|item[_\s-]?name|desc)/i;
      const foundDesc = analysis.sheets[0]?.headers.find((h) => descRegex.test(h)) || '';
      setExcelDescCol(foundDesc);

      setExcelStep('mapping');
    } catch (err: any) {
      console.error('Failed to analyze Excel file:', err);
      setExcelError(err.message || 'Failed to analyze Excel file');
    } finally {
      setExcelBusy(false);
    }
  };

  const handleExcelPreview = async (forceAutoCreate?: boolean) => {
    if (!excelFile || !excelWarehouseId || !excelPartNoCol || !excelQtyCol) {
      setExcelError('Please select warehouse, Part Number column, and Quantity column');
      return;
    }
    if (!excelMake.trim()) {
      setExcelError('Please select the company these products belong to');
      return;
    }

    setExcelBusy(true);
    setExcelError('');

    const isExplicitBool = typeof forceAutoCreate === 'boolean' ? forceAutoCreate : undefined;
    const shouldAutoCreate = isExplicitBool !== undefined ? isExplicitBool : excelAutoCreate;
    if (isExplicitBool) setExcelAutoCreate(true);

    try {
      const preview = await api.inventory.receipts.previewExcel({
        file: excelFile,
        warehouseId: Number(excelWarehouseId),
        sheetName: excelSheetName || undefined,
        partNoColumn: excelPartNoCol,
        quantityColumn: excelQtyCol,
        descriptionColumn: excelDescCol || undefined,
        notesColumn: excelNotesCol || undefined,
        autoCreateProducts: shouldAutoCreate,
      });
      setExcelPreview(preview);
      setExcelStep('preview');
    } catch (err: any) {
      console.error('Failed to generate Excel preview:', err);
      setExcelError(err.message || 'Failed to preview stock receipt data');
    } finally {
      setExcelBusy(false);
    }
  };

  const handleExcelConfirm = async () => {
    if (!excelPreview || excelPreview.validItems.length === 0 || !excelWarehouseId) {
      setExcelError('No valid items to restock');
      return;
    }

    setExcelBusy(true);
    setExcelError('');

    try {
      const items = excelPreview.validItems.map((item) => ({
        productId: item.productId,
        quantity: item.incomingQuantity,
        notes: item.isDamaged
          ? (item.notes || '⚠️ Damaged Stock (from Excel)')
          : (item.notes || undefined),
        isDamaged: item.isDamaged || false,
      }));
      // 0-quantity rows add no stock (the server skips them) but still get the chosen company.
      for (const z of excelPreview.zeroStockItems || []) {
        items.push({ productId: z.productId, quantity: 0, notes: undefined, isDamaged: false });
      }

      const receipt = await api.inventory.receipts.create({
        warehouseId: Number(excelWarehouseId),
        receiptNumber: excelReceiptNumber.trim() || undefined,
        sourceType: 'EXCEL_IMPORT',
        sourceReference: excelSourceRef.trim() || excelFile?.name,
        receiptDate: excelDate || undefined,
        notes: excelNotes.trim() || `Imported from ${excelFile?.name}`,
        items,
        confirmImmediately: true,
        make: excelMake.trim(),
      });

      setCreatedReceiptId(receipt.id);
      setExcelStep('success');
      loadReceipts();
    } catch (err: any) {
      console.error('Failed to confirm Excel stock receipt:', err);
      setExcelError(err.message || 'Failed to confirm stock receipt');
    } finally {
      setExcelBusy(false);
    }
  };

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="ts-page-pad flex flex-col gap-4 pb-6">
      {/* Header */}
      <div className="ts-phead !mb-2 justify-between">
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center gap-2 text-xs text-subtle">
            <Link to="/inventory" className="hover:text-fg transition-colors">
              Inventory
            </Link>
            <span>/</span>
            <span className="text-fg">Stock Inward</span>
          </div>
          <h1 className="ts-title">
            Stock Inward & Restocking
          </h1>
          <p className="ts-muted m-0 mt-1.5 text-[14px]">
            Receive new physical inventory into warehouse facilities manually or via Excel import.
          </p>
        </div>
        <div className="flex gap-2.5 flex-wrap">
          <button
            onClick={() => setQuickOpen(true)}
            className="inline-flex items-center gap-2 px-4 py-2 bg-accent2 hover:bg-accent2/85 text-onaccent font-semibold rounded-lg text-xs transition-colors"
            title="Paste or type part number and quantity lines to receive a whole delivery at once"
          >
            <span>⚡</span>
            <span>Quick entry (paste list)</span>
          </button>
          <button
            onClick={openManualModal}
            className="inline-flex items-center gap-2 px-3.5 py-2 bg-surface hover:bg-tile text-fg border border-line2 rounded-lg text-xs font-semibold transition-colors"
          >
            <span>📝</span>
            <span>+ Manual Stock Receipt</span>
          </button>
          <button
            onClick={openExcelModal}
            className="inline-flex items-center gap-2 px-4 py-2 bg-accent2 hover:bg-accent2/85 text-onaccent font-semibold rounded-lg text-xs transition-colors"
          >
            <span>📊</span>
            <span>Upload Excel</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-badbg border border-badbg text-bad flex items-center justify-between">
          <div className="flex items-center gap-3">
            <span>⚠️</span>
            <span className="text-sm">{error}</span>
          </div>
          <button
            onClick={loadReceipts}
            className="px-3 py-1 bg-badbg hover:bg-badbg text-bad rounded text-xs"
          >
            Retry
          </button>
        </div>
      )}

      {/* Filter Control Bar */}
      <div className="ts-card ts-white ts-tbl flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 flex-1 flex-wrap">
          {/* Search */}
          <div className="relative min-w-[220px]">
            <input
              type="text"
              placeholder="Search receipt #, reference..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && loadReceipts()}
              className="w-full bg-surface border border-line2 rounded-lg px-3 py-2 text-xs text-fg placeholder-faint focus:outline-none focus:border-accent2"
            />
          </div>

          {/* Warehouse Selector */}
          <select
            value={selectedWarehouse}
            onChange={(e) => {
              setSelectedWarehouse(e.target.value);
              setPage(1);
            }}
            className="bg-surface border border-line2 rounded-lg px-3 py-2 text-xs text-fg focus:outline-none focus:border-accent2"
          >
            <option value="">All Warehouses</option>
            {warehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {w.code} - {w.name}
              </option>
            ))}
          </select>

          {/* Status Filter */}
          <select
            value={selectedStatus}
            onChange={(e) => {
              setSelectedStatus(e.target.value);
              setPage(1);
            }}
            className="bg-surface border border-line2 rounded-lg px-3 py-2 text-xs text-fg focus:outline-none focus:border-accent2"
          >
            <option value="">All Statuses</option>
            <option value="CONFIRMED">Confirmed</option>
            <option value="DRAFT">Draft</option>
            <option value="CANCELLED">Cancelled</option>
          </select>

          {/* Source Filter */}
          <select
            value={selectedSource}
            onChange={(e) => {
              setSelectedSource(e.target.value);
              setPage(1);
            }}
            className="bg-surface border border-line2 rounded-lg px-3 py-2 text-xs text-fg focus:outline-none focus:border-accent2"
          >
            <option value="">All Sources</option>
            <option value="MANUAL">Manual Entry</option>
            <option value="EXCEL_IMPORT">Excel Import</option>
            <option value="VENDOR_DELIVERY">Vendor Delivery</option>
          </select>

          <button
            onClick={() => {
              setPage(1);
              loadReceipts();
            }}
            className="px-3 py-2 bg-accent2 hover:bg-accent2/85 text-onaccent font-semibold rounded-lg text-xs transition-colors"
          >
            Apply
          </button>
        </div>

        <div className="text-xs text-subtle">
          Total {total} receipts
        </div>
      </div>

      {/* Receipts Table */}
      <div className="ts-card ts-white ts-tbl overflow-hidden">
        {loading ? (
          <div className="p-8 flex flex-col gap-3">
            {[...Array(5)].map((_, i) => (
              <div key={i} className="h-12 bg-surface rounded animate-pulse" />
            ))}
          </div>
        ) : receipts.length === 0 ? (
          <div className="p-12 text-center flex flex-col items-center gap-3">
            <span className="text-3xl">📥</span>
            <p className="text-fg font-medium text-base">No stock receipts recorded</p>
            <p className="text-xs text-subtle max-w-sm">
              Use '+ Manual Stock Receipt' or 'Upload Excel' above to receive and record incoming stock.
            </p>
          </div>
        ) : (
          <div className="ts-tblwrap">
            <table className="w-full text-left text-sm border-collapse">
              <thead>
                <tr className="border-b border-line2 text-xs text-subtle uppercase tracking-wider bg-surface">
                  <th>Receipt #</th>
                  <th>Date</th>
                  <th>Facility</th>
                  <th>Source</th>
                  <th className="text-center">SKUs</th>
                  <th className="ts-r">Total Units</th>
                  <th className="text-center">Status</th>
                  <th>Created By</th>
                  <th className="ts-r">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line2">
                {receipts.map((rec) => (
                  <tr key={rec.id} className="hover:bg-surface transition-colors">
                    <td className="py-3.5 px-4 font-mono font-medium text-xs text-fg">
                      <Link
                        to={`/inventory/stock-inward/${rec.id}`}
                        className="text-fg hover:underline"
                      >
                        {rec.receipt_number}
                      </Link>
                      {rec.source_reference && (
                        <p className="text-[11px] text-subtle truncate max-w-[180px]">
                          Ref: {rec.source_reference}
                        </p>
                      )}
                    </td>
                    <td className="py-3.5 px-4 text-xs text-subtle whitespace-nowrap">
                      {formatDate(rec.created_at)}
                    </td>
                    <td className="py-3.5 px-4 text-xs text-fg">
                      <span className="font-medium">{rec.warehouse_name}</span>{' '}
                      <span className="text-subtle font-mono">({rec.warehouse_code})</span>
                    </td>
                    <td className="py-3.5 px-4 text-xs text-subtle">
                      {rec.source_type}
                    </td>
                    <td className="py-3.5 px-4 text-center">
                      <span className="px-2 py-0.5 bg-tile rounded text-[11px] font-mono text-subtle">
                        {rec.product_count || 0}
                      </span>
                    </td>
                    <td className="py-3.5 px-4 text-xs font-mono font-bold text-right text-good">
                      +{formatNumber(rec.total_quantity)}
                    </td>
                    <td className="py-3.5 px-4 text-center">
                      <ReceiptStatusBadge status={rec.status} />
                    </td>
                    <td className="py-3.5 px-4 text-xs text-subtle">
                      {rec.created_by_username || 'System'}
                    </td>
                    <td className="py-3.5 px-4 text-right">
                      <Link
                        to={`/inventory/stock-inward/${rec.id}`}
                        className="px-2.5 py-1 bg-tile hover:bg-tile text-fg border border-line2 rounded text-xs font-medium transition-colors"
                      >
                        Details →
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex justify-center mt-2">
          <Pagination page={page} totalPages={totalPages} onPageChange={(p) => setPage(p)} />
        </div>
      )}

      {/* --- MODAL 1: MANUAL STOCK RECEIPT --- */}
      {quickOpen && (
        <QuickEntryModal
          warehouses={warehouses}
          onClose={() => setQuickOpen(false)}
          onSaved={(id) => { setQuickOpen(false); loadReceipts(); navigate(`/inventory/stock-inward/${id}`); }}
        />
      )}

      {manualModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-ink/40 backdrop-blur-sm animate-fade-in overflow-y-auto">
          <div className="ts-card ts-white ts-tbl w-full max-w-3xl overflow-hidden my-8">
            <div className="p-4 border-b border-line2 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="text-lg">📝</span>
                <h3 className="font-semibold text-base text-fg">Manual Stock Receipt</h3>
              </div>
              <button
                type="button"
                onClick={() => setManualModalOpen(false)}
                className="text-subtle hover:text-fg text-lg font-bold"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleManualSubmit} className="p-5 flex flex-col gap-4">
              {manualError && (
                <div className="p-3 bg-badbg border border-badbg text-bad rounded-lg text-xs">
                  {manualError}
                </div>
              )}

              {/* Receipt Header Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="flex flex-col gap-1.5">
                  <label className="text-xs font-medium text-subtle">
                    Warehouse Facility <span className="text-bad">*</span>
                  </label>
                  <select
                    required
                    value={manualWarehouseId}
                    onChange={(e) => setManualWarehouseId(Number(e.target.value))}
                    className="bg-surface border border-line2 rounded-lg px-3 py-2 text-xs text-fg focus:outline-none focus:border-accent2"
                  >
                    <option value="">-- Select Destination Facility --</option>
                    {warehouses.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.code} - {w.name} {w.is_default === 1 ? '(Default)' : ''}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex flex-col gap-1.5">
                  <label className="text-xs font-medium text-subtle">
                    Receipt Number <span className="text-bad">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={manualReceiptNumber}
                    onChange={(e) => setManualReceiptNumber(e.target.value)}
                    className="bg-surface border border-line2 rounded-lg px-3 py-2 text-xs font-mono text-fg focus:outline-none focus:border-accent2"
                  />
                </div>

                <div className="flex flex-col gap-1.5">
                  <label className="text-xs font-medium text-subtle">Source / Vendor</label>
                  <select
                    value={manualSourceType}
                    onChange={(e) => setManualSourceType(e.target.value)}
                    className="bg-surface border border-line2 rounded-lg px-3 py-2 text-xs text-fg focus:outline-none focus:border-accent2"
                  >
                    <option value="MANUAL">Manual Restocking</option>
                    <option value="VENDOR_DELIVERY">Vendor Delivery</option>
                    <option value="PURCHASE_RECEIPT">Purchase Receipt</option>
                  </select>
                </div>

                <div className="flex flex-col gap-1.5">
                  <label className="text-xs font-medium text-subtle">
                    Vendor Delivery / Challan Ref
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. DC-9841 / INV-2024-01"
                    value={manualSourceRef}
                    onChange={(e) => setManualSourceRef(e.target.value)}
                    className="bg-surface border border-line2 rounded-lg px-3 py-2 text-xs text-fg focus:outline-none focus:border-accent2"
                  />
                </div>

                <div className="flex flex-col gap-1.5">
                  <MovementDateField
                    id="manual-date"
                    label="Date received *"
                    value={manualDate}
                    onChange={setManualDate}
                    hint="The day the stock actually arrived. It is saved in the stock history."
                    labelClass="text-xs font-medium text-subtle"
                    inputClass="w-full bg-surface border border-line2 rounded-lg px-3 py-2 text-xs text-fg focus:outline-none focus:border-accent2"
                  />
                </div>

                <div className="flex flex-col gap-1.5 sm:col-span-2">
                  <label htmlFor="manual-company" className="text-xs font-medium text-subtle">
                    Company <span className="text-bad">*</span>{' '}
                    <span className="text-faint">(saved on every product in this receipt)</span>
                  </label>
                  <CompanySelect id="manual-company" value={manualMake} onChange={chooseCompany} />
                </div>
              </div>

              {/* Line Items Table */}
              <div className="flex flex-col gap-2 pt-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-fg uppercase tracking-wider">
                    Receipt Line Items ({manualItems.length})
                  </span>
                  {manualMake && (
                    <label className="flex items-center gap-1.5 text-[11.5px] text-subtle cursor-pointer">
                      <input type="checkbox" checked={manualShowAll} onChange={(e) => setManualShowAll(e.target.checked)} />
                      {manualShowAll ? 'Showing all products' : `Showing ${companyProducts.length} ${manualMake} products. Show all`}
                    </label>
                  )}
                  <button
                    type="button"
                    onClick={addManualItem}
                    className="px-2.5 py-1 bg-tile hover:bg-tile text-fg border border-line2 rounded text-xs font-medium transition-colors"
                  >
                    + Add Line
                  </button>
                </div>

                <div className="bg-surface border border-line2 rounded-lg">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-line2 text-subtle uppercase bg-surface">
                        <th>Product / Part No</th>
                        <th className="ts-r">Inward Qty</th>
                        <th>Notes</th>
                        <th className="text-center"></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line2">
                      {manualItems.map((item, idx) => (
                        <React.Fragment key={idx}>
                        <tr>
                          <td className="py-2 px-3">
                            {item.isNew ? (
                              <div className="flex flex-col gap-1.5">
                                <div className="grid grid-cols-[1fr_2fr_70px] gap-1.5">
                                  <input
                                    type="text"
                                    maxLength={60}
                                    placeholder="Part number *"
                                    aria-label={`Row ${idx + 1} new product part number`}
                                    value={item.newPartNo || ''}
                                    onChange={(e) => updateManualItem(idx, 'newPartNo', e.target.value)}
                                    className="bg-surface2 border border-line2 rounded px-2 py-1.5 text-xs font-mono text-fg focus:outline-none focus:border-accent2"
                                  />
                                  <input
                                    type="text"
                                    placeholder="Description *"
                                    aria-label={`Row ${idx + 1} new product description`}
                                    value={item.newDescription || ''}
                                    onChange={(e) => updateManualItem(idx, 'newDescription', e.target.value)}
                                    className="bg-surface2 border border-line2 rounded px-2 py-1.5 text-xs text-fg focus:outline-none focus:border-accent2"
                                  />
                                  <input
                                    type="text"
                                    placeholder="Nos"
                                    aria-label={`Row ${idx + 1} new product unit`}
                                    value={item.newUnit || ''}
                                    onChange={(e) => updateManualItem(idx, 'newUnit', e.target.value)}
                                    className="bg-surface2 border border-line2 rounded px-2 py-1.5 text-xs text-fg focus:outline-none focus:border-accent2"
                                  />
                                </div>
                                <div className="flex items-center gap-2 text-[11px] text-subtle">
                                  <span className="px-1.5 py-0.5 rounded bg-tile text-fg">New product</span>
                                  <span>Added to the catalogue{manualMake ? ` under ${manualMake}` : ''} when you save.</span>
                                  <button type="button" className="text-accent2 hover:underline" onClick={() => updateManualItem(idx, 'isNew', false)}>
                                    Pick from the list instead
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <div className="flex flex-col gap-1">
                                <SearchableSelect
                                  size="sm"
                                  options={productOptions}
                                  value={item.productId ? String(item.productId) : ''}
                                  onChange={(v) => updateManualItem(idx, 'productId', v)}
                                  placeholder={companyProducts.length === 0 ? 'No products under this company yet' : 'Type a part number or name…'}
                                />
                                <button type="button" className="self-start text-[11px] text-accent2 hover:underline" onClick={() => updateManualItem(idx, 'isNew', true)}>
                                  Not in the list? Add a new product
                                </button>
                              </div>
                            )}
                          </td>
                          <td className="py-2 px-3 text-right">
                            <input
                              type="number"
                              min="1"
                              step="any"
                              required
                              value={item.quantity}
                              onChange={(e) => updateManualItem(idx, 'quantity', e.target.value)}
                              className="w-full bg-surface2 border border-line2 rounded px-2 py-1.5 text-xs font-mono text-right text-good focus:outline-none focus:border-accent2"
                            />
                          </td>
                          <td className="py-2 px-3">
                            <input
                              type="text"
                              placeholder="Line note..."
                              value={item.notes}
                              onChange={(e) => updateManualItem(idx, 'notes', e.target.value)}
                              className="w-full bg-surface2 border border-line2 rounded px-2 py-1.5 text-xs text-fg focus:outline-none focus:border-accent2"
                            />
                          </td>
                          <td className="py-2 px-3 text-center">
                            {manualItems.length > 1 && (
                              <button
                                type="button"
                                onClick={() => removeManualItem(idx)}
                                className="text-bad hover:text-bad font-bold text-sm"
                              >
                                ✕
                              </button>
                            )}
                          </td>
                        </tr>
                        {isMettler(manualMake) && (
                          <tr>
                            <td colSpan={4} className="px-3 pb-3">
                              <label className="block text-[11px] text-subtle mb-1">
                                Serial numbers: one per line, one per unit ({parseSerials(item.serials).length} entered). The quantity follows the count.
                              </label>
                              <textarea
                                rows={Math.min(6, Math.max(2, parseSerials(item.serials).length + 1))}
                                value={item.serials}
                                onChange={(e) => updateManualItem(idx, 'serials', e.target.value)}
                                placeholder={'C601903939\nC601903940'}
                                className="w-full bg-surface2 border border-line2 rounded px-2 py-1.5 text-xs font-mono text-fg focus:outline-none focus:border-accent2"
                              />
                            </td>
                          </tr>
                        )}
                        </React.Fragment>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Total Units Summary */}
              <div className="bg-surface border border-line2 rounded-lg p-3 flex items-center justify-between text-xs">
                <span className="text-subtle">Total Incoming Units:</span>
                <span className="font-mono font-bold text-sm text-good">
                  +{manualItems.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0)} units
                </span>
              </div>

              {/* Confirmation Option */}
              <div className="flex items-center gap-2 pt-1">
                <label className="flex items-center gap-2 cursor-pointer text-xs text-fg">
                  <input
                    type="checkbox"
                    checked={manualConfirmImmediately}
                    onChange={(e) => setManualConfirmImmediately(e.target.checked)}
                    className="rounded border-line2 text-fg focus:ring-0"
                  />
                  <span>Confirm and update physical inventory stock immediately</span>
                </label>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-line2">
                <button
                  type="button"
                  onClick={() => setManualModalOpen(false)}
                  className="px-3.5 py-2 bg-tile hover:bg-tile text-subtle rounded-lg text-xs font-medium transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={manualSaving}
                  className="px-4 py-2 bg-accent2 hover:bg-accent2/85 disabled:opacity-50 text-onaccent rounded-lg text-xs font-semibold transition-colors"
                >
                  {manualSaving ? 'Recording Receipt...' : 'Save Stock Receipt'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* --- MODAL 2: EXCEL RESTOCKING WIZARD --- */}
      {excelModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-ink/40 backdrop-blur-sm animate-fade-in overflow-y-auto">
          <div className="ts-card ts-white ts-tbl w-full max-w-4xl overflow-hidden my-8">
            <div className="p-4 border-b border-line2 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="text-lg">📊</span>
                <h3 className="font-semibold text-base text-fg">
                  Excel Stock Restocking Wizard
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setExcelModalOpen(false)}
                className="text-subtle hover:text-fg text-lg font-bold"
              >
                ✕
              </button>
            </div>

            {/* Stepper Tabs */}
            <div className="bg-surface border-b border-line2 px-6 py-2.5 flex items-center gap-4 text-xs font-medium overflow-x-auto">
              <span
                className={`px-2.5 py-1 rounded transition-colors ${
                  excelStep === 'upload' ? 'bg-goodbg text-fg font-bold border border-goodbg' : 'text-subtle'
                }`}
              >
                1. Upload File
              </span>
              <span className="text-faint">→</span>
              <span
                className={`px-2.5 py-1 rounded transition-colors ${
                  excelStep === 'mapping' ? 'bg-goodbg text-fg font-bold border border-goodbg' : 'text-subtle'
                }`}
              >
                2. Column Mapping
              </span>
              <span className="text-faint">→</span>
              <span
                className={`px-2.5 py-1 rounded transition-colors ${
                  excelStep === 'preview' ? 'bg-goodbg text-fg font-bold border border-goodbg' : 'text-subtle'
                }`}
              >
                3. Validate & Impact
              </span>
              <span className="text-faint">→</span>
              <span
                className={`px-2.5 py-1 rounded transition-colors ${
                  excelStep === 'success' ? 'bg-goodbg text-fg font-bold border border-goodbg' : 'text-subtle'
                }`}
              >
                4. Confirm & Result
              </span>
            </div>

            <div className="p-6 flex flex-col gap-4">
              {excelError && (
                <div className="p-3 bg-badbg border border-badbg text-bad rounded-lg text-xs flex items-center justify-between">
                  <span>⚠️ {excelError}</span>
                </div>
              )}

              {/* STEP 1: UPLOAD */}
              {excelStep === 'upload' && (
                <div className="flex flex-col gap-4">
                  <div className="flex flex-col items-center justify-center p-10 border-2 border-dashed border-line2 rounded-xl bg-surface gap-4">
                    <span className="text-4xl">📁</span>
                    <div className="text-center">
                      <p className="text-sm font-medium text-fg">
                        Select Excel Stock Inward File
                      </p>
                      <p className="text-xs text-subtle mt-1">
                        Supports <strong className="text-fg">.xlsx</strong> and <strong className="text-fg">.xls</strong> files (Maximum safe file size: 5MB, up to 2,000 rows).
                      </p>
                    </div>
                    <label className="cursor-pointer px-4 py-2 bg-accent2 hover:bg-accent2/85 text-onaccent font-semibold text-xs rounded-lg transition-colors shadow-card">
                      {excelBusy ? 'Analyzing Workbook...' : 'Browse File'}
                      <input
                        type="file"
                        accept=".xlsx, .xls"
                        disabled={excelBusy}
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) handleExcelFileSelect(file);
                        }}
                      />
                    </label>
                  </div>

                  {excelFile && (
                    <div className="p-3.5 bg-surface border border-line2 rounded-xl flex items-center justify-between text-xs">
                      <div className="flex items-center gap-3">
                        <span className="text-lg">📄</span>
                        <div>
                          <p className="font-medium text-fg">{excelFile.name}</p>
                          <p className="text-[11px] text-subtle">
                            {(excelFile.size / 1024).toFixed(1)} KB • Upload Status: <span className="text-good">Ready</span>
                          </p>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* STEP 2: COLUMN MAPPING & WAREHOUSE */}
              {excelStep === 'mapping' && excelAnalysis && (
                <div className="flex flex-col gap-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    {/* Destination Facility */}
                    <div className="flex flex-col gap-1.5">
                      <label className="text-xs font-medium text-subtle">
                        Destination Warehouse <span className="text-bad">*</span>
                      </label>
                      <select
                        value={excelWarehouseId}
                        onChange={(e) => setExcelWarehouseId(Number(e.target.value))}
                        className="bg-surface border border-line2 rounded-lg px-3 py-2 text-xs text-fg focus:outline-none focus:border-accent2"
                      >
                        <option value="">-- Select Destination Warehouse --</option>
                        {warehouses.map((w) => (
                          <option key={w.id} value={w.id}>
                            {w.code} - {w.name} {w.is_default === 1 ? '(Default)' : ''}
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* Worksheet Selector */}
                    <div className="flex flex-col gap-1.5">
                      <label className="text-xs font-medium text-subtle">Worksheet</label>
                      <select
                        value={excelSheetName}
                        onChange={(e) => setExcelSheetName(e.target.value)}
                        className="bg-surface border border-line2 rounded-lg px-3 py-2 text-xs text-fg focus:outline-none focus:border-accent2"
                      >
                        {excelAnalysis.sheets.map((s) => (
                          <option key={s.name} value={s.name}>
                            {s.name} ({s.rowCount} rows)
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* Company for every product in this file */}
                    <div className="flex flex-col gap-1.5 sm:col-span-2">
                      <label htmlFor="excel-company" className="text-xs font-medium text-subtle">
                        Company <span className="text-bad">*</span>{' '}
                        <span className="text-faint">(saved on every product in this file)</span>
                      </label>
                      <CompanySelect id="excel-company" value={excelMake} onChange={setExcelMake} />
                    </div>

                    {/* Part Number Column Mapping */}
                    <div className="flex flex-col gap-1.5">
                      <label className="text-xs font-medium text-subtle">
                        Part Number Column <span className="text-bad">*</span>
                      </label>
                      <select
                        value={excelPartNoCol}
                        onChange={(e) => setExcelPartNoCol(e.target.value)}
                        className="bg-surface border border-line2 rounded-lg px-3 py-2 text-xs text-fg focus:outline-none focus:border-accent2"
                      >
                        <option value="">-- Select Excel Column --</option>
                        {excelAnalysis.sheets
                          .find((s) => s.name === excelSheetName)
                          ?.headers.map((h) => (
                            <option key={h} value={h}>
                              {h}
                            </option>
                          ))}
                      </select>
                    </div>

                    {/* Quantity Column Mapping */}
                    <div className="flex flex-col gap-1.5">
                      <label className="text-xs font-medium text-subtle">
                        Quantity Column <span className="text-bad">*</span>
                      </label>
                      <select
                        value={excelQtyCol}
                        onChange={(e) => setExcelQtyCol(e.target.value)}
                        className="bg-surface border border-line2 rounded-lg px-3 py-2 text-xs text-fg focus:outline-none focus:border-accent2"
                      >
                        <option value="">-- Select Excel Column --</option>
                        {excelAnalysis.sheets
                          .find((s) => s.name === excelSheetName)
                          ?.headers.map((h) => (
                            <option key={h} value={h}>
                              {h}
                            </option>
                          ))}
                      </select>
                    </div>

                    {/* Description Column Mapping (Optional) */}
                    <div className="flex flex-col gap-1.5">
                      <label className="text-xs font-medium text-subtle">
                        Description / Material Column <span className="text-faint">(Optional)</span>
                      </label>
                      <select
                        value={excelDescCol}
                        onChange={(e) => setExcelDescCol(e.target.value)}
                        className="bg-surface border border-line2 rounded-lg px-3 py-2 text-xs text-fg focus:outline-none focus:border-accent2"
                      >
                        <option value="">-- Auto-detect / None --</option>
                        {excelAnalysis.sheets
                          .find((s) => s.name === excelSheetName)
                          ?.headers.map((h) => (
                            <option key={h} value={h}>
                              {h}
                            </option>
                          ))}
                      </select>
                    </div>

                    {/* Auto-create Toggle */}
                    <div className="flex flex-col justify-end pb-1">
                      <label className="flex items-center gap-2 cursor-pointer text-xs text-fg select-none p-2 bg-surface border border-line2 rounded-lg hover:border-accent2/50 transition-colors">
                        <input
                          type="checkbox"
                          checked={excelAutoCreate}
                          onChange={(e) => setExcelAutoCreate(e.target.checked)}
                          className="rounded border-line2 text-accent2 focus:ring-accent2 h-4 w-4"
                        />
                        <span>
                          Auto-add missing parts to <strong>Product Catalogue</strong> (List price ₹0)
                        </span>
                      </label>
                    </div>
                  </div>

                  {/* Sample Data Table */}
                  <div className="flex flex-col gap-1.5 pt-2">
                    <span className="text-xs font-medium text-subtle">
                      Sample Data from Selected Sheet:
                    </span>
                    <div className="bg-surface border border-line2 rounded-lg overflow-x-auto">
                      <table className="w-full text-left text-xs border-collapse">
                        <thead>
                          <tr className="border-b border-line2 text-subtle uppercase bg-surface">
                            {excelAnalysis.sheets
                              .find((s) => s.name === excelSheetName)
                              ?.headers.map((h) => (
                                <th key={h} className="py-2 px-3 whitespace-nowrap">
                                  {h}
                                </th>
                              ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-line2">
                          {excelAnalysis.sheets
                            .find((s) => s.name === excelSheetName)
                            ?.sampleRows.slice(0, 4)
                            .map((row, idx) => (
                              <tr key={idx}>
                                {excelAnalysis.sheets
                                  .find((s) => s.name === excelSheetName)
                                  ?.headers.map((h) => (
                                    <td key={h} className="py-1.5 px-3 text-subtle whitespace-nowrap">
                                      {row[h] || '—'}
                                    </td>
                                  ))}
                              </tr>
                            ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  <div className="flex justify-between items-center pt-3 border-t border-line2">
                    <button
                      type="button"
                      onClick={() => setExcelStep('upload')}
                      className="text-xs text-subtle hover:text-fg"
                    >
                      ← Choose different file
                    </button>
                    <button
                      type="button"
                      disabled={excelBusy || !excelWarehouseId || !excelPartNoCol || !excelQtyCol || !excelMake.trim()}
                      onClick={() => handleExcelPreview()}
                      className="px-4 py-2 bg-accent2 hover:bg-accent2/85 disabled:opacity-50 text-onaccent font-semibold text-xs rounded-lg transition-colors"
                    >
                      {excelBusy ? 'Validating against Catalogue...' : 'Validate & Preview Impact →'}
                    </button>
                  </div>
                </div>
              )}

              {/* STEP 3: PREVIEW & IMPACT */}
              {excelStep === 'preview' && excelPreview && (
                <div className="flex flex-col gap-4">
                  {/* Summary KPI Cards */}
                  <div className={`grid grid-cols-2 ${excelPreview.summary.damagedItemCount ? 'sm:grid-cols-3 md:grid-cols-6' : 'sm:grid-cols-5'} gap-3`}>
                    <div className="bg-surface border border-line2 rounded-xl p-3">
                      <span className="text-[11px] text-subtle">Total File Rows</span>
                      <div className="text-xl font-bold text-fg mt-1">
                        {excelPreview.summary.totalRows}
                      </div>
                    </div>
                    <div className="bg-surface border border-line2 rounded-xl p-3">
                      <span className="text-[11px] text-good">Valid Restock</span>
                      <div className="text-xl font-bold text-good mt-1">
                        {excelPreview.summary.validItemCount}
                      </div>
                    </div>
                    {Boolean(excelPreview.summary.damagedItemCount) && (
                      <div className="bg-red-500/10 border border-red-500/30 rounded-xl p-3 shadow-sm">
                        <span className="text-[11px] text-red-600 font-bold flex items-center gap-1">
                          <span>🔴</span> Damaged Stock
                        </span>
                        <div className="text-xl font-bold text-red-600 mt-1">
                          {excelPreview.summary.damagedItemCount} SKUs
                        </div>
                      </div>
                    )}
                    <div className="bg-surface border border-line2 rounded-xl p-3">
                      <span className="text-[11px] text-amber-500">Out of Stock (0 Qty)</span>
                      <div className="text-xl font-bold text-amber-500 mt-1">
                        {excelPreview.summary.zeroStockCount || 0}
                      </div>
                    </div>
                    <div className="bg-surface border border-line2 rounded-xl p-3">
                      <span className={`text-[11px] ${excelPreview.summary.invalidRowCount > 0 ? 'text-bad' : 'text-subtle'}`}>Invalid Rows</span>
                      <div className={`text-xl font-bold mt-1 ${excelPreview.summary.invalidRowCount > 0 ? 'text-bad' : 'text-fg'}`}>
                        {excelPreview.summary.invalidRowCount}
                      </div>
                    </div>
                    <div className="bg-surface border border-line2 rounded-xl p-3 bg-gradient-to-b from-surface to-goodbg">
                      <span className="text-[11px] text-fg">Incoming Units</span>
                      <div className="text-xl font-bold text-fg mt-1">
                        +{formatNumber(excelPreview.summary.totalIncomingUnits)}
                      </div>
                    </div>
                  </div>

                  {/* Warnings Box */}
                  {excelPreview.warnings.length > 0 && (
                    <div className="p-3.5 bg-warnbg border border-warnbg text-warn rounded-xl text-xs flex flex-col gap-1">
                      <span className="font-semibold flex items-center gap-1">
                        <span>⚠️</span> System Warnings & Information:
                      </span>
                      {excelPreview.warnings.map((w, i) => (
                        <p key={i} className="text-[11.5px] opacity-90">
                          • {w}
                        </p>
                      ))}
                    </div>
                  )}

                  {/* Out of Stock (0 Qty) Products - Catalogued as 0 Stock */}
                  {excelPreview.zeroStockItems && excelPreview.zeroStockItems.length > 0 && (
                    <div className="bg-surface border border-line2 rounded-xl p-3.5 flex flex-col gap-2">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-fg flex items-center gap-1.5">
                          <span>📦</span>
                          <span>
                            Out of Stock Products ({excelPreview.zeroStockItems.length}) — Catalogued & tracked as 0 on-hand
                          </span>
                        </span>
                        <span className="text-[11px] text-amber-500 font-medium">0 incoming units</span>
                      </div>
                      <div className="max-h-32 overflow-y-auto">
                        <table className="w-full text-left text-xs border-collapse">
                          <thead>
                            <tr className="text-subtle border-b border-line2 bg-surface">
                              <th className="py-1 px-2">Row #</th>
                              <th className="py-1 px-2">Part No</th>
                              <th className="py-1 px-2">Description</th>
                              <th className="py-1 px-2 ts-r">Stock Status</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-line2 text-subtle">
                            {excelPreview.zeroStockItems.slice(0, 100).map((z, idx) => (
                              <tr key={idx}>
                                <td className="py-1 px-2 font-mono text-faint">{z.rowNumber}</td>
                                <td className="py-1 px-2 font-mono text-fg font-medium">{z.partNo}</td>
                                <td className="py-1 px-2 truncate max-w-[280px]">{z.description || '—'}</td>
                                <td className="py-1 px-2 text-right font-medium text-amber-500">0 (Out of stock)</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {/* Invalid Rows Table */}
                  {excelPreview.invalidRows.length > 0 && (
                    <div className="bg-badbg border border-badbg rounded-xl p-3.5 flex flex-col gap-2">
                      <div className="flex items-center justify-between flex-wrap gap-2">
                        <span className="text-xs font-semibold text-bad">
                          ❌ Rejected Rows ({excelPreview.invalidRows.length}) — will NOT be imported:
                        </span>
                        <div className="flex items-center gap-3">
                          {excelPreview.invalidRows.some((r) => (r as any).canAutoCreate || r.reason?.includes('Catalogue')) && (
                            <button
                              type="button"
                              disabled={excelBusy}
                              onClick={() => handleExcelPreview(true)}
                              className="px-2.5 py-1 bg-good hover:bg-good/90 text-white font-medium rounded text-xs flex items-center gap-1.5 transition-colors shadow-sm"
                            >
                              <span>✨</span>
                              <span>
                                {excelBusy ? 'Creating Products...' : `Auto-Create All ${excelPreview.invalidRows.length} Missing in Catalogue`}
                              </span>
                            </button>
                          )}
                          <Link
                            to="/products"
                            target="_blank"
                            className="text-xs text-fg hover:underline flex items-center gap-1 font-medium"
                          >
                            <span>View Products</span>
                            <span>→</span>
                          </Link>
                        </div>
                      </div>
                      <div className="max-h-36 overflow-y-auto">
                        <table className="w-full text-left text-xs border-collapse">
                          <thead>
                            <tr className="text-bad border-b border-badbg bg-badbg">
                              <th>Row #</th>
                              <th>Part No</th>
                              <th className="ts-r">Quantity</th>
                              <th>Validation Error</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-badbg">
                            {excelPreview.invalidRows.map((inv, idx) => (
                              <tr key={idx}>
                                <td className="py-1.5 px-2 font-mono text-subtle">
                                  {inv.rowNumber}
                                </td>
                                <td className="py-1.5 px-2 font-mono text-bad">
                                  {inv.partNo || '—'}
                                </td>
                                <td className="py-1.5 px-2 text-right text-subtle">{inv.quantity || '—'}</td>
                                <td className="py-1.5 px-2 text-bad">{inv.reason}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {/* Valid Items Stock Impact Table */}
                  <div className="flex flex-col gap-1.5">
                    <span className="text-xs font-semibold text-fg uppercase tracking-wider">
                      Stock Impact Preview ({excelPreview.validItems.length} Products):
                    </span>
                    <div className="bg-surface border border-line2 rounded-lg overflow-x-auto max-h-56 overflow-y-auto">
                      <table className="w-full text-left text-xs border-collapse">
                        <thead>
                          <tr className="border-b border-line2 text-subtle uppercase bg-surface">
                            <th>Status</th>
                            <th>Part No</th>
                            <th>Description</th>
                            <th className="ts-r">Current On Hand</th>
                            <th className="ts-r">Inward Qty</th>
                            <th className="ts-r">Projected On Hand</th>
                            <th className="ts-r">Projected Available</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-line2">
                          {excelPreview.validItems.map((item, idx) => (
                            <tr
                              key={`${item.productId}-${idx}`}
                              className={`transition-colors ${
                                item.isDamaged
                                  ? 'bg-red-500/[0.08] hover:bg-red-500/[0.12] border-l-4 border-l-red-500'
                                  : 'hover:bg-surface'
                              }`}
                            >
                              <td className="py-2 px-3 text-[11px] font-semibold">
                                {item.isDamaged ? (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10.5px] font-bold bg-red-600 text-white shadow-sm">
                                    🔴 DAMAGED
                                  </span>
                                ) : (
                                  <span className="text-good">✓ VALID</span>
                                )}
                              </td>
                              <td className="py-2 px-3 font-mono font-medium text-fg">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span>{item.partNo}</span>
                                  {item.isDamaged && (
                                    <span className="text-[10px] uppercase font-bold tracking-wider text-red-600 bg-red-100 dark:bg-red-950/60 px-1 py-0.2 rounded border border-red-300 dark:border-red-800">
                                      Damaged
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="py-2 px-3 text-subtle max-w-[200px] truncate">
                                <span className={item.isDamaged ? 'text-red-700 dark:text-red-300 font-semibold' : ''}>
                                  {item.description}
                                </span>
                              </td>
                              <td className="py-2 px-3 font-mono text-right text-subtle">
                                {item.currentOnHand} {item.unit}
                              </td>
                              <td className={`py-2 px-3 font-mono text-right font-bold ${item.isDamaged ? 'text-red-600' : 'text-good'}`}>
                                +{item.incomingQuantity}
                              </td>
                              <td className="py-2 px-3 font-mono text-right font-semibold text-fg">
                                {item.projectedOnHand}
                              </td>
                              <td className="py-2 px-3 font-mono text-right font-bold text-fg">
                                {item.projectedAvailable}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* Header Details for Confirmation */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-line2">
                    <div className="flex flex-col gap-1">
                      <label className="text-[11px] text-subtle">Receipt Number</label>
                      <input
                        type="text"
                        value={excelReceiptNumber}
                        onChange={(e) => setExcelReceiptNumber(e.target.value)}
                        className="bg-surface border border-line2 rounded px-2.5 py-1.5 text-xs font-mono text-fg focus:outline-none focus:border-accent2"
                      />
                    </div>
                    <div className="flex flex-col gap-1">
                      <label className="text-[11px] text-subtle">Delivery Reference / Invoice</label>
                      <input
                        type="text"
                        placeholder="e.g. PO-8411 / Vendor Bill"
                        value={excelSourceRef}
                        onChange={(e) => setExcelSourceRef(e.target.value)}
                        className="bg-surface border border-line2 rounded px-2.5 py-1.5 text-xs text-fg focus:outline-none focus:border-accent2"
                      />
                    </div>
                    <div className="flex flex-col gap-1">
                      <MovementDateField
                        id="excel-date"
                        label="Date received *"
                        value={excelDate}
                        onChange={setExcelDate}
                        hint="The day this stock arrived. All lines in the file are saved for this day."
                        labelClass="text-[11px] text-subtle"
                        inputClass="w-full bg-surface border border-line2 rounded px-2.5 py-1.5 text-xs text-fg focus:outline-none focus:border-accent2"
                      />
                    </div>
                  </div>

                  <div className="flex justify-between items-center pt-3 border-t border-line2">
                    <button
                      type="button"
                      onClick={() => setExcelStep('mapping')}
                      className="text-xs text-subtle hover:text-fg"
                    >
                      ← Back to Mapping
                    </button>
                    <button
                      type="button"
                      disabled={excelBusy || excelPreview.validItems.length === 0}
                      onClick={handleExcelConfirm}
                      className="px-5 py-2.5 bg-accent2 hover:bg-accent2/85 disabled:opacity-50 text-onaccent font-bold text-xs rounded-lg transition-colors shadow-card"
                    >
                      {excelBusy
                        ? 'Confirming Receipt...'
                        : `Confirm Stock Import (+${formatNumber(excelPreview.summary.totalIncomingUnits)} Units) →`}
                    </button>
                  </div>
                </div>
              )}

              {/* STEP 4: SUCCESS RESULT PAGE (STEP 12 COMPLIANCE) */}
              {excelStep === 'success' && (
                <div className="p-6 text-center flex flex-col items-center gap-6">
                  <div className="w-16 h-16 rounded-full bg-goodbg border border-goodbg text-fg flex items-center justify-center text-3xl">
                    ✓
                  </div>

                  <div>
                    <h4 className="text-xl font-bold text-fg">
                      Stock Import Successful
                    </h4>
                    <p className="text-xs text-subtle mt-1 max-w-md">
                      Physical inventory stock levels, movements, and stock intelligence metrics have been updated atomically.
                    </p>
                    {createdReceiptId && (
                      <Link to={`/inventory/stock-inward/${createdReceiptId}`} className="ts-btn ts-dark ts-xs mt-3 inline-flex" title="Shows which customers are waiting for this stock, with a Dispatch button each">
                        Who needs this stock? →
                      </Link>
                    )}
                  </div>

                  {/* Summary Card */}
                  <div className="w-full max-w-md bg-surface border border-line2 rounded-xl p-4 space-y-2 text-xs text-left">
                    <div className="flex justify-between py-1 border-b border-line2">
                      <span className="text-subtle">Stock Receipt Number:</span>
                      <span className="font-mono font-bold text-fg">
                        {excelReceiptNumber}
                      </span>
                    </div>
                    <div className="flex justify-between py-1 border-b border-line2">
                      <span className="text-subtle">Products Restocked:</span>
                      <span className="font-mono font-semibold text-fg">
                        {excelPreview?.summary.validItemCount ?? 0} SKUs
                      </span>
                    </div>
                    {excelPreview?.summary.damagedItemCount ? (
                      <div className="flex justify-between py-1 border-b border-line2">
                        <span className="text-subtle">Damaged Stock (Red-marked):</span>
                        <span className="font-mono font-bold text-red-600">
                          {excelPreview.summary.damagedItemCount} SKUs
                        </span>
                      </div>
                    ) : null}
                    {excelPreview?.summary.zeroStockCount ? (
                      <div className="flex justify-between py-1 border-b border-line2">
                        <span className="text-subtle">Out of Stock (0 Qty):</span>
                        <span className="font-mono font-semibold text-amber-500">
                          {excelPreview.summary.zeroStockCount} SKUs (Catalogued)
                        </span>
                      </div>
                    ) : null}
                    <div className="flex justify-between py-1 border-b border-line2">
                      <span className="text-subtle">Units Added:</span>
                      <span className="font-mono font-bold text-good">
                        +{formatNumber(excelPreview?.summary.totalIncomingUnits)} units
                      </span>
                    </div>
                    <div className="flex justify-between py-1 border-b border-line2">
                      <span className="text-subtle">Company:</span>
                      <span className="font-semibold text-fg">{excelMake.trim()}</span>
                    </div>
                    <div className="flex justify-between py-1 border-b border-line2">
                      <span className="text-subtle">Destination Warehouse:</span>
                      <span className="font-semibold text-fg">
                        {warehouses.find((w) => w.id === Number(excelWarehouseId))?.name || 'Central Warehouse'}
                      </span>
                    </div>
                    <div className="flex justify-between py-1">
                      <span className="text-subtle">Date & Time:</span>
                      <span className="text-subtle">
                        {formatDate(new Date().toISOString())}
                      </span>
                    </div>
                  </div>

                  {/* Result Buttons */}
                  <div className="flex items-center justify-center gap-3 flex-wrap pt-2">
                    {createdReceiptId && (
                      <Link
                        to={`/inventory/stock-inward/${createdReceiptId}`}
                        onClick={() => setExcelModalOpen(false)}
                        className="px-4 py-2.5 bg-accent2 hover:bg-accent2/85 text-onaccent font-bold text-xs rounded-lg transition-colors"
                      >
                        View Stock Receipt →
                      </Link>
                    )}

                    <Link
                      to="/inventory/stock"
                      onClick={() => setExcelModalOpen(false)}
                      className="px-4 py-2.5 bg-surface hover:bg-tile text-fg border border-line2 rounded-lg text-xs font-semibold transition-colors"
                    >
                      View Stock Ledger
                    </Link>

                    <Link
                      to="/inventory/intelligence"
                      onClick={() => setExcelModalOpen(false)}
                      className="px-4 py-2.5 bg-surface hover:bg-tile text-fg border border-goodbg rounded-lg text-xs font-semibold transition-colors"
                    >
                      View Stock Intelligence
                    </Link>

                    <button
                      onClick={() => setExcelModalOpen(false)}
                      className="px-4 py-2.5 bg-surface hover:bg-surface text-subtle border border-line2 rounded-lg text-xs font-medium transition-colors"
                    >
                      Back to Stock Inward
                    </button>
                  </div>
                </div>
              )}
            </div>

          </div>
        </div>
      )}
    </div>
  );
}
