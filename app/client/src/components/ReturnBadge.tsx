import type { ReturnStatus } from '../api';
import { fmtDay } from './ds/format';

/** The state of a returnable challan: Out, Due soon, Overdue, Part returned or Returned. Nothing for other challans. */
export function ReturnBadge({ status }: { status?: ReturnStatus | null }) {
  if (!status) return null;
  const { state, due, days } = status;
  const when = due ? fmtDay(due) : '';
  const label =
    state === 'returned' ? 'Returned'
    : state === 'overdue' ? `Overdue ${Math.abs(days ?? 0)} day${Math.abs(days ?? 0) === 1 ? '' : 's'}`
    : state === 'part_returned' ? `Part returned${when ? ` · due ${when}` : ''}`
    : state === 'due_soon' ? (days === 0 ? 'Due back today' : `Due back in ${days} day${days === 1 ? '' : 's'}`)
    : when ? `Out · due ${when}` : 'Out';
  const tone = state === 'overdue' ? 'ts-tone-bad' : state === 'returned' ? 'ts-tone-good' : 'ts-tone-warn';
  return <span className={`ts-st ${tone}`}>{label}</span>;
}
