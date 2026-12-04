"""BGM Finder 后端应用入口。"""
from __future__ import annotations

import asyncio
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from . import database, net
from .config import HOST, PORT, load_platforms
from .routers import audio, download, library, search

logger = logging.getLogger("uvicorn.error")


async def _prepare_network() -> None:
    """后台预热各平台探测地址，把代理隧道与 TLS 先建好。

    冷启动时经系统代理连一个没访问过的域名要 2–6 秒，而单个平台的预算是 3–4 秒，
    用户打开应用后的第一次搜索会因此整片超时、只有点"重试"才恢复。启动时先把
    各平台探测地址各打通一次，第一次搜索就用上热连接。
    """
    try:
        urls = [
            p.get("probeUrl") or p.get("homeUrl") or ""
            for p in load_platforms()
            if p.get("enabled", True) and p.get("status") == "active"
        ]
        result = await net.warmup(urls)
        logger.info("网络预热完成 成功=%s/%s", result["ok"], result["hosts"])
    except asyncio.CancelledError:
        raise
    except Exception as exc:   # 预热失败不影响服务启动
        logger.warning("网络预热失败：%s", exc)


@asynccontextmanager
async def lifespan(app: FastAPI):
    await database.init_db()
    warm_task = asyncio.create_task(_prepare_network())
    yield
    warm_task.cancel()
    # 等待预热任务真正结束再关闭连接池，避免退出时残留 pending task 警告
    try:
        await warm_task
    except asyncio.CancelledError:
        pass
    await net.close_clients()
    await database.close_db()


app = FastAPI(title="BGM Finder API", version="1.0.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(search.router)
app.include_router(library.router)
app.include_router(audio.router)
app.include_router(download.router)


@app.get("/api/health")
async def health() -> dict[str, str]:
    return {"status": "ok", "service": "bgm-finder-backend"}


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host=HOST, port=PORT, log_level="info")
