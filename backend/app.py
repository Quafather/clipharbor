"""Single-process API. Run exactly one ASGI worker."""
import asyncio
from contextlib import asynccontextmanager, suppress
import json
import os
from pathlib import Path
import secrets
import shutil
import signal
import socket
import sys
import tempfile
import time

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, Field

from .worker import MEDIA, public_ip, safe_url

TOKEN = os.getenv('CLIP_TOKEN', '')
ROOT = Path(os.getenv('CLIP_DATA', 'data')).resolve()
WORKER = Path(__file__).with_name('worker.py').resolve()
TTL = 3600
jobs = {}
tickets = {}
parse_lock = asyncio.Lock()


async def cleanup():
    while True:
        now = time.time()
        for ticket, (job_id, expiry) in list(tickets.items()):
            if expiry <= now:
                tickets.pop(ticket, None)
        for jid, job in list(jobs.items()):
            if job.get('expires', now + 1) <= now:
                jobs.pop(jid, None)
                shutil.rmtree(ROOT / jid, ignore_errors=True)
        await asyncio.sleep(60)


@asynccontextmanager
async def lifespan(_):
    if len(TOKEN) < 32 or not TOKEN.isascii():
        raise RuntimeError('Set CLIP_TOKEN to a random ASCII secret (32+ characters)')
    ROOT.mkdir(parents=True, exist_ok=True)
    for folder in ROOT.glob('clip-*'):
        if folder.is_dir() and (folder / '.clipharbor').is_file():
            ready = folder / '.ready'
            if ready.is_file() and ready.stat().st_mtime + TTL > time.time():
                filename = ready.read_text().strip()
                if filename in {f'media.{ext}' for ext in MEDIA} and (folder / filename).is_file():
                    done = asyncio.get_running_loop().create_future()
                    done.set_result(None)
                    jobs[folder.name] = dict(stage='ready', filename=filename, task=done,
                                             expires=ready.stat().st_mtime + TTL)
                    continue
            shutil.rmtree(folder, ignore_errors=True)
    cleaner = asyncio.create_task(cleanup())
    yield
    cleaner.cancel()
    tasks = [j['task'] for j in jobs.values() if not j['task'].done()]
    for task in tasks:
        task.cancel()
    await asyncio.gather(cleaner, *tasks, return_exceptions=True)


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


@app.middleware('http')
async def secure(request: Request, call_next):
    if request.url.path.startswith('/api/'):
        supplied = request.headers.get('authorization', '').encode()
        if not secrets.compare_digest(supplied, ('Bearer ' + TOKEN).encode()):
            return JSONResponse({'detail': '访问密钥不正确'}, 401)
        if request.method == 'POST':
            length = request.headers.get('content-length', '')
            if not length.isdecimal() or len(length) > 5 or int(length) > 16384:
                return JSONResponse({'detail': '请求过大'}, 413)
    response = await call_next(request)
    response.headers['Cache-Control'] = 'no-store'
    response.headers['X-Content-Type-Options'] = 'nosniff'
    return response


class Source(BaseModel):
    url: str = Field(min_length=8, max_length=4096)


class Selection(Source):
    trackId: str | None = Field(default=None, min_length=1, max_length=256)
    key: str = Field(pattern=r'^(source|audio|[1-9][0-9]{0,4}(-small)?)$')
    model_config = {'extra': 'forbid'}


async def validate(source: Source):
    from urllib.parse import urlsplit

    if not safe_url(source.url):
        raise HTTPException(400, '请输入有效的公网 HTTP(S) 地址')
    try:
        host = urlsplit(source.url).hostname
        records = await asyncio.wait_for(asyncio.get_running_loop().getaddrinfo(
            host, 443, type=socket.SOCK_STREAM), 6)
        if not records or not all(public_ip(r[4][0]) for r in records):
            raise HTTPException(400, '不能访问本地或保留网络')
    except (OSError, ValueError, TimeoutError):
        raise HTTPException(400, '域名无法解析') from None


async def execute(data, path, state, timeout):
    # Neither the bearer token nor unrelated host credentials enter the subprocess.
    env = {k: os.environ[k] for k in ('PATH', 'SystemRoot', 'SYSTEMROOT', 'TEMP', 'TMP',
                                      'LANG', 'CLIP_MAX_MB') if k in os.environ}
    env.update(HOME=str(path), DENO_DIR=str(path / '.deno'))
    proc = await asyncio.create_subprocess_exec(
        sys.executable, '-I', str(WORKER), cwd=path, env=env,
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL, start_new_session=os.name == 'posix',
        limit=2**20)
    try:
        async with asyncio.timeout(timeout):
            proc.stdin.write(json.dumps(data).encode() + b'\n')
            await proc.stdin.drain()
            proc.stdin.close()
            result = None
            async for line in proc.stdout:
                e = json.loads(line)
                if 'error' in e:
                    raise HTTPException(422, e['error'])
                if 'result' in e:
                    result = e['result']
                elif 'stage' in e:
                    state.update(e)
            if await proc.wait() or not result:
                raise HTTPException(502, '媒体处理进程未正常结束')
            return result
    except TimeoutError:
        raise HTTPException(504, '处理超时，请稍后再试') from None
    finally:
        if proc.returncode is None:
            with suppress(ProcessLookupError):
                if os.name == 'posix':
                    os.killpg(proc.pid, signal.SIGKILL)
                else:
                    proc.kill()
            await proc.wait()


@app.get('/health')
async def health():
    return {'ok': True}


@app.get('/api/check')
async def check():
    return {'ok': True, 'ffmpeg': bool(shutil.which('ffmpeg') and shutil.which('ffprobe'))}


@app.post('/api/parse')
async def parse(source: Source):
    if parse_lock.locked():
        raise HTTPException(429, '正在解析其他链接，请稍后重试')
    async with parse_lock:
        await validate(source)
        with tempfile.TemporaryDirectory(dir=ROOT) as folder:
            return await execute(source.model_dump(), Path(folder), {}, 50)


async def download(jid, selection, job):
    try:
        filename = await execute(selection.model_dump(), ROOT / jid, job, 1800)
        (ROOT / jid / '.ready').write_text(filename)
        job.update(stage='ready', filename=filename)
    except asyncio.CancelledError:
        job.update(stage='cancelled')
    except HTTPException as error:
        job.update(stage='failed', error=error.detail)
    except Exception:
        job.update(stage='failed', error='后端无法完成下载')
    finally:
        job['expires'] = time.time() + TTL
        if job['stage'] != 'ready':
            shutil.rmtree(ROOT / jid, ignore_errors=True)


@app.post('/api/jobs', status_code=202)
async def create(selection: Selection):
    await validate(selection)
    if any(not j['task'].done() for j in jobs.values()):
        raise HTTPException(429, '后端正在下载其他文件，请稍后重试')
    if len(jobs) >= 24 or shutil.disk_usage(ROOT).free < (int(os.getenv('CLIP_MAX_MB', '1024')) * 3 + 256) * 1024**2:
        raise HTTPException(507, '后端任务或空间不足，请稍后重试')
    jid = 'clip-' + secrets.token_hex(16)
    path = ROOT / jid
    path.mkdir()
    (path / '.clipharbor').touch()
    job = jobs[jid] = dict(stage='preparing')
    job['task'] = asyncio.create_task(download(jid, selection, job))
    return {'id': jid}


def lookup(jid):
    if jid not in jobs:
        raise HTTPException(404, '任务已过期或服务已重启')
    return jobs[jid]


@app.get('/api/jobs/{jid}')
async def status(jid: str):
    return {k: v for k, v in lookup(jid).items() if k != 'task'}


@app.delete('/api/jobs/{jid}')
async def cancel(jid: str):
    job = lookup(jid)
    job['task'].cancel()
    await asyncio.gather(job['task'], return_exceptions=True)
    jobs.pop(jid, None)
    shutil.rmtree(ROOT / jid, ignore_errors=True)
    return {'ok': True}


@app.post('/api/jobs/{jid}/ticket')
async def issue(jid: str):
    job = lookup(jid)
    if job['stage'] != 'ready':
        raise HTTPException(409, '文件尚未就绪')
    ticket = secrets.token_urlsafe(32)
    tickets[ticket] = (jid, time.time() + 300)
    return {'path': '/file/' + ticket}


@app.get('/file/{ticket}')
async def file(ticket: str):
    jid, expiry = tickets.get(ticket, ('', 0))
    if expiry <= time.time():
        raise HTTPException(404)
    job = lookup(jid)
    return FileResponse(ROOT / jid / job['filename'], filename=job['filename'],
                        media_type='application/octet-stream')
