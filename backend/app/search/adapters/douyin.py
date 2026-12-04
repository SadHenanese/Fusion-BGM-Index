"""抖音 Adapter — 合规能力边界：

抖音公开音乐搜索接口强制要求登录（status_code=2483），
详情接口被 ArgusSecurity 反爬拦截。按产品原则不绕过登录/反爬，
因此音乐搜索明确返回 unsupported，不返回任何伪造数据。
"""
from __future__ import annotations

from typing import Any

from .base import BaseAdapter, UnsupportedError


class DouyinAdapter(BaseAdapter):
    platform_id = "douyin"

    async def search(self, keyword: str, filters: dict[str, Any] | None = None) -> list[dict[str, Any]]:
        raise UnsupportedError(
            "抖音音乐搜索接口要求登录（status_code=2483），按产品规则不绕过登录；"
            "请前往抖音搜索，或尝试其他平台"
        )
