import { ExportQuotationsModal } from '../components/ExportQuotationsModal';

/** System → Excel link: private links that Excel reads, so a workbook updates itself from the ERP (all sheets, or just quotations). */
export default function ExcelLink() {
  return (
    <div className="ts-page-pad flex flex-col gap-4 pb-6 min-w-0">
      <div className="ts-phead !block">
        <h1 className="m-0">Excel link</h1>
        <p className="ts-muted m-0 mt-1.5 text-[14px]">
          One private link that keeps an Excel file up to date from the ERP: quotations, POs received, invoices, performa invoices, sale reports, stock and more, one sheet each.
        </p>
      </div>
      <ExportQuotationsModal embedded />
    </div>
  );
}
