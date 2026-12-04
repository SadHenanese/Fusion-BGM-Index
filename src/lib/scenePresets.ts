/** 影视配乐场景预设：用画面/情绪启动搜索，而不是先想歌名。 */
export interface ScenePreset {
  id: string
  label: string
  description: string
  zhQuery: string
  enQuery: string
  bpmHint: string
  durationHint: string
}

export const SCENE_PRESETS: ScenePreset[] = [
  {
    id: 'opening',
    label: '片头开场',
    description: '留白、标题感、把观众带入世界',
    zhQuery: '电影 片头 开场 氛围 配乐',
    enQuery: 'cinematic opening title ambient piano',
    bpmHint: '60–95 BPM',
    durationHint: '0:30–2:00',
  },
  {
    id: 'suspense',
    label: '悬疑追踪',
    description: '线索推进、暗流、调查与不安',
    zhQuery: '悬疑 紧张 追逐 配乐',
    enQuery: 'suspense tension investigation cinematic score',
    bpmHint: '80–110 BPM',
    durationHint: '1:00–3:00',
  },
  {
    id: 'epic',
    label: '史诗大场面',
    description: '预告片、战争、英雄时刻与规模感',
    zhQuery: '史诗 管弦 大场面 配乐',
    enQuery: 'epic orchestral cinematic trailer score',
    bpmHint: '100–140 BPM',
    durationHint: '1:00–3:30',
  },
  {
    id: 'emotional',
    label: '温情回忆',
    description: '人物关系、回忆、离别与和解',
    zhQuery: '温情 回忆 钢琴 配乐',
    enQuery: 'emotional nostalgic piano cinematic score',
    bpmHint: '60–95 BPM',
    durationHint: '1:00–4:00',
  },
  {
    id: 'rain',
    label: '雨夜氛围',
    description: '城市夜景、独白、空镜与环境声',
    zhQuery: '雨夜 氛围 环境 配乐',
    enQuery: 'rainy night ambient cinematic underscore',
    bpmHint: '60–90 BPM',
    durationHint: '1:00–5:00',
  },
  {
    id: 'action',
    label: '动作追逐',
    description: '追车、打斗、快切与持续升级',
    zhQuery: '动作 追逐 打击乐 配乐',
    enQuery: 'action chase percussion cinematic score',
    bpmHint: '120–160 BPM',
    durationHint: '0:30–3:00',
  },
  {
    id: 'horror',
    label: '恐怖惊悚',
    description: '压迫、未知、惊吓点与低频恐惧',
    zhQuery: '恐怖 惊悚 低频 氛围 配乐',
    enQuery: 'horror dark tension ambient cinematic',
    bpmHint: '50–90 BPM',
    durationHint: '1:00–3:00',
  },
  {
    id: 'scifi',
    label: '科幻电子',
    description: '未来城市、界面、太空与冷色调',
    zhQuery: '科幻 电子 合成器 氛围 配乐',
    enQuery: 'sci-fi synth cinematic ambient score',
    bpmHint: '80–125 BPM',
    durationHint: '1:00–3:30',
  },
  {
    id: 'documentary',
    label: '纪录片叙事',
    description: '旁白铺底、采访段落与信息推进',
    zhQuery: '纪录片 旁白 铺底 氛围 配乐',
    enQuery: 'documentary underscore narration ambient',
    bpmHint: '70–100 BPM',
    durationHint: '1:00–4:00',
  },
  {
    id: 'comedy',
    label: '喜剧轻快',
    description: '轻巧转场、日常蒙太奇与幽默节拍',
    zhQuery: '喜剧 轻快 幽默 配乐',
    enQuery: 'quirky lighthearted comedy score',
    bpmHint: '100–135 BPM',
    durationHint: '0:30–2:30',
  },
]
