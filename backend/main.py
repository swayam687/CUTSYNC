import asyncio
import ipaddress
import os
import secrets
import socket
import tempfile
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Optional
from urllib.parse import parse_qsl, quote, urlencode, urlparse, urlunparse

import asyncpg
import time
import cloudinary
import cloudinary.uploader
import cloudinary.utils
import httpx
import yt_dlp
from fastapi import FastAPI, File, Form, Header, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel
from slowapi import Limiter
from slowapi.errors import RateLimitExceeded
from slowapi.util import get_remote_address
from starlette.background import BackgroundTask

limiter = Limiter(key_func=get_remote_address)

# --- Environment Configuration (Never hardcode secrets!) ---
DATABASE_URL = os.getenv("DATABASE_URL") or os.getenv("POSTGRES_URI") or ""
ADMIN_SECRET = os.getenv("ADMIN_SECRET", "").strip()

CLOUDINARY_CLOUD_NAME = os.getenv("CLOUDINARY_CLOUD_NAME", "").strip()
CLOUDINARY_API_KEY = os.getenv("CLOUDINARY_API_KEY", "").strip()
CLOUDINARY_API_SECRET = os.getenv("CLOUDINARY_API_SECRET", "").strip()
CLOUDINARY_CONFIGURED = bool(
    CLOUDINARY_CLOUD_NAME and CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET
)

if CLOUDINARY_CONFIGURED:
    cloudinary.config(
        cloud_name=CLOUDINARY_CLOUD_NAME,
        api_key=CLOUDINARY_API_KEY,
        api_secret=CLOUDINARY_API_SECRET,
        secure=True,
    )

db_pool: Optional[asyncpg.Pool] = None

CREATE_TEMPLATES_SQL = """
CREATE TABLE IF NOT EXISTS templates (
  id SERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  creator_name TEXT DEFAULT 'Creator',
  tags TEXT DEFAULT '',
  blueprint_json TEXT NOT NULL,
  before_video_url TEXT NOT NULL,
  after_video_url TEXT,
  before_public_id TEXT,
  after_public_id TEXT,
  source_url TEXT,
  uses_count INTEGER DEFAULT 0,
  is_official BOOLEAN DEFAULT FALSE,
  is_featured BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
"""


def _prepare_asyncpg_dsn(raw_url: str) -> tuple[str, Optional[str]]:
    """
    Strips query params unsupported by asyncpg (e.g. channel_binding=require, sslmode=require)
    and returns (clean_dsn, ssl_mode) so remote hosts like neon.tech connect cleanly.
    """
    parsed = urlparse(raw_url.strip())
    host = (parsed.hostname or "").lower()
    is_remote = bool(host) and host not in ("localhost", "127.0.0.1", "::1")

    unsupported = {"channel_binding", "sslmode"}
    params = parse_qsl(parsed.query, keep_blank_values=True)
    had_sslmode = any(k.lower() == "sslmode" and v.lower() != "disable" for k, v in params)
    filtered = [(k, v) for k, v in params if k.lower() not in unsupported]

    clean_dsn = urlunparse(parsed._replace(query=urlencode(filtered)))
    ssl_arg: Optional[str] = "require" if (is_remote or "neon.tech" in host or had_sslmode) else None
    return clean_dsn, ssl_arg


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global db_pool
    if DATABASE_URL:
        try:
            clean_dsn, ssl_arg = _prepare_asyncpg_dsn(DATABASE_URL)
            db_pool = await asyncpg.create_pool(
                dsn=clean_dsn,
                ssl=ssl_arg,
                min_size=1,
                max_size=5,
            )
            async with db_pool.acquire() as conn:
                await conn.execute(CREATE_TEMPLATES_SQL)
            print("[CUTSYNC] PostgreSQL pool initialized (min=1, max=5) and templates table verified.")
        except Exception as exc:
            print(f"[CUTSYNC] Warning: Could not initialize PostgreSQL pool: {exc}")
            db_pool = None
    else:
        print("[CUTSYNC] DATABASE_URL not set; running without PostgreSQL persistence.")
    yield
    if db_pool:
        await db_pool.close()
        db_pool = None


app = FastAPI(title="CUTSYNC API", version="2.0.0", lifespan=lifespan)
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
    allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "X-Admin-Secret"],
    expose_headers=["X-Song-Title"],
)


@app.exception_handler(RateLimitExceeded)
async def rate_limit_handler(_request: Request, _exc: RateLimitExceeded):
    return JSONResponse(
        status_code=429,
        content={"error": "Too many requests. Please wait a minute and try again."},
    )


AUDIO_MAX_BYTES = 25 * 1024 * 1024  # 25 MB cap for audio extraction
AUDIO_TIMEOUT_SEC = 20.0

AUDIO_DOMAIN_ALLOWLIST = {
    "open.spotify.com",
    "spotify.com",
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

AUDIO_EXTENSIONS = (".mp3", ".wav", ".m4a", ".aac", ".ogg")
MAX_BYTES = 95 * 1024 * 1024  # 95 MB limit (stays safely under Cloudinary 100 MB video cap)
MAX_DURATION_SEC = 60  # 60 second hard limit
DOWNLOAD_TIMEOUT_SEC = 30.0

CHROME_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/131.0.0.0 Safari/537.36"
)
COOKIES_PATH = Path(__file__).parent / "cookies.txt"
SECRET_COOKIES_PATH = Path("/etc/secrets/cookies.txt")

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
        if _is_blocked_ip(info[4][0]):
            raise HTTPException(
                status_code=400,
                detail="Blocked URL: private, loopback, or internal addresses are not allowed.",
            )


def _validate_url(raw: str) -> tuple[str, bool, bool]:
    url = raw.strip()
    parsed = urlparse(url)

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

    _assert_public_host(host)
    return url, is_social, is_direct_mp4


async def _download_direct_mp4(url: str, dest_path: str) -> None:
    headers = {"User-Agent": CHROME_UA}
    async with httpx.AsyncClient(
        follow_redirects=False, timeout=DOWNLOAD_TIMEOUT_SEC, headers=headers
    ) as client:
        current_url = url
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
    elif SECRET_COOKIES_PATH.exists():
        ydl_opts["cookiefile"] = str(SECRET_COOKIES_PATH)

    with yt_dlp.YoutubeDL(ydl_opts) as ydl:
        info = ydl.extract_info(url, download=False)
        if info and info.get("duration") and info["duration"] > MAX_DURATION_SEC:
            raise HTTPException(
                status_code=422,
                detail=f"Video exceeds the {MAX_DURATION_SEC}-second limit. Please use a shorter Reel or Short.",
            )
        ydl.download([url])


def _require_admin(x_admin_secret: Optional[str]) -> None:
    if not ADMIN_SECRET:
        raise HTTPException(status_code=503, detail="ADMIN_SECRET is not configured on server.")
    if not x_admin_secret or not secrets.compare_digest(x_admin_secret.strip(), ADMIN_SECRET):
        raise HTTPException(status_code=401, detail="Invalid admin passcode.")


async def _stream_upload_to_tempfile(
    upload: UploadFile,
    max_bytes: int,
    label: str,
    suffix: str = ".mp4",
) -> str:
    """Streams an UploadFile directly to disk in 1 MB chunks to stay low-RAM on Render."""
    tmp = tempfile.NamedTemporaryFile(suffix=suffix, delete=False)
    tmp_path = tmp.name
    total = 0
    try:
        while True:
            chunk = await upload.read(1024 * 1024)
            if not chunk:
                break
            total += len(chunk)
            if total > max_bytes:
                raise HTTPException(
                    status_code=413,
                    detail=f"{label} exceeds {max_bytes // (1024 * 1024)} MB limit.",
                )
            tmp.write(chunk)
        tmp.close()
        return tmp_path
    except Exception:
        if not tmp.closed:
            tmp.close()
        _cleanup_file(tmp_path)
        raise


def _upload_video_to_cloudinary(file_path: str, folder: str = "cutsync/templates") -> tuple[str, str]:
    if not CLOUDINARY_CONFIGURED:
        raise HTTPException(
            status_code=503,
            detail="Cloudinary is not configured on server.",
        )
    result = cloudinary.uploader.upload(
        file_path,
        resource_type="video",
        folder=folder,
    )
    return str(result["secure_url"]), str(result["public_id"])


def _delete_from_cloudinary(public_id: Optional[str]) -> None:
    if not public_id or not CLOUDINARY_CONFIGURED:
        return
    try:
        cloudinary.uploader.destroy(public_id, resource_type="video")
    except Exception:
        pass


@app.get("/api/health")
async def health() -> dict:
    db_status = "disconnected"
    if db_pool is not None:
        try:
            async with db_pool.acquire() as conn:
                await conn.fetchval("SELECT 1")
            db_status = "connected"
        except Exception:
            db_status = "error"
    return {
        "status": "ok",
        "database": db_status,
        "cloudinary": "configured" if CLOUDINARY_CONFIGURED else "missing",
    }


@app.get("/api/templates")
async def list_templates():
    if db_pool is None:
        return {"templates": []}
    async with db_pool.acquire() as conn:
        rows = await conn.fetch(
            """
            SELECT id, title, creator_name, tags, blueprint_json,
                   before_video_url, after_video_url, source_url,
                   uses_count, is_official, is_featured, created_at
            FROM templates
            ORDER BY is_featured DESC, created_at DESC
            LIMIT 100
            """
        )
    return {
        "templates": [
            {
                **dict(row),
                "created_at": row["created_at"].isoformat() if row["created_at"] else None,
            }
            for row in rows
        ]
    }


class DirectTemplateRequest(BaseModel):
    title: str
    creator_name: str = "Creator"
    tags: str = ""
    blueprint_json: str
    before_video_url: str
    after_video_url: Optional[str] = None
    before_public_id: Optional[str] = None
    after_public_id: Optional[str] = None
    source_url: Optional[str] = None
    is_official: bool = False
    is_featured: bool = False


class DirectAfterRequest(BaseModel):
    after_video_url: str
    after_public_id: Optional[str] = None


@app.get("/api/cloudinary-sign")
@limiter.limit("20/minute")
async def sign_cloudinary_upload(request: Request):
    """Returns a short-lived signature so the browser can upload videos straight to Cloudinary."""
    if not CLOUDINARY_CONFIGURED:
        raise HTTPException(status_code=503, detail="Cloudinary is not configured on server.")
    timestamp = int(time.time())
    folder = "cutsync/templates"
    params_to_sign = {"timestamp": timestamp, "folder": folder}
    signature = cloudinary.utils.api_sign_request(params_to_sign, CLOUDINARY_API_SECRET)
    return {
        "cloud_name": CLOUDINARY_CLOUD_NAME,
        "api_key": CLOUDINARY_API_KEY,
        "timestamp": timestamp,
        "folder": folder,
        "signature": signature,
    }


@app.post("/api/templates/direct")
async def create_template_direct(
    payload: DirectTemplateRequest,
    x_admin_secret: Optional[str] = Header(default=None),
):
    """Saves a template whose Before/After videos were uploaded straight to Cloudinary."""
    if db_pool is None:
        raise HTTPException(status_code=503, detail="PostgreSQL database is not connected.")
    if payload.is_official or payload.is_featured:
        _require_admin(x_admin_secret)
    if not payload.before_video_url.startswith("https://res.cloudinary.com/"):
        raise HTTPException(status_code=400, detail="Invalid before_video_url host.")
    if payload.after_video_url and not payload.after_video_url.startswith("https://res.cloudinary.com/"):
        raise HTTPException(status_code=400, detail="Invalid after_video_url host.")

    async with db_pool.acquire() as conn:
        row = await conn.fetchrow(
            """
            INSERT INTO templates (
                title, creator_name, tags, blueprint_json,
                before_video_url, after_video_url,
                before_public_id, after_public_id,
                source_url, is_official, is_featured
            )
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
            RETURNING id, title, creator_name, tags, blueprint_json,
                      before_video_url, after_video_url, source_url,
                      uses_count, is_official, is_featured, created_at
            """,
            payload.title.strip() or "My CUTSYNC Edit",
            payload.creator_name.strip() or "Creator",
            payload.tags.strip(),
            payload.blueprint_json,
            payload.before_video_url,
            payload.after_video_url,
            payload.before_public_id,
            payload.after_public_id,
            payload.source_url,
            payload.is_official,
            payload.is_featured,
        )

    return {
        **dict(row),
        "created_at": row["created_at"].isoformat() if row["created_at"] else None,
    }


@app.patch("/api/templates/{template_id}/after/direct")
async def attach_after_video_direct(
    template_id: int,
    payload: DirectAfterRequest,
):
    if db_pool is None:
        raise HTTPException(status_code=503, detail="PostgreSQL database is not connected.")
    if not payload.after_video_url.startswith("https://res.cloudinary.com/"):
        raise HTTPException(status_code=400, detail="Invalid after_video_url host.")

    async with db_pool.acquire() as conn:
        existing = await conn.fetchrow(
            "SELECT id, after_video_url FROM templates WHERE id = $1",
            template_id,
        )
        if not existing:
            raise HTTPException(status_code=404, detail="Template not found.")
        if existing["after_video_url"]:
            return {"updated": False, "after_video_url": existing["after_video_url"]}

        await conn.execute(
            """
            UPDATE templates
            SET after_video_url = $1,
                after_public_id = $2,
                uses_count = uses_count + 1
            WHERE id = $3 AND after_video_url IS NULL
            """,
            payload.after_video_url,
            payload.after_public_id,
            template_id,
        )

    return {"updated": True, "after_video_url": payload.after_video_url}


@app.post("/api/templates")
async def create_template(
    title: str = Form(...),
    creator_name: str = Form("Creator"),
    tags: str = Form(""),
    blueprint_json: str = Form(...),
    source_url: Optional[str] = Form(None),
    is_official: bool = Form(False),
    is_featured: bool = Form(False),
    before_video: UploadFile = File(...),
    after_video: Optional[UploadFile] = File(None),
    x_admin_secret: Optional[str] = Header(default=None),
):
    if db_pool is None:
        raise HTTPException(status_code=503, detail="PostgreSQL database is not connected.")

    # Only allow official/featured flags from authenticated admin
    if is_official or is_featured:
        _require_admin(x_admin_secret)

    before_path: Optional[str] = None
    after_path: Optional[str] = None
    before_public_id: Optional[str] = None
    after_public_id: Optional[str] = None

    try:
        # Stream both uploads straight to disk (1 MB chunks) — avoids Render 512 MB OOM
        before_path = await _stream_upload_to_tempfile(before_video, MAX_BYTES, "Before video")
        if after_video is not None:
            after_path = await _stream_upload_to_tempfile(after_video, MAX_BYTES, "After video")

        # Upload Before & After to Cloudinary IN PARALLEL to cut upload time roughly in half
        if after_path is not None:
            (before_url, before_public_id), (after_url, after_public_id) = await asyncio.gather(
                asyncio.to_thread(_upload_video_to_cloudinary, before_path),
                asyncio.to_thread(_upload_video_to_cloudinary, after_path),
            )
        else:
            before_url, before_public_id = await asyncio.to_thread(
                _upload_video_to_cloudinary, before_path
            )
            after_url = None

        async with db_pool.acquire() as conn:
            row = await conn.fetchrow(
                """
                INSERT INTO templates (
                    title, creator_name, tags, blueprint_json,
                    before_video_url, after_video_url,
                    before_public_id, after_public_id,
                    source_url, is_official, is_featured
                )
                VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
                RETURNING id, title, creator_name, tags, blueprint_json,
                          before_video_url, after_video_url, source_url,
                          uses_count, is_official, is_featured, created_at
                """,
                title.strip() or "My CUTSYNC Edit",
                creator_name.strip() or "Creator",
                tags.strip(),
                blueprint_json,
                before_url,
                after_url,
                before_public_id,
                after_public_id,
                source_url,
                is_official,
                is_featured,
            )

        return {
            **dict(row),
            "created_at": row["created_at"].isoformat() if row["created_at"] else None,
        }
    except Exception:
        # Roll back orphaned Cloudinary uploads on failure
        await asyncio.to_thread(_delete_from_cloudinary, before_public_id)
        await asyncio.to_thread(_delete_from_cloudinary, after_public_id)
        raise
    finally:
        if before_path:
            _cleanup_file(before_path)
        if after_path:
            _cleanup_file(after_path)


@app.delete("/api/templates/{template_id}")
async def delete_template(
    template_id: int,
    x_admin_secret: Optional[str] = Header(default=None),
):
    _require_admin(x_admin_secret)
    if db_pool is None:
        raise HTTPException(status_code=503, detail="PostgreSQL database is not connected.")

    async with db_pool.acquire() as conn:
        row = await conn.fetchrow(
            "DELETE FROM templates WHERE id = $1 RETURNING before_public_id, after_public_id",
            template_id,
        )
    if not row:
        raise HTTPException(status_code=404, detail="Template not found.")

    await asyncio.to_thread(_delete_from_cloudinary, row["before_public_id"])
    await asyncio.to_thread(_delete_from_cloudinary, row["after_public_id"])
    return {"deleted": True, "id": template_id}


@app.post("/api/templates/{template_id}/use")
async def increment_template_use(template_id: int):
    if db_pool is None:
        raise HTTPException(status_code=503, detail="PostgreSQL database is not connected.")
    async with db_pool.acquire() as conn:
        await conn.execute(
            "UPDATE templates SET uses_count = uses_count + 1 WHERE id = $1",
            template_id,
        )
    return {"ok": True}


@app.patch("/api/templates/{template_id}/after")
async def attach_after_video(
    template_id: int,
    after_video: UploadFile = File(...),
):
    """
    Upgrades an official template that has after_video_url = NULL by attaching
    the first user's recreated After MP4 (turns the card into a Side-by-Side showcase).
    """
    if db_pool is None:
        raise HTTPException(status_code=503, detail="PostgreSQL database is not connected.")

    async with db_pool.acquire() as conn:
        existing = await conn.fetchrow(
            "SELECT id, after_video_url FROM templates WHERE id = $1",
            template_id,
        )
    if not existing:
        raise HTTPException(status_code=404, detail="Template not found.")

    if existing["after_video_url"]:
        return {"updated": False, "after_video_url": existing["after_video_url"]}

    after_path: Optional[str] = None
    after_public_id: Optional[str] = None

    try:
        after_path = await _stream_upload_to_tempfile(after_video, MAX_BYTES, "After video")

        after_url, after_public_id = await asyncio.to_thread(
            _upload_video_to_cloudinary, after_path
        )

        async with db_pool.acquire() as conn:
            await conn.execute(
                """
                UPDATE templates
                SET after_video_url = $1,
                    after_public_id = $2,
                    uses_count = uses_count + 1
                WHERE id = $3 AND after_video_url IS NULL
                """,
                after_url,
                after_public_id,
                template_id,
            )

        return {"updated": True, "after_video_url": after_url}
    except Exception:
        await asyncio.to_thread(_delete_from_cloudinary, after_public_id)
        raise
    finally:
        if after_path:
            _cleanup_file(after_path)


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


def _validate_audio_url(raw: str) -> tuple[str, str]:
    """
    Validates audio URL with SSRF protection (HTTPS only, blocks private/loopback IPs).
    Returns (url, kind) where kind is 'spotify' | 'direct' | 'social'.
    """
    url = raw.strip()
    parsed = urlparse(url)

    if parsed.scheme.lower() != "https" or not parsed.hostname:
        raise HTTPException(
            status_code=400,
            detail="Only valid https:// URLs are allowed.",
        )

    host = parsed.hostname.lower()
    path_low = parsed.path.lower()
    is_spotify = host in ("open.spotify.com", "spotify.com")
    is_direct = path_low.endswith(AUDIO_EXTENSIONS)
    is_social = host in AUDIO_DOMAIN_ALLOWLIST

    if not (is_spotify or is_direct or is_social):
        raise HTTPException(
            status_code=400,
            detail="Unsupported domain. Paste a Spotify, YouTube, Instagram, TikTok, or direct .mp3/.wav/.m4a URL.",
        )

    _assert_public_host(host)
    if is_spotify:
        return url, "spotify"
    if is_direct:
        return url, "direct"
    return url, "social"


async def _resolve_spotify_title(url: str) -> str:
    oembed_url = f"https://open.spotify.com/oembed?url={quote(url, safe='')}"
    headers = {"User-Agent": CHROME_UA}
    async with httpx.AsyncClient(timeout=10.0, headers=headers, follow_redirects=True) as client:
        resp = await client.get(oembed_url)
        if resp.status_code >= 400:
            raise HTTPException(
                status_code=422,
                detail="Could not resolve Spotify track metadata. Try uploading the MP3/M4A directly.",
            )
        data = resp.json()
        title = str(data.get("title") or "").strip()
        author = str(data.get("author_name") or "").strip()
        if not title:
            raise HTTPException(
                status_code=422,
                detail="Could not find track title on Spotify.",
            )
        return f"{title} {author}".strip() if author else title


async def _download_direct_audio(url: str, dest_path: str) -> tuple[str, str]:
    headers = {"User-Agent": CHROME_UA}
    async with httpx.AsyncClient(
        follow_redirects=False, timeout=AUDIO_TIMEOUT_SEC, headers=headers
    ) as client:
        current_url = url
        for _ in range(4):
            async with client.stream("GET", current_url) as resp:
                if resp.status_code in (301, 302, 303, 307, 308):
                    loc = resp.headers.get("location")
                    if not loc:
                        raise HTTPException(status_code=422, detail="Invalid redirect.")
                    current_url, _ = _validate_audio_url(loc)
                    continue
                if resp.status_code >= 400:
                    raise HTTPException(status_code=422, detail="Could not download audio URL.")

                ctype = resp.headers.get("content-type", "").lower()
                if not (ctype.startswith("audio/") or urlparse(current_url).path.lower().endswith(AUDIO_EXTENSIONS)):
                    raise HTTPException(status_code=400, detail="URL did not return an audio file.")

                clen = resp.headers.get("content-length")
                if clen and int(clen) > AUDIO_MAX_BYTES:
                    raise HTTPException(status_code=413, detail="Audio exceeds 25 MB limit.")

                total = 0
                with open(dest_path, "wb") as f:
                    async for chunk in resp.aiter_bytes(chunk_size=65536):
                        total += len(chunk)
                        if total > AUDIO_MAX_BYTES:
                            raise HTTPException(status_code=413, detail="Audio exceeds 25 MB limit.")
                        f.write(chunk)
                if total == 0:
                    raise HTTPException(status_code=422, detail="Downloaded audio was empty.")

                media_type = "audio/mpeg" if current_url.lower().endswith(".mp3") else "audio/mp4"
                song_name = Path(urlparse(current_url).path).stem or "Direct Audio"
                return media_type, song_name

        raise HTTPException(status_code=422, detail="Too many redirects while fetching audio.")


def _download_audio_with_ytdlp(query_or_url: str, dest_path: str) -> str:
    ydl_opts: dict = {
        "format": "bestaudio[ext=m4a]/bestaudio/best",
        "outtmpl": dest_path,
        "overwrites": True,
        "noplaylist": True,
        "max_filesize": AUDIO_MAX_BYTES,
        "socket_timeout": 15,
        "quiet": True,
        "no_warnings": True,
        "http_headers": {
            "User-Agent": CHROME_UA,
        },
    }
    if COOKIES_PATH.exists():
        ydl_opts["cookiefile"] = str(COOKIES_PATH)
    elif SECRET_COOKIES_PATH.exists():
        ydl_opts["cookiefile"] = str(SECRET_COOKIES_PATH)

    with yt_dlp.YoutubeDL(ydl_opts) as ydl:
        info = ydl.extract_info(query_or_url, download=True)
        if info and "entries" in info and info["entries"]:
            info = info["entries"][0]
        return str((info or {}).get("title") or "Song Track")


@app.post("/api/fetch-audio")
@limiter.limit("10/minute")
async def fetch_audio(request: Request, payload: FetchReelRequest):
    try:
        url, kind = _validate_audio_url(payload.url)
    except HTTPException as exc:
        return JSONResponse(status_code=exc.status_code, content={"error": exc.detail})

    tmp = tempfile.NamedTemporaryFile(suffix=".m4a", delete=False)
    temp_path: Optional[str] = tmp.name
    tmp.close()

    try:
        song_title = "Song Track"
        media_type = "audio/mp4"

        if kind == "direct":
            media_type, song_title = await _download_direct_audio(url, temp_path)
        elif kind == "spotify":
            song_title = await _resolve_spotify_title(url)
            search_query = f"ytsearch1:{song_title} official audio"
            await asyncio.wait_for(
                asyncio.to_thread(_download_audio_with_ytdlp, search_query, temp_path),
                timeout=AUDIO_TIMEOUT_SEC,
            )
        else:
            song_title = await asyncio.wait_for(
                asyncio.to_thread(_download_audio_with_ytdlp, url, temp_path),
                timeout=AUDIO_TIMEOUT_SEC,
            )

        if not os.path.exists(temp_path) or os.path.getsize(temp_path) == 0:
            _cleanup_file(temp_path)
            return JSONResponse(
                status_code=422,
                content={"error": "Could not extract audio from this link. Try uploading an MP3/M4A file directly."},
            )

        return FileResponse(
            temp_path,
            media_type=media_type,
            filename="song.m4a" if media_type == "audio/mp4" else "song.mp3",
            headers={"X-Song-Title": quote(song_title)},
            background=BackgroundTask(_cleanup_file, temp_path),
        )

    except asyncio.TimeoutError:
        if temp_path:
            _cleanup_file(temp_path)
        return JSONResponse(
            status_code=422,
            content={"error": "Audio extraction timed out (20s). Try uploading an MP3/M4A file directly."},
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
                content={"error": "Platform requires login for this audio. Please upload an MP3/M4A file directly."},
            )
        return JSONResponse(
            status_code=422,
            content={"error": "Could not extract audio from this link. Try uploading an MP3/M4A file directly."},
        )

    except Exception as exc:
        if temp_path:
            _cleanup_file(temp_path)
        return JSONResponse(
            status_code=500,
            content={"error": f"Server error while fetching audio: {exc}"},
        )
