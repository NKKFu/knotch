/** Long enough that opening the panel again right after closing it does not pay for a cleanup in between. */
export const REST = 5000

/** Runs `tidy` after a while without calls, unless the last one said something is going on. Starts counting at once. */
export function afterRest(tidy: () => void, delay = REST): (busy?: boolean) => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const moved = (busy = false) => { clearTimeout(timer); if (!busy) timer = setTimeout(tidy, delay) }
  moved()
  return moved
}
