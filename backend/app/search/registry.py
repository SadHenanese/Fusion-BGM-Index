"""Adapter 注册表：根据平台配置构建对应适配器实例。"""
from __future__ import annotations

from typing import Any

from .adapters.base import AdapterContext, BaseAdapter
from .adapters.audionetwork import AudioNetworkAdapter
from .adapters.audius import AudiusAdapter
from .adapters.beatstars import BeatStarsAdapter
from .adapters.deezer import DeezerAdapter
from .adapters.douyin import DouyinAdapter
from .adapters.freemusicarchive import FreeMusicArchiveAdapter
from .adapters.itunes import ITunesAdapter
from .adapters.jamendo import JamendoAdapter
from .adapters.kugou import KugouAdapter
from .adapters.kuwo import KuwoAdapter
from .adapters.netease import NetEaseAdapter
from .adapters.openverse import OpenverseAdapter
from .adapters.pixabay import PixabayAdapter
from .adapters.qqmusic import QQMusicAdapter
from .adapters.soundcloud import SoundCloudAdapter
from .adapters.spotify import SpotifyAdapter
from .adapters.stub import StubAdapter

ADAPTER_MAP: dict[str, type[BaseAdapter]] = {
    "netease": NetEaseAdapter,
    "qqmusic": QQMusicAdapter,
    "kugou": KugouAdapter,
    "kuwo": KuwoAdapter,
    "douyin": DouyinAdapter,
    "beatstars": BeatStarsAdapter,
    "audius": AudiusAdapter,
    "freemusicarchive": FreeMusicArchiveAdapter,
    "jamendo": JamendoAdapter,
    "artlist": StubAdapter,
    "epidemic": StubAdapter,
    "musicbed": StubAdapter,
    "marmoset": StubAdapter,
    "audionetwork": AudioNetworkAdapter,
    "premiumbeat": StubAdapter,
    "spotify": SpotifyAdapter,
    "soundcloud": SoundCloudAdapter,
    "pixabay": PixabayAdapter,
    "uppbeat": StubAdapter,
    "soundstripe": StubAdapter,
    "bandcamp": StubAdapter,
    "airbit": StubAdapter,
    "traktrain": StubAdapter,
    "applemusic": ITunesAdapter,
    "itunes": ITunesAdapter,
    "deezer": DeezerAdapter,
    "openverse": OpenverseAdapter,
}


def build_adapter(platform: dict[str, Any], timeout: float) -> BaseAdapter:
    name = platform.get("adapter", "stub")
    cls = ADAPTER_MAP.get(name, StubAdapter)
    return cls(AdapterContext(platform=platform, timeout=timeout))
