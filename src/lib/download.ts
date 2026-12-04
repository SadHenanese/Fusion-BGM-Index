import type { Track } from '@/types'

/**
 * 能否抓取本地文件：与后端 /api/download 的判定保持一致。
 *
 * 这条规则是纯数据判断（有播放地址且适配器未声明不支持试听），
 * 放在前端即可，无需每行结果都向后端发一次请求。
 */
export function canDownload(track: Pick<Track, 'previewUrl' | 'previewSupported'>): boolean {
  return !!track.previewUrl && track.previewSupported !== false
}

export const DOWNLOAD_NO_PREVIEW = '该结果没有可播放的音频地址，无法抓取文件。'
