import asyncio
import ipaddress
import os
import socket
import tempfile
from pathlib import Path
from typing import Optional
from urllib.parse import urlparse

import httpx
import yt_dlp
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel
from slowapi import Limiter
from slowapi.errors import RateLimitExceeded
from slowapi.util import get_remote_address
from starlette.background import BackgroundTask

limiter = Limiter(key_func=get_remote_address)

app = FastAPI(title="CUTSYNC Reel Fetcher API", version="1.1.0")
app.state.limiter = limiter

# Lock CORS strictly to localhost + optional FRONTEND_URL env var
_allowed_origins = [
    "http://localhost:5173",
    "http://127.0.0.1:5173",
]
_frontend_url = os.getenv("FRONTEND_URL", "").strip().rstrip("/")
if _frontend_url:
    _allowed_origins.append(_frontend_url)

app.add_middleware(
    CORSMiddleware,
    allow_origins=_allowed_origins,
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Content-Type"],
)


@app.exception_handler(RateLimitExceeded)
async def rate_limit_handler(_request: Request, _exc: RateLimitExceeded):
    return JSONResponse(
        status_code=429,
        content={"error": "Too many requests. Please wait a minute and try again."},
    )


MAX_BYTES = 50 * 1024 * 1024  # 50 MB hard limit
MAX_DURATION_SEC = 60  # 60 second hard limit
DOWNLOAD_TIMEOUT_SEC = 30.0

CHROME_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/131.0.0.0 Safari/537.36"
)
COOKIES_PATH = Path(__file__).parent / "cookies.txt"

SOCIAL_DOMAIN_ALLOWLIST = {
    "instagram.com",
    "www.instagram.com",
    "youtube.com",
    "www.youtube.com",
    "m.youtube.com",
    "youtu.be",
    "tiktok.com",
    "www.tiktok.com",
    "vm.tiktok.com",
}


class FetchReelRequest(BaseModel):
    url: str


def _cleanup_file(path: str) -> None:
    try:
        if path and os.path.exists(path):
            os.remove(path)
    except OSError:
        pass


def _is_blocked_ip(ip_str: str) -> bool:
    try:
        ip = ipaddress.ip_address(ip_str)
    except ValueError:
        return True
    return (
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
    )


def _assert_public_host(hostname: str) -> None:
    try:
        infos = socket.getaddrinfo(hostname, None)
    except socket.gaierror as exc:
        raise HTTPException(
            status_code=400,
            detail="Could not resolve hostname for this URL.",
        ) from exc

    if not infos:
        raise HTTPException(status_code=400, detail="Invalid hostname.")

    for info in infos:
        ip_str = info[4][0]
        if _is_blocked_ip(ip_str):
            raise HTTPException(
                status_code=400,
                detail="Blocked URL: private, loopback, or internal addresses are not allowed.",
            )


def _validate_url(raw: str) -> tuple[str, bool, bool]:
    """
    Validates URL scheme, domain allowlist, and blocks SSRF targets.
    Returns (normalized_url, is_social_allowed, is_direct_mp4).
    """
    url = raw.strip()
    parsed = urlparse(url)

    # Strictly HTTPS only
    if parsed.scheme.lower() != "https" or not parsed.hostname:
        raise HTTPException(
            status_code=400,
            detail="Only valid https:// URLs are allowed.",
        )

    host = parsed.hostname.lower()
    is_social = host in SOCIAL_DOMAIN_ALLOWLIST
    is_direct_mp4 = parsed.path.lower().endswith(".mp4")

    if not is_social and not is_direct_mp4:
        raise HTTPException(
            status_code=400,
            detail="Unsupported domain. Paste an Instagram Reel, YouTube Short, TikTok, or direct https:// .mp4 URL.",
        )

    # Always resolve DNS and reject private/loopback/link-local IPs
    _assert_public_host(host)
    return url, is_social, is_direct_mp4


async def _download_direct_mp4(url: str, dest_path: str) -> None:
    headers = {"User-Agent": CHROME_UA}
    async with httpx.AsyncClient(
        follow_redirects=False, timeout=DOWNLOAD_TIMEOUT_SEC, headers=headers
    ) as client:
        current_url = url
        # Manually follow up to 3 redirects, re-checking SSRF on each hop
        for _ in range(4):
            async with client.stream("GET", current_url) as resp:
                if resp.status_code in (301, 302, 303, 307, 308):
                    location = resp.headers.get("location")
                    if not location:
                        raise HTTPException(status_code=422, detail="Invalid redirect response.")
                    current_url, _, _ = _validate_url(location)
                    continue

                if resp.status_code >= 400:
                    raise HTTPException(
                        status_code=422,
                        detail="Could not download video from this direct URL.",
                    )

                content_type = resp.headers.get("content-type", "").lower()
                if not content_type.startswith("video/"):
                    raise HTTPException(
                        status_code=400,
                        detail="Direct URL did not return a valid video/* content type.",
                    )

                content_length = resp.headers.get("content-length")
                if content_length and int(content_length) > MAX_BYTES:
                    raise HTTPException(
                        status_code=413,
                        detail="Video exceeds the 50 MB limit. Please upload a shorter clip.",
                    )

                total = 0
                with open(dest_path, "wb") as f:
                    async for chunk in resp.aiter_bytes(chunk_size=65536):
                        total += len(chunk)
                        if total > MAX_BYTES:
                            raise HTTPException(
                                status_code=413,
                                detail="Video exceeds the 50 MB limit. Please upload a shorter clip.",
                            )
                        f.write(chunk)
                if total == 0:
                    raise HTTPException(status_code=422, detail="Downloaded video was empty.")
                return

        raise HTTPException(status_code=422, detail="Too many redirects while fetching video.")


def _duration_filter(info: dict, *, incomplete: bool = False):
    duration = info.get("duration")
    if duration and duration > MAX_DURATION_SEC:
        return f"Video is longer than {MAX_DURATION_SEC} seconds. Please use a shorter clip."
    return None


def _download_with_ytdlp(url: str, dest_path: str) -> None:
    ydl_opts: dict = {
        "format": "best[ext=mp4][height<=1080]/best[ext=mp4]/best",
        "outtmpl": dest_path,
        "overwrites": True,
        "noplaylist": True,
        "max_filesize": MAX_BYTES,
        "socket_timeout": 20,
        "match_filter": _duration_filter,
        "quiet": True,
        "no_warnings": True,
        "http_headers": {
            "User-Agent": CHROME_UA,
        },
    }

    if COOKIES_PATH.exists():
        ydl_opts["cookiefile"] = str(COOKIES_PATH)

    with yt_dlp.YoutubeDL(ydl_opts) as ydl:
        info = ydl.extract_info(url, download=False)
        if info and info.get("duration") and info["duration"] > MAX_DURATION_SEC:
            raise HTTPException(
                status_code=422,
                detail=f"Video exceeds the {MAX_DURATION_SEC}-second limit. Please use a shorter Reel or Short.",
            )
        ydl.download([url])


@app.get("/api/health")
async def health() -> dict:
    return {"status": "ok"}


@app.post("/api/fetch-reel")
@limiter.limit("10/minute")
async def fetch_reel(request: Request, payload: FetchReelRequest):
    try:
        url, _is_social, is_direct_mp4 = _validate_url(payload.url)
    except HTTPException as exc:
        return JSONResponse(status_code=exc.status_code, content={"error": exc.detail})

    tmp = tempfile.NamedTemporaryFile(suffix=".mp4", delete=False)
    temp_path: Optional[str] = tmp.name
    tmp.close()

    try:
        if is_direct_mp4:
            await _download_direct_mp4(url, temp_path)
        else:
            await asyncio.wait_for(
                asyncio.to_thread(_download_with_ytdlp, url, temp_path),
                timeout=DOWNLOAD_TIMEOUT_SEC,
            )

        if not os.path.exists(temp_path) or os.path.getsize(temp_path) == 0:
            _cleanup_file(temp_path)
            return JSONResponse(
                status_code=422,
                content={
                    "error": "Could not extract video from this link. Try another link or upload the MP4 manually."
                },
            )

        return FileResponse(
            temp_path,
            media_type="video/mp4",
            filename="reel.mp4",
            background=BackgroundTask(_cleanup_file, temp_path),
        )

    except asyncio.TimeoutError:
        if temp_path:
            _cleanup_file(temp_path)
        return JSONResponse(
            status_code=422,
            content={"error": "Download timed out (30s). Try a shorter video or upload the MP4 manually."},
        )

    except HTTPException as exc:
        if temp_path:
            _cleanup_file(temp_path)
        return JSONResponse(status_code=exc.status_code, content={"error": exc.detail})

    except yt_dlp.utils.DownloadError as exc:
        if temp_path:
            _cleanup_file(temp_path)
        low = str(exc).lower()
        if "login" in low or "cookies" in low:
            return JSONResponse(
                status_code=422,
                content={
                    "error": "Instagram requires login for this Reel. Add cookies.txt to /backend or upload the MP4 manually."
                },
            )
        if "private" in low:
            return JSONResponse(
                status_code=422,
                content={
                    "error": "This Reel is from a private account. Please upload the video file manually."
                },
            )
        if "filesize" in low or "larger than" in low:
            return JSONResponse(
                status_code=413,
                content={"error": "Video exceeds the 50 MB limit. Please upload a shorter clip."},
            )
        return JSONResponse(
            status_code=422,
            content={
                "error": "Could not extract video from this link. Try another link or upload the MP4 manually."
            },
        )

    except Exception as exc:
        if temp_path:
            _cleanup_file(temp_path)
        return JSONResponse(
            status_code=500,
            content={"error": f"Server error while fetching video: {exc}"},
        )
