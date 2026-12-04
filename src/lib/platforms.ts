import type { Track } from '@/types'

/** 平台目录里的标准显示名；收藏记录里可能存的是适配器 id，展示时统一回标准名。 */
const PLATFORM_LABELS: Record<string, string> = {
  netease: '网易云音乐',
  qqmusic: 'QQ音乐',
  kugou: '酷狗音乐',
  kuwo: '酷我音乐',
  beatstars: 'BeatStars',
  douyin: '抖音',
  audionetwork: 'Audio Network',
  applemusic: 'Apple Music',
  deezer: 'Deezer',
  openverse: 'Openverse',
  audius: 'Audius',
  freemusicarchive: 'Free Music Archive',
  jamendo: 'Jamendo',
  spotify: 'Spotify',
  soundcloud: 'SoundCloud',
  pixabay: 'Pixabay Music',
  artlist: 'Artlist',
  epidemic: 'Epidemic Sound',
  musicbed: 'Musicbed',
  marmoset: 'Marmoset',
  premiumbeat: 'PremiumBeat',
  uppbeat: 'Uppbeat',
  soundstripe: 'Soundstripe',
  bandcamp: 'Bandcamp',
  airbit: 'Airbit',
  traktrain: 'Traktrain',
}

export function platformLabel(track: Pick<Track, 'platform' | 'platformName'>): string {
  return PLATFORM_LABELS[track.platform] || track.platformName || track.platform
}

/**
 * 平台识别色：统一亮度与饱和度，保证 4px 色点在深色底上可读。
 * 只用于来源识别，不承载成功/失败等状态语义。
 */
const PLATFORM_COLORS: Record<string, string> = {
  netease: '#dd7f90',
  qqmusic: '#7dbe91',
  kugou: '#5fb7d6',
  kuwo: '#d3a06a',
  beatstars: '#9a91d8',
  douyin: '#66c8cc',
  audionetwork: '#d96f6f',
  applemusic: '#d78ab8',
  deezer: '#ae8fdd',
  openverse: '#7b9fe0',
  audius: '#c58ccb',
  freemusicarchive: '#6fbfa9',
  jamendo: '#d98aa0',
  spotify: '#91ba7d',
  soundcloud: '#c98d67',
  pixabay: '#9bbd7c',
  artlist: '#b9bec6',
  epidemic: '#cf7f86',
  musicbed: '#a8adb5',
  marmoset: '#9ba1a8',
  premiumbeat: '#c7ad71',
  uppbeat: '#d486b3',
  soundstripe: '#63bdb2',
  bandcamp: '#69b8c4',
  airbit: '#a58ccb',
  traktrain: '#8291a3',
}

export function platformColor(track: Pick<Track, 'platform' | 'platformColor'>): string {
  return PLATFORM_COLORS[track.platform] || track.platformColor || '#8b95a7'
}
