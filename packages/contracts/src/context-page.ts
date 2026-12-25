import { z } from "zod"

/**
 * Which page a tab showed, as hashes only: enough to tell later whether the tab
 * still shows it, without keeping its address.
 */
export const PageIdentitySchema = z.object({
  /** The full address. */
  address: z.string(),
  /** The address without a scroll position, with the tab's title. */
  view: z.string().optional()
})
export type PageIdentity = z.infer<typeof PageIdentitySchema>

/** Page text read for one turn. */
export const PageDocumentSchema = z.object({
  id: z.string(),
  title: z.string(),
  content: z.string(),
  /** When the text was read, in epoch milliseconds. */
  capturedAt: z.number().optional(),
  page: PageIdentitySchema.optional()
})
export type PageDocument = z.infer<typeof PageDocumentSchema>
