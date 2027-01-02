/**
 * What a server-sent event line carries, or undefined for any other line. The
 * space after the colon is optional in the format, and some servers leave it
 * out.
 */
export const sseData = (line: string): string | undefined =>
  line.startsWith("data:") ? line.slice(5).trim() : undefined
