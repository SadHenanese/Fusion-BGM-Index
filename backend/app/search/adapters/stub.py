"""未接入 / 暂不可用平台的占位 Adapter — 全部能力返回 unsupported，不产生任何伪造数据。"""
from __future__ import annotations

from .base import AdapterContext, BaseAdapter


class StubAdapter(BaseAdapter):
    platform_id = "stub"

    def __init__(self, ctx: AdapterContext):
        super().__init__(ctx)
        # 用实际平台 id 覆盖，便于日志与响应识别
        self.platform_id = ctx.platform.get("id", "stub")
