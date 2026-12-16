export type ShelfUnit = "d" | "m" | "y"

export interface Entry {
  id: string
  name: string
  /** Free-form category. Empty means the row has no category. */
  category: string
  /** Local date `yyyy-mm-dd`. */
  madeAt: string
  /** Local date `yyyy-mm-dd`; valid through the end of that day. */
  expiresAt: string
  /** Barcode filled by the product catalog; empty when typed manually. */
  barcode: string
  createdAt: number
}

export interface EntryInput {
  name: string
  category: string
  madeAt: string
  expiresAt: string
  /** Optional: provided by catalog autofill, preserved on edits. */
  barcode?: string
}
