/** Repeats on a beat shared by every reader: one wakeup that reads everything costs less battery than one for each. */
export function every(ms: number, run: () => void): () => void {
  let timer: NodeJS.Timeout
  const next = () => { timer = setTimeout(() => { next(); run() }, ms - Date.now() % ms) }
  next()
  return () => clearTimeout(timer)
}
