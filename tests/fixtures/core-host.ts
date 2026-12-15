import type { CoreHost } from '../../src/core/host'

export function testCoreHost(fetch: typeof globalThis.fetch): CoreHost {
  return {
    dataDir: '',
    fetch,
    openImage: async () => null,
    soundKey: () => null,
    soundKeyFromConnecting: () => false,
    canKeepSoundKey: () => true,
    saveSoundKey: () => true,
    deviceName: 'test',
    fpcalcPath: 'fpcalc'
  }
}
