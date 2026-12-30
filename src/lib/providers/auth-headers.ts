/** Empty without a key, so a server that wants none is asked as before. */
export const bearerHeaders = (
  apiKey: string | undefined
): Record<string, string> => {
  const key = apiKey?.trim()
  return key ? { Authorization: `Bearer ${key}` } : {}
}
