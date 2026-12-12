// How much one notch of the mouse wheel moves the volume.
const WHEEL_STEP = 0.05

// The volume after one notch of the mouse wheel, or null for no change. While muted, scrolling down stays silent
// and scrolling up unmutes from where the volume was.
export function wheelVolume(volume: number, muted: boolean, deltaY: number): number | null {
  if (deltaY === 0 || (muted && deltaY > 0)) return null
  return Math.round(Math.min(1, Math.max(0, volume - Math.sign(deltaY) * WHEEL_STEP)) * 100) / 100
}

let adjustable: boolean | undefined

// False on an iPhone or iPad, where a web page can't set the volume (only the side buttons can), so a volume control
// there would do nothing. Checked once, the first time it's asked.
export function volumeAdjustable(): boolean {
  if (adjustable === undefined) {
    const probe = new Audio()
    probe.volume = 0.5
    adjustable = probe.volume === 0.5
  }
  return adjustable
}
