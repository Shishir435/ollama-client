import { create } from "zustand"

interface FindPageState {
  isOpen: boolean
  setOpen: (isOpen: boolean) => void
}

/** Opened from the header and the empty chat, shown over either. */
export const useFindPageStore = create<FindPageState>((set) => ({
  isOpen: false,
  setOpen: (isOpen) => set({ isOpen })
}))
