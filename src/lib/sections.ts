/** 基于时长与 BPM 的段落推断：用于试听时判断 intro / 主体 / 收尾落在哪里。 */
export interface SectionMark {
  id: string
  label: string
  short: string
  start: number
  end: number
}

function split(seconds: number, ratios: Array<[string, string, number, number]>): SectionMark[] {
  return ratios.map(([id, label, from, to], i) => ({
    id: `${id}-${i}`,
    label,
    short: label.slice(0, 2),
    start: Math.round(seconds * from),
    end: Math.round(seconds * to),
  }))
}

/** 无音频内容分析时给出保守的通用结构，仅供参考，不改变源音频。 */
export function inferSections(duration: number | null, bpm: number | null): SectionMark[] {
  const total = duration && duration > 6 ? duration : 0
  if (!total) return []
  // 慢速曲通常留白更长，前奏边界往后挪一点；仅是试听参考，不改动音频本身
  const slow = bpm != null && bpm < 85
  if (total <= 35) {
    const intro = slow ? 0.16 : 0.12
    return split(total, [
      ['intro', '前奏留白', 0, intro],
      ['main', '主体段落', intro, 0.84],
      ['outro', '收尾淡出', 0.84, 1],
    ])
  }
  if (total <= 100) {
    const intro = slow ? 0.14 : 0.1
    return split(total, [
      ['intro', '前奏铺陈', 0, intro],
      ['build', '情绪推进', intro, 0.28],
      ['main', '主体段落', 0.28, 0.82],
      ['outro', '收尾淡出', 0.82, 1],
    ])
  }
  const intro = slow ? 0.12 : 0.09
  return split(total, [
    ['intro', '前奏铺陈', 0, intro],
    ['build', '情绪推进', intro, 0.25],
    ['main', '主体段落', 0.25, 0.78],
    ['peak', '高潮段落', 0.78, 0.9],
    ['outro', '收尾淡出', 0.9, 1],
  ])
}

/**
 * 节拍网格位置（0–1 比例）。BPM 未知或网格过密时按小节（4 拍）绘制。
 */
export function beatPositions(duration: number | null, bpm: number | null, width: number): number[] {
  const total = duration && duration > 0 ? duration : 0
  const tempo = bpm && bpm >= 40 && bpm <= 240 ? bpm : 0
  if (!total || !tempo || width <= 0) return []
  const beatSec = 60 / tempo
  const beats = Math.floor(total / beatSec)
  if (!beats) return []
  const perBeatPx = width / beats
  const stride = perBeatPx < 9 ? 4 : perBeatPx < 18 ? 2 : 1
  const positions: number[] = []
  for (let i = stride; i < beats; i += stride) positions.push(i / beats)
  return positions.slice(0, 400)
}

export function sectionAt(seconds: number, sections: SectionMark[]): SectionMark | null {
  return sections.find((s) => seconds >= s.start && seconds < s.end) || null
}
