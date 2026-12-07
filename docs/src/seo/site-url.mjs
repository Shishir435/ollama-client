const DEFAULT_SITE_URL = "https://www.ollamaclient.in"

// VERCEL_URL is unique to each deployment. Use the production domain on previews too.
export const resolveSiteUrl = () => {
  const url = (
    process.env.PUBLIC_SITE_URL ||
    process.env.SITE_URL ||
    process.env.VERCEL_PROJECT_PRODUCTION_URL ||
    DEFAULT_SITE_URL
  ).trim().replace(/\/+$/, "")

  if (!url) return DEFAULT_SITE_URL
  return /^https?:\/\//.test(url) ? url : `https://${url}`
}
