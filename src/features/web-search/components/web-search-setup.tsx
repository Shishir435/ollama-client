import { lazy, type ReactElement, Suspense, useState } from "react"

const WebSearchSetupDialog = lazy(() => import("./web-search-setup-dialog"))

/** The setup, loaded only once it is asked for. */
export const LazyWebSearchSetup = ({
  open,
  onClose
}: {
  open: boolean
  onClose: () => void
}) =>
  open ? (
    <Suspense fallback={null}>
      <WebSearchSetupDialog onClose={onClose} />
    </Suspense>
  ) : null

/** A control that opens the setup, and the setup itself. */
export const WebSearchSetup = ({
  children
}: {
  children: (open: () => void) => ReactElement
}) => {
  const [open, setOpen] = useState(false)
  return (
    <>
      {children(() => setOpen(true))}
      <LazyWebSearchSetup open={open} onClose={() => setOpen(false)} />
    </>
  )
}
