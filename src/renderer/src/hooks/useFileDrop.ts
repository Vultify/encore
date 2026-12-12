import { useEffect, useState } from 'react'

const hasFiles = (event: DragEvent): boolean => event.dataTransfer?.types.includes('Files') ?? false

// Listens for files dragged over the whole window. Returns true while a drag is over it. Without onDrop, for the web
// app, where a dropped file has no path on the server to read, drops are only turned away, so the browser doesn't
// leave Encore to open the file.
export function useFileDrop(onDrop: ((files: File[]) => void) | null): boolean {
  const [dragging, setDragging] = useState(false)

  useEffect(() => {
    if (!onDrop) {
      const refuse = (event: DragEvent): void => {
        if (!hasFiles(event)) return
        event.preventDefault()
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'none'
      }
      window.addEventListener('dragover', refuse)
      window.addEventListener('drop', refuse)
      return () => {
        window.removeEventListener('dragover', refuse)
        window.removeEventListener('drop', refuse)
      }
    }
    // dragenter and dragleave fire for every child element, so count them to know when the drag truly leaves.
    let depth = 0

    const enter = (event: DragEvent): void => {
      if (!hasFiles(event)) return
      event.preventDefault()
      depth += 1
      setDragging(true)
    }

    const over = (event: DragEvent): void => {
      if (!hasFiles(event)) return
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
    }

    const leave = (): void => {
      depth = Math.max(0, depth - 1)
      if (depth === 0) setDragging(false)
    }

    const drop = (event: DragEvent): void => {
      if (!hasFiles(event)) return
      event.preventDefault()
      depth = 0
      setDragging(false)
      onDrop([...(event.dataTransfer?.files ?? [])])
    }

    window.addEventListener('dragenter', enter)
    window.addEventListener('dragover', over)
    window.addEventListener('dragleave', leave)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragenter', enter)
      window.removeEventListener('dragover', over)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('drop', drop)
    }
  }, [onDrop])

  return dragging
}
