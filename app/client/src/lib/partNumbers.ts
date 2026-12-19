import type { Product } from '../api';

/** The product whose old (part_no) or new (new_part_no) number is `text`; the old number wins. */
export function findByNumber(products: Product[], text: string): Product | undefined {
  const t = text.trim().toUpperCase();
  if (!t) return undefined;
  return products.find((p) => p.part_no.toUpperCase() === t) || products.find((p) => (p.new_part_no || '').toUpperCase() === t);
}

export type NumberChoice = 'old' | 'new' | 'both';

/** The text a line prints for a choice. */
export function numberText(p: Pick<Product, 'part_no' | 'new_part_no'>, choice: NumberChoice): string {
  if (!p.new_part_no || choice === 'old') return p.part_no;
  return choice === 'new' ? p.new_part_no : `${p.new_part_no} (Old: ${p.part_no})`;
}

/** Which choice a stored print text stands for (null or the old number: old). */
export function choiceOf(p: Pick<Product, 'part_no' | 'new_part_no'>, printed?: string | null): NumberChoice {
  const t = (printed || '').trim().toUpperCase();
  if (!p.new_part_no || !t || t === p.part_no.toUpperCase()) return 'old';
  return t === p.new_part_no.toUpperCase() ? 'new' : 'both';
}

/** The text to store for a line: nothing when it is the plain old number. */
export const storedPrint = (p: Pick<Product, 'part_no' | 'new_part_no'>, choice: NumberChoice): string | null => {
  const t = numberText(p, choice);
  return t === p.part_no ? null : t;
};

/** What a line prints: its own print text, else its part number. */
export const shownNumber = (it: { part_no?: string | null; print_part_no?: string | null }): string => (it.print_part_no || it.part_no || '').trim();
