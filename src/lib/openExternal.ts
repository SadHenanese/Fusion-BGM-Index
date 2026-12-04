/** 在 Electron 中调用系统默认浏览器打开外链。 */
export function openExternal(url: string): void {
  // 通过 preload 暴露的 IPC 打开；不可用时降级为 window.open
  const api = (window as unknown as { electronAPI?: { openExternal?: (url: string) => void } }).electronAPI
  if (api?.openExternal) api.openExternal(url)
  else window.open(url, '_blank', 'noopener,noreferrer')
}
