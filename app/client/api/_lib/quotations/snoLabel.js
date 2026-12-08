// The S.No printed for a quotation line (no database here, so documents can import it freely): the line's own label
// (quotation_item.item_no, migration 028, e.g. "1A"), else its running number.
export function snoOf(item, index) {
  const label = item?.item_no == null ? '' : String(item.item_no).trim();
  return label || String(index + 1);
}
