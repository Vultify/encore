import { ipcMain } from 'electron'
import { CANDIDATE_ID, Channels } from '../shared/api'
import { clearMatch } from '../core/library/database'
import { applyMatch, identify, stopIdentify } from '../core/identify/identify'
import { isId, isIdList } from '../core/validate'

export function registerIdentifyHandlers(): void {
  ipcMain.handle(Channels.identifyStart, (event, trackIds: unknown) => {
    if (!isIdList(trackIds) || trackIds.length === 0) return
    const { sender } = event
    return identify(trackIds, {
      onResult: (result) => {
        if (!sender.isDestroyed()) sender.send(Channels.identifyResult, result)
      },
      onProgress: (progress) => {
        if (!sender.isDestroyed()) sender.send(Channels.identifyProgress, progress)
      }
    })
  })
  ipcMain.on(Channels.identifyStop, () => stopIdentify())
  ipcMain.handle(Channels.identifyApply, (_event, trackId: unknown, candidateId: unknown) =>
    isId(trackId) && typeof candidateId === 'string' && CANDIDATE_ID.test(candidateId) ? applyMatch(trackId, candidateId) : null
  )
  ipcMain.handle(Channels.identifyRestore, (_event, trackId: unknown) => (isId(trackId) ? clearMatch(trackId) : null))
}
