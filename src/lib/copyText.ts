/** 复制文本：优先走 Electron 剪贴板，浏览器环境再回退到 Clipboard API。 */
export async function copyText(text: string): Promise<boolean> {
  if (!text) return false
  try {
    if (window.electronAPI?.copyText) return await window.electronAPI.copyText(text)
  } catch { /* 回退到浏览器实现 */ }
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch { /* 回退到 execCommand */ }
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    area.remove()
    return ok
  } catch {
    return false
  }
}
