import type { Track } from '@/types'

export interface CueGuidance {
  slot: string
  pacing: string
  mood: string
  license: string
  chips: string[]
  summary: string
}

function keyMood(key: string | null): string {
  const raw = (key || '').trim().toLowerCase()
  if (!raw) return '调性未标注'
  if (/(小调|minor)/.test(raw) || /^[a-g]([#b])?m(in)?$/.test(raw)) return '小调 · 偏暗/紧张'
  if (/(大调|major)/.test(raw) || /^[a-g]([#b])?(maj|major)?$/.test(raw)) return '大调 · 明亮/开阔'
  return '调性中性'
}

function durationSlot(seconds: number | null): { slot: string; short: string } {
  if (!seconds || !Number.isFinite(seconds)) return { slot: '时长未标注，适合先试听后裁切', short: '待确认时长' }
  if (seconds <= 30) return { slot: '15–30 秒片头、转场或短广告', short: '片头/转场' }
  if (seconds <= 60) return { slot: '30–60 秒广告、预告或开场段落', short: '30–60 秒' }
  if (seconds <= 180) return { slot: '1–3 分钟叙事段落、人物铺垫或蒙太奇', short: '叙事段落' }
  if (seconds <= 300) return { slot: '3–5 分钟长段落、情绪铺陈或完整场景', short: '长段落' }
  return { slot: '5 分钟以上长镜头、环境氛围或完整乐章', short: '长镜头' }
}

function pacingHint(bpm: number | null): string {
  if (!bpm || !Number.isFinite(bpm)) return 'BPM 未标注，建议按试听判断'
  if (bpm < 80) return '慢速铺底，适合对白、空镜与压抑氛围'
  if (bpm < 110) return '中慢速叙事，适合人物推进与信息铺陈'
  if (bpm < 135) return '中速推进，适合蒙太奇、预告剪辑与情绪上扬'
  return '快速推进，适合动作、快切与高潮段落'
}

function licenseHint(track: Track): string {
  const extra = track.extra || {}
  const license = typeof extra.license === 'string' ? extra.license.toLowerCase() : ''
  if (license) {
    if (license === 'cc0') return 'CC0 公共领域，可直接用于成片'
    if (license.startsWith('by')) return 'CC 授权可用，成片需按许可署名'
    return '开放许可可用，请核对原页面条款'
  }
  if (track.previewSupported || track.previewUrl) return '仅官方试听，成片使用需到原平台授权'
  return '暂无授权信息，使用前需确认来源条款'
}

export function cueGuidance(track: Track): CueGuidance {
  const slot = durationSlot(track.duration)
  const pacing = pacingHint(track.bpm)
  const mood = keyMood(track.key)
  const license = licenseHint(track)
  const chips = [slot.short, track.bpm ? `${Math.round(track.bpm)} BPM` : 'BPM 未标注', mood.split(' · ')[0], license.startsWith('CC0') ? 'CC0 可用' : license.startsWith('CC') ? 'CC 需署名' : '授权待确认']
  return {
    slot: slot.slot,
    pacing,
    mood,
    license,
    chips,
    summary: `适合${slot.slot}；${pacing}；${mood}；${license}。`,
  }
}
