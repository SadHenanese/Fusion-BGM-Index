/**
 * 本地检索词构造：把画面描述拆成中英检索词候选，或从已有曲目的元数据生成相似检索词。
 * 纯词典 + 规则，不调用任何在线服务；结果只是候选，用户可改写后再搜索。
 */
import type { Track } from '@/types'

export interface QuerySuggestion {
  id: string
  label: string
  zh: string
  en: string
  hint: string
  /** 从描述里解析出的目标时长（秒），用于自动设置时长筛选 */
  duration?: number
}

type TermKind = 'scene' | 'mood' | 'instrument' | 'pacing'
interface Term { zh: string; en: string; kind: TermKind }

const TERMS: Term[] = [
  // 画面 / 场景
  { zh: '雨夜', en: 'rainy night', kind: 'scene' },
  { zh: '下雨', en: 'rain', kind: 'scene' },
  { zh: '天台', en: 'rooftop', kind: 'scene' },
  { zh: '城市', en: 'city', kind: 'scene' },
  { zh: '夜景', en: 'night city', kind: 'scene' },
  { zh: '空镜', en: 'landscape ambient', kind: 'scene' },
  { zh: '海边', en: 'ocean', kind: 'scene' },
  { zh: '森林', en: 'forest', kind: 'scene' },
  { zh: '太空', en: 'space', kind: 'scene' },
  { zh: '战场', en: 'battlefield', kind: 'scene' },
  { zh: '追车', en: 'car chase', kind: 'scene' },
  { zh: 'montage', en: 'montage', kind: 'scene' },
  { zh: '厨房', en: 'kitchen', kind: 'scene' },
  // 情绪
  { zh: '悬疑', en: 'suspense', kind: 'mood' },
  { zh: '紧张', en: 'tension', kind: 'mood' },
  { zh: '不安', en: 'uneasy', kind: 'mood' },
  { zh: '温情', en: 'warm emotional', kind: 'mood' },
  { zh: '回忆', en: 'nostalgic', kind: 'mood' },
  { zh: '离别', en: 'farewell', kind: 'mood' },
  { zh: '孤独', en: 'lonely', kind: 'mood' },
  { zh: '悲伤', en: 'sad', kind: 'mood' },
  { zh: '治愈', en: 'healing', kind: 'mood' },
  { zh: '压抑', en: 'dark', kind: 'mood' },
  { zh: '恐怖', en: 'horror', kind: 'mood' },
  { zh: '史诗', en: 'epic', kind: 'mood' },
  { zh: '英雄', en: 'heroic', kind: 'mood' },
  { zh: '轻快', en: 'lighthearted', kind: 'mood' },
  { zh: '幽默', en: 'quirky', kind: 'mood' },
  { zh: '浪漫', en: 'romantic', kind: 'mood' },
  // 乐器 / 编制
  { zh: '钢琴', en: 'piano', kind: 'instrument' },
  { zh: '弦乐', en: 'strings', kind: 'instrument' },
  { zh: '管弦', en: 'orchestral', kind: 'instrument' },
  { zh: '电子', en: 'synth', kind: 'instrument' },
  { zh: '合成器', en: 'synthesizer', kind: 'instrument' },
  { zh: '吉他', en: 'guitar', kind: 'instrument' },
  { zh: '大提琴', en: 'cello', kind: 'instrument' },
  { zh: '打击乐', en: 'percussion', kind: 'instrument' },
  { zh: '鼓点', en: 'drums', kind: 'instrument' },
  { zh: '人声', en: 'vocal', kind: 'instrument' },
  { zh: '环境音', en: 'ambient', kind: 'instrument' },
  // 节奏
  { zh: '慢速', en: 'slow', kind: 'pacing' },
  { zh: '中速', en: 'mid tempo', kind: 'pacing' },
  { zh: '快切', en: 'fast cut', kind: 'pacing' },
  { zh: '渐强', en: 'build up', kind: 'pacing' },
  { zh: '卡点', en: 'beat drop', kind: 'pacing' },
  { zh: '留白', en: 'sparse minimal', kind: 'pacing' },
]

const KIND_LABEL: Record<TermKind, string> = {
  scene: '画面', mood: '情绪', instrument: '乐器', pacing: '节奏',
}

function matchTerms(text: string): Term[] {
  const lower = text.toLowerCase()
  return TERMS.filter((t) => lower.includes(t.zh.toLowerCase()) || lower.includes(t.en))
}

function parseDuration(text: string): number | undefined {
  const sec = text.match(/(\d{1,3})\s*(?:秒|s\b)/i)
  if (sec) {
    const n = Number(sec[1])
    if (n >= 5 && n <= 1800) return n
  }
  const min = text.match(/(\d{1,2})\s*(?:分钟|min\b|分)/i)
  if (min) {
    const n = Number(min[1])
    if (n >= 1 && n <= 30) return n * 60
  }
  return undefined
}

function cleanDescription(text: string): string {
  return text
    .replace(/[，。！？、；：,.!?;:｜|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
}

/** 把一句画面/情绪描述展开成可直接搜索的中英候选词。 */
export function buildQuerySuggestions(description: string): QuerySuggestion[] {
  const raw = (description || '').trim()
  if (!raw) return []
  const duration = parseDuration(raw)
  const terms = matchTerms(raw)
  const scenes = terms.filter((t) => t.kind === 'scene')
  const moods = terms.filter((t) => t.kind === 'mood')
  const instruments = terms.filter((t) => t.kind === 'instrument')
  const pacings = terms.filter((t) => t.kind === 'pacing')
  const suggestions: QuerySuggestion[] = []
  const seen = new Set<string>()

  const add = (zh: string, en: string, label: string, hint: string) => {
    const cleanZh = zh.replace(/\s+/g, ' ').trim()
    const cleanEn = en.replace(/\s+/g, ' ').trim()
    if (!cleanZh || seen.has(cleanZh.toLowerCase())) return
    seen.add(cleanZh.toLowerCase())
    suggestions.push({
      id: `${suggestions.length}-${cleanZh}`,
      label, zh: cleanZh, en: cleanEn, hint,
      ...(duration ? { duration } : {}),
    })
  }

  const allZh = terms.map((t) => t.zh).join(' ')
  const allEn = terms.map((t) => t.en).join(' ')
  if (terms.length) {
    add(allZh, `${allEn} cinematic score`, '完整描述', terms.map((t) => KIND_LABEL[t.kind]).join(' + '))
  }
  if (scenes.length && moods.length) {
    add(`${scenes[0].zh} ${moods.map((m) => m.zh).join(' ')}`,
      `${scenes[0].en} ${moods.map((m) => m.en).join(' ')} cinematic`,
      '画面 + 情绪', '优先按场景气氛检索')
  }
  if (moods.length && instruments.length) {
    add(`${moods[0].zh} ${instruments.map((i) => i.zh).join(' ')}`,
      `${moods[0].en} ${instruments.map((i) => i.en).join(' ')} score`,
      '情绪 + 乐器', '适合指定编制的配乐')
  }
  if (instruments.length && pacings.length) {
    add(`${pacings[0].zh} ${instruments.map((i) => i.zh).join(' ')}`,
      `${pacings[0].en} ${instruments.map((i) => i.en).join(' ')} ambient`,
      '节奏 + 编制', '适合铺底与卡点')
  }
  if (allEn) {
    add(allEn, `${allEn} cinematic production music`, '英文制作曲库', '面向海外配乐素材站')
  }
  const cleaned = cleanDescription(raw)
  if (cleaned) add(cleaned, '', '原句检索', '保留你写下的完整描述')
  return suggestions.slice(0, 6)
}

function extraWords(track: Track, keys: string[]): string[] {
  const out: string[] = []
  for (const key of keys) {
    const value = track.extra?.[key]
    if (Array.isArray(value)) {
      value.slice(0, 3).forEach((v) => { if (typeof v === 'string' && v.trim()) out.push(v.trim()) })
    } else if (typeof value === 'string' && value.trim()) {
      value.split(/[,/、|]/).slice(0, 3).forEach((v) => { if (v.trim()) out.push(v.trim()) })
    }
  }
  return out
}

function cleanTitle(title: string): string {
  return title
    .replace(/\((?:feat\.?|ft\.?)[^)]*\)/gi, '')
    .replace(/[\[(](?:remix|live|official|instrumental|version|edit|radio)[^\])]*/gi, '')
    .replace(/[\[\]()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60)
}

/** 从曲目的标题、标签、BPM 与调性生成「找相似」检索词。 */
export function buildSimilarSuggestions(track: Track): QuerySuggestion[] {
  const title = cleanTitle(track.title || '')
  const words = extraWords(track, ['genres', 'genre', 'subGenre', 'moods', 'instrumentations', 'tags'])
  const bpm = track.bpm
  const pace = bpm != null ? (bpm < 85 ? 'slow ambient' : bpm < 120 ? 'mid tempo' : 'upbeat energetic') : ''
  const keyHint = (() => {
    const k = (track.key || '').toLowerCase()
    if (/minor|小调/.test(k) || /^[a-g]([#b])?m(in)?$/.test(k.trim())) return 'dark minor'
    if (/major|大调/.test(k) || /^[a-g]([#b])?(maj|major)?$/.test(k.trim())) return 'bright major'
    return ''
  })()
  const en = [words.join(' '), pace, keyHint, 'cinematic'].filter(Boolean).join(' ')
  const zh = [words.join(' '), bpm != null ? `${Math.round(bpm)} BPM` : '', track.key || ''].filter(Boolean).join(' ')
  const suggestions: QuerySuggestion[] = []

  if (title) {
    suggestions.push({
      id: 'title', label: '同标题 / 同作品', zh: title, en: `${title} cinematic score`,
      hint: '先找同名或同系列的曲目与改编版',
    })
  }
  if (zh || en) {
    suggestions.push({
      id: 'style', label: '同风格与节奏', zh: zh || en, en,
      hint: '用标签、BPM 与调性近似匹配',
    })
  }
  if (track.artist) {
    suggestions.push({
      id: 'artist', label: '同作者作品', zh: track.artist, en: `${track.artist} cinematic ambient`,
      hint: '在同一作者的作品里继续找',
    })
  }
  return suggestions.slice(0, 3)
}
