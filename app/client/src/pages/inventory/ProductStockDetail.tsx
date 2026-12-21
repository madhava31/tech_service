import { useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import RestockModal from '../../components/RestockModal';
import { MonthStrip } from '../../components/MonthStrip';
import { putBackLabel } from '../../lib/movementLabel';
import {
  api,
  ProductStockDetailResponse,
  InventoryMovement,
  InventoryMovementType,
} from '../../api';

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

function MovementTypeBadge({ type, reference }: { type: InventoryMovementType; reference?: string | null }) {
  const styles: Record<InventoryMovementType, { bg: string; text: string; label: string }> = {
    STOCK_IN: { bg: 'rgb(var(--good-bg))', text: 'rgb(var(--good))', label: 'Stock In' },
    STOCK_OUT: { bg: 'rgb(var(--tile))', text: 'rgb(var(--muted))', label: 'Stock Out' },
    RETURN: { bg: 'rgb(var(--tile))', text: 'rgb(var(--fg))', label: 'Return' },
    ADJUSTMENT: { bg: 'rgb(var(--warn-bg))', text: 'rgb(var(--warn))', label: 'Adjustment' },
    TRANSFER_IN: { bg: 'rgb(var(--tile))', text: 'rgb(var(--fg))', label: 'Transfer In' },
    TRANSFER_OUT: { bg: 'rgb(var(--warn-bg))', text: 'rgb(var(--warn))', label: 'Transfer Out' },
    OPENING_STOCK: { bg: 'rgb(var(--tile))', text: 'rgb(var(--muted))', label: 'Opening Stock' },
  };

  const putBack = putBackLabel(reference);
  const current = putBack
    ? { bg: 'rgb(var(--good-bg))', text: 'rgb(var(--good))', label: putBack }
    : styles[type] || { bg: 'rgb(var(--tile))', text: 'rgb(var(--muted))', label: type };

  return (
    <span
      className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-medium tracking-wide"
      style={{ backgroundColor: current.bg, color: current.text }}
    >
      {current.label}
    </span>
  );
}

export default function ProductStockDetail() {
  const { productId: pIdStr } = useParams<{ productId: string }>();
  const productId = Number(pIdStr);

  const [stockDetail, setStockDetail] = useState<ProductStockDetailResponse | null>(null);
  const [movements, setMovements] = useState<InventoryMovement[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [restockWh, setRestockWh] = useState<number | null | undefined>(undefined); // undefined = closed
  const [notice, setNotice] = useState('');

  const loadData = async () => {
    if (!productId) return;
    setLoading(true);
    setError('');

    try {
      const [detailRes, movRes] = await Promise.all([
        api.inventory.getProductStock(productId),
        api.inventory.listMovements({ productId, limit: 50 }),
      ]);
      setStockDetail(detailRes);
      setMovements(movRes.movements);
    } catch (err: any) {
      console.error('Failed to load product stock details:', err);
      setError(err.message || 'Product stock not found');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [productId]);

  if (loading) {
    return (
      <div className="ts-page-pad flex flex-col gap-4 pb-6">
        <div className="h-6 w-40 bg-surface rounded animate-pulse" />
        <div className="h-12 w-80 bg-surface rounded animate-pulse" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {[...Array(4)].map((_, i) => (
            <div key={i} className="h-20 bg-surface2 border border-line2 rounded-xl animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  if (error || !stockDetail) {
    return (
      <div className="ts-page-pad flex flex-col gap-4 pb-6">
        <div className="p-6 rounded-xl bg-badbg border border-badbg text-bad flex flex-col items-start gap-4">
          <div className="flex items-center gap-3">
            <span className="text-2xl">⚠️</span>
            <div>
              <h2 className="font-semibold text-base">Product Stock Record Not Found</h2>
              <p className="text-xs opacity-90">{error || 'Unable to retrieve product stock'}</p>
            </div>
          </div>
          <Link
            to="/inventory/stock"
            className="px-3.5 py-2 bg-badbg hover:bg-badbg text-bad border border-badbg rounded-lg text-xs font-medium"
          >
            ← Back to Stock Ledger
          </Link>
        </div>
      </div>
    );
  }

  const { product, totals, warehouses } = stockDetail;

  return (
    <div className="ts-page-pad flex flex-col gap-4 pb-6">
      {/* Breadcrumbs */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 text-xs text-subtle">
          <Link to="/inventory" className="hover:text-fg transition-colors">
            Inventory
          </Link>
          <span>/</span>
          <Link to="/inventory/stock" className="hover:text-fg transition-colors">
            Stock Ledger
          </Link>
          <span>/</span>
          <span className="text-fg font-mono">{product.part_no}</span>
        </div>
        <div className="flex items-center gap-2">
          <Link
            to={`/products/${product.id}/intelligence`}
            className="text-xs text-fg hover:underline"
          >
            Product Intelligence →
          </Link>
          <span className="text-faint">|</span>
          <Link
            to="/inventory/stock"
            className="text-xs text-subtle hover:text-fg transition-colors"
          >
            ← Back to Ledger
          </Link>
        </div>
      </div>

      {/* Product Header Card */}
      <div className="ts-card ts-white ts-tbl flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-3 flex-wrap">
            <span className="px-2.5 py-1 bg-tile border border-line2 rounded text-sm font-mono font-bold text-fg">
              {product.part_no}
            </span>
            <span className="text-xs text-subtle">Unit: {product.unit || 'Nos'}</span>
            {product.hsn_sac && (
              <span className="text-xs text-subtle">HSN: {product.hsn_sac}</span>
            )}
          </div>
          <h1 className="ts-title ts-title-sm">
            {product.description}
          </h1>
        </div>

        <div className="flex items-center gap-3">
          <button type="button" className="ts-btn ts-dark ts-xs" onClick={() => setRestockWh(null)}>
            Restock
          </button>
          <div className="text-right">
            <span className="text-xs text-subtle">Catalogue Price</span>
            <div className="text-base font-bold text-fg">
              ₹{Number(product.default_price || 0).toLocaleString('en-IN')}
            </div>
          </div>
        </div>
      </div>

      {/* Aggregated Totals Row */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div className="ts-card ts-white ts-tbl">
          <span className="text-[12px] text-subtle font-medium">Physical On Hand</span>
          <div className="mt-2 text-2xl font-bold text-fg">
            {formatNumber(totals.onHandQuantity)} <span className="text-xs font-normal text-subtle">{product.unit}</span>
          </div>
          <span className="text-[11px] text-subtle">Total across {warehouses.length} facilities</span>
        </div>

        <div className="ts-card ts-white ts-tbl">
          <span className="text-[12px] text-subtle font-medium">Reserved Stock</span>
          <div className="mt-2 text-2xl font-bold text-warn">
            {formatNumber(totals.reservedQuantity)} <span className="text-xs font-normal text-subtle">{product.unit}</span>
          </div>
          <span className="text-[11px] text-subtle">Committed orders</span>
        </div>

        <div className="ts-card ts-white ts-tbl bg-gradient-to-b from-surface2 to-goodbg">
          <span className="text-[12px] text-good font-medium">Available to Sell</span>
          <div className="mt-2 text-2xl font-bold text-fg">
            {formatNumber(totals.availableQuantity)} <span className="text-xs font-normal text-good">{product.unit}</span>
          </div>
          <span className="text-[11px] text-good">On Hand − Reserved</span>
        </div>

        <div className="ts-card ts-white ts-tbl">
          <span className="text-[12px] text-subtle font-medium">Incoming Stock</span>
          <div className="mt-2 text-2xl font-bold text-fg">
            {formatNumber(totals.incomingQuantity)} <span className="text-xs font-normal text-subtle">{product.unit}</span>
          </div>
          <span className="text-[11px] text-subtle">Pending receipts</span>
        </div>
      </div>

      {/* Warehouse Breakdown */}
      <div className="ts-card ts-white ts-tbl overflow-hidden">
        <div className="p-4 border-b border-line2 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-fg flex items-center gap-2">
            <span>🏢</span> Facility Breakdown ({warehouses.length})
          </h2>
          <span className="text-xs text-subtle">Stock allocation by warehouse location</span>
        </div>

        <div className="ts-tblwrap">
          <table className="w-full text-left text-sm border-collapse">
            <thead>
              <tr className="border-b border-line2 text-xs text-subtle uppercase tracking-wider bg-surface">
                <th>Facility</th>
                <th className="ts-r">Physical On Hand</th>
                <th className="ts-r">Reserved</th>
                <th className="ts-r">Available</th>
                <th className="ts-r">Incoming</th>
                <th className="ts-r">Min Threshold</th>
                <th className="text-center">Status</th>
                <th className="ts-r">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line2">
              {warehouses.map((wh) => (
                <tr key={wh.warehouseId} className="hover:bg-surface transition-colors">
                  <td className="py-3.5 px-4">
                    <div className="flex items-center gap-2">
                      <span className="px-1.5 py-0.5 bg-tile border border-line2 rounded text-xs font-mono text-fg">
                        {wh.warehouseCode}
                      </span>
                      <Link
                        to={`/inventory/warehouses/${wh.warehouseId}`}
                        className="text-xs font-semibold text-fg hover:text-fg transition-colors"
                      >
                        {wh.warehouseName}
                      </Link>
                      {wh.warehouseIsDefault && (
                        <span className="px-1.5 py-0.2 bg-goodbg text-good border border-goodbg rounded text-[9px] font-semibold">
                          DEFAULT
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="py-3.5 px-4 text-xs font-mono text-right text-fg">
                    {wh.onHandQuantity}
                  </td>
                  <td className="py-3.5 px-4 text-xs font-mono text-right text-warn">
                    {wh.reservedQuantity}
                  </td>
                  <td className="py-3.5 px-4 text-xs font-mono text-right font-bold text-fg">
                    {wh.availableQuantity}
                  </td>
                  <td className="py-3.5 px-4 text-xs font-mono text-right text-fg">
                    {wh.incomingQuantity}
                  </td>
                  <td className="py-3.5 px-4 text-xs font-mono text-right text-subtle">
                    Min: {wh.lowStockThreshold} / Crit: {wh.criticalStockThreshold}
                  </td>
                  <td className="py-3.5 px-4 text-center">
                    {wh.availableQuantity <= wh.criticalStockThreshold ? (
                      <span className="px-2 py-0.5 bg-badbg text-bad border border-badbg rounded text-[10px] font-semibold">
                        CRITICAL
                      </span>
                    ) : wh.availableQuantity <= wh.lowStockThreshold ? (
                      <span className="px-2 py-0.5 bg-warnbg text-warn border border-warnbg rounded text-[10px] font-semibold">
                        LOW STOCK
                      </span>
                    ) : (
                      <span className="px-2 py-0.5 bg-goodbg text-good rounded text-[10px] font-medium">
                        HEALTHY
                      </span>
                    )}
                  </td>
                  <td className="py-3.5 px-4 text-right whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => setRestockWh(wh.warehouseId)}
                      className="ts-btn ts-xs bg-goodbg text-good mr-2"
                    >
                      Restock
                    </button>
                    <Link
                      to={`/inventory/warehouses/${wh.warehouseId}`}
                      className="px-2.5 py-1 bg-tile hover:bg-tile text-fg border border-line2 rounded text-xs font-medium transition-colors"
                    >
                      Facility →
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <MonthStrip productId={product.id} />

      {/* Movement History / Audit Trail */}
      <div className="ts-card ts-white ts-tbl overflow-hidden">
        <div className="p-4 border-b border-line2 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-fg flex items-center gap-2">
            <span>📋</span> Stock Movement Audit Trail ({movements.length})
          </h2>
          <span className="text-xs text-subtle">Immutable chronological stock ledger records</span>
        </div>

        {movements.length === 0 ? (
          <div className="p-8 text-center text-xs text-subtle">
            No movement ledger records found for this product.
          </div>
        ) : (
          <div className="ts-tblwrap">
            <table className="w-full text-left text-sm border-collapse">
              <thead>
                <tr className="border-b border-line2 text-xs text-subtle uppercase tracking-wider bg-surface">
                  <th>Timestamp</th>
                  <th>Facility</th>
                  <th>Movement Type</th>
                  <th className="ts-r">Quantity</th>
                  <th className="ts-r">Before</th>
                  <th className="ts-r">After</th>
                  <th>Reference</th>
                  <th>User / Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line2">
                {movements.map((mov) => {
                  const isPositive = Number(mov.after_on_hand) !== Number(mov.before_on_hand)
                    ? Number(mov.after_on_hand) > Number(mov.before_on_hand)
                    : ['STOCK_IN', 'RETURN', 'TRANSFER_IN', 'OPENING_STOCK'].includes(mov.movement_type);
                  return (
                    <tr key={mov.id} className="hover:bg-surface transition-colors">
                      <td className="py-3 px-4 text-xs text-subtle whitespace-nowrap">
                        {formatDate(mov.created_at)}
                      </td>
                      <td className="py-3 px-4 text-xs font-mono text-fg">
                        {mov.warehouse_code || `WH #${mov.warehouse_id}`}
                      </td>
                      <td className="py-3 px-4">
                        <MovementTypeBadge type={mov.movement_type} reference={mov.reference_type} />
                      </td>
                      <td
                        className={`py-3 px-4 text-xs font-mono font-bold text-right ${
                          isPositive ? 'text-good' : 'text-bad'
                        }`}
                      >
                        {isPositive ? `+${mov.quantity}` : `-${mov.quantity}`}
                      </td>
                      <td className="py-3 px-4 text-xs font-mono text-right text-subtle">
                        {mov.before_on_hand}
                      </td>
                      <td className="py-3 px-4 text-xs font-mono text-right font-semibold text-fg">
                        {mov.after_on_hand}
                      </td>
                      <td className="py-3 px-4 text-xs text-subtle">
                        {mov.reference_type ? `${mov.reference_type} #${mov.reference_id || ''}` : '—'}
                      </td>
                      <td className="py-3 px-4 text-xs text-subtle max-w-[200px] truncate">
                        {mov.created_by_username ? `${mov.created_by_username}: ` : ''}
                        {/\b(damag(?:e|ed)|defect(?:ive)?)\b/i.test(mov.reason || '') ? (
                          <span className="inline-flex items-center gap-1 font-semibold text-red-600">
                            <span className="px-1.5 py-0.2 rounded text-[10px] font-bold bg-red-600 text-white">
                              🔴 DAMAGED
                            </span>
                            <span>{mov.reason}</span>
                          </span>
                        ) : (
                          mov.reason || '—'
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {notice && (
        <div className="fixed bottom-4 right-4 z-50 ts-card ts-white flex items-center gap-3 shadow-lg">
          <span className="text-[13px]">{notice}</span>
          <button type="button" className="ts-btn ts-ghost ts-xs" onClick={() => setNotice('')}>OK</button>
        </div>
      )}
      {restockWh !== undefined && (
        <RestockModal
          product={{ productId: product.id, partNo: product.part_no, description: product.description, unit: product.unit, available: totals.availableQuantity, incoming: totals.incomingQuantity }}
          defaultWarehouseId={restockWh ?? warehouses.find((w) => w.warehouseIsDefault)?.warehouseId ?? warehouses[0]?.warehouseId}
          onClose={() => setRestockWh(undefined)}
          onDone={(msg) => { setRestockWh(undefined); setNotice(msg); loadData(); }}
        />
      )}
    </div>
  );
}
