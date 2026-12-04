/** 全局音频引擎：与搜索页面解耦，播放器状态集中管理。 */
import { api } from './api'
import type { Track } from '@/types'

type EngineEvent = 'time' | 'ended' | 'play' | 'pause' | 'error' | 'loaded' | 'rate'

const PLAY_RATES = [0.5, 0.75, 1, 1.25, 1.5]

/** 加载结果：ok=已开始播放；fail=该地址不可用；superseded=已有更新的加载接管，本次作废 */
export type LoadResult = 'ok' | 'fail' | 'superseded'

class AudioEngine {
  private el: HTMLAudioElement | null = null
  /** 加载令牌：每次 load 自增，旧加载的异步结果不再采信 */
  private token = 0
  /** 当前元素上是否有可尝试播放的音源 */
  private srcLoaded = false
  private listeners: Record<EngineEvent, Set<(v?: number) => void>> = {
    time: new Set(), ended: new Set(), play: new Set(),
    pause: new Set(), error: new Set(), loaded: new Set(), rate: new Set(),
  }

  /** 用户设定的音量（淡入淡出只改临时系数，不覆盖这个值） */
  private userVolume = 0.8
  private fadeFactor = 1
  private fadeFrame: number | null = null
  /** 切歌时记住续播位置，等元数据加载后再跳，避免时长未知时被夹到 0 */
  private pendingSeek: number | null = null
  private rate = 1

  private ensure(): HTMLAudioElement {
    if (!this.el) {
      this.el = new Audio()
      this.el.preload = 'auto'
      this.el.addEventListener('timeupdate', () =>
        this.emit('time', this.el?.currentTime || 0))
      this.el.addEventListener('ended', () => this.emit('ended'))
      this.el.addEventListener('play', () => this.emit('play'))
      this.el.addEventListener('pause', () => this.emit('pause'))
      this.el.addEventListener('loadedmetadata', () => {
        const el = this.el
        if (el && this.pendingSeek != null && Number.isFinite(el.duration) && el.duration > 0) {
          el.currentTime = Math.max(0, Math.min(this.pendingSeek, el.duration - 0.2))
          this.emit('time', el.currentTime)
        }
        this.pendingSeek = null
        this.emit('loaded', el?.duration || 0)
      })
      this.el.addEventListener('error', () => this.emit('error'))
      this.el.playbackRate = this.rate
      this.applyVolume()
    }
    return this.el
  }

  private applyVolume(): void {
    if (this.el) this.el.volume = Math.max(0, Math.min(1, this.userVolume * this.fadeFactor))
  }

  /** 线性淡入淡出；done 在动画结束后执行，用于淡出后再真正暂停。 */
  private fadeTo(target: number, ms: number, done?: () => void): void {
    if (this.fadeFrame != null) cancelAnimationFrame(this.fadeFrame)
    const from = this.fadeFactor
    if (ms <= 0 || Math.abs(target - from) < 0.001) {
      this.fadeFactor = target
      this.applyVolume()
      done?.()
      return
    }
    const started = performance.now()
    const step = (now: number) => {
      const t = Math.min(1, (now - started) / ms)
      this.fadeFactor = from + (target - from) * t
      this.applyVolume()
      if (t < 1) {
        this.fadeFrame = requestAnimationFrame(step)
      } else {
        this.fadeFrame = null
        done?.()
      }
    }
    this.fadeFrame = requestAnimationFrame(step)
  }

  on(event: EngineEvent, cb: (v?: number) => void): () => void {
    this.listeners[event].add(cb)
    return () => this.listeners[event].delete(cb)
  }

  private emit(event: EngineEvent, value?: number): void {
    this.listeners[event].forEach((cb) => cb(value))
  }

  async load(track: Track, startAt = 0): Promise<LoadResult> {
    if (!track.previewUrl) return 'fail'
    const el = this.ensure()
    const token = ++this.token
    try {
      // 先停掉上一首，再换源：避免旧请求还在读、新地址又开始的竞争
      if (this.fadeFrame != null) cancelAnimationFrame(this.fadeFrame)
      this.fadeFrame = null
      this.fadeFactor = 1
      this.applyVolume()
      el.pause()
      this.pendingSeek = startAt > 0 ? startAt : null
      el.src = api.audioProxyUrl(track.previewUrl)
      el.load()
      this.srcLoaded = true
      // play() 内部会等待足够数据；让它直接决定成败，UI 状态随之更新
      await el.play()
    } catch {
      if (token !== this.token) return 'superseded'
      this.srcLoaded = false
      this.emit('error')
      return 'fail'
    }
    return token === this.token ? 'ok' : 'superseded'
  }

  async play(): Promise<void> {
    this.fadeTo(1, 240)
    try {
      await this.ensure().play()
    } catch {
      this.emit('error')
    }
  }

  pause(): void {
    const el = this.ensure()
    if (el.paused) return
    // UI 立即同步为暂停态；淡出到 0 再真正 pause，避免爆音。
    // 期间用户又点播放，新的淡入会取消这次淡出并接管。
    this.emit('pause')
    this.fadeTo(0, 160, () => {
      if (!this.el?.paused && Math.abs(this.fadeFactor) < 0.02) this.el?.pause()
    })
  }

  /** 播放速度：只影响试听，不改变音频文件；按 0.5→1.5 循环。 */
  cycleRate(): number {
    const idx = PLAY_RATES.indexOf(this.rate)
    this.setRate(PLAY_RATES[(idx + 1) % PLAY_RATES.length])
    return this.rate
  }

  setRate(value: number): void {
    const rate = PLAY_RATES.includes(value) ? value : 1
    this.rate = rate
    if (this.el) this.el.playbackRate = rate
    this.emit('rate', rate)
  }

  get playbackRate(): number {
    return this.rate
  }

  seek(seconds: number): void {
    const el = this.ensure()
    if (Number.isFinite(el.duration)) {
      el.currentTime = Math.max(0, Math.min(seconds, el.duration))
    }
  }

  setVolume(value: number): void {
    this.userVolume = Math.max(0, Math.min(1, value))
    this.ensure()
    this.applyVolume()
  }

  /** 是否已经挂载了音源（用于判断能否直接 play()） */
  get hasSource(): boolean {
    return this.srcLoaded
  }

  /** 是否真的在播放（用于纠正 load() 期间异步 pause 事件造成的 UI 状态偏差） */
  get isPlaying(): boolean {
    const el = this.el
    return !!el && !el.paused && !el.ended
  }
}

export const audioEngine = new AudioEngine()
