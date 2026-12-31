"""Isolated yt-dlp job. Communication uses one JSON line per event."""
import ipaddress
import json
import os
from pathlib import Path
import socket
import sys
import time
from urllib.parse import urlsplit

import yt_dlp

MEDIA = {'mp4', 'm4a', 'webm', 'mkv', 'mov', 'mp3', 'ogg', 'opus', 'flac', 'wav', 'aac', 'm4v'}
PROTOCOLS = {'http', 'https', 'm3u8_native', 'http_dash_segments'}


def public_ip(value):
    addr = ipaddress.ip_address(value)
    if isinstance(addr, ipaddress.IPv6Address):
        addr = addr.ipv4_mapped or addr
    return addr.is_global and not (addr.is_multicast or addr.is_reserved or addr.is_loopback)


def safe_url(value):
    try:
        p = urlsplit(value)
        return bool(p.scheme in ('http', 'https') and p.hostname and p.username is None
                    and p.port in (None, 80, 443) and '\\' not in value
                    and not any(ord(c) < 33 for c in value))
    except (TypeError, ValueError, AttributeError):
        return False


def guard(event, args):
    # Check the actual numeric destination on each Python connection, including redirects.
    if event == 'socket.connect':
        sock, address = args
        if (sock.family not in (socket.AF_INET, socket.AF_INET6)
                or address[1] not in (80, 443) or not public_ip(address[0])):
            raise PermissionError('Only public web endpoints are allowed')


def usable(f):
    return (f.get('protocol') in PROTOCOLS and not f.get('has_drm')
            and f.get('ext') in MEDIA and safe_url(f.get('url')))


def stream_size(parts):
    sizes = [p.get('filesize') or p.get('filesize_approx') for p in parts]
    return sum(sizes) if all(sizes) else None


def same_profile(a, b):
    # Do not advertise savings achieved by removing audio, HDR or frames.
    x, y = a[0], b[0]
    if not (x.get('width') and x.get('height') and x.get('fps')):
        return False
    return (all(x.get(k) == y.get(k) for k in ('width', 'height', 'fps', 'dynamic_range'))
            and (a[-1].get('acodec') == 'none') == (b[-1].get('acodec') == 'none')
            and a[-1].get('language') == b[-1].get('language')
            and a[-1].get('audio_channels') == b[-1].get('audio_channels'))


def candidates(info):
    # yt-dlp provides formats from lowest to highest preference.
    formats = [f for f in info.get('formats', []) if usable(f)]
    audio = [f for f in formats if f.get('vcodec') == 'none' and f.get('acodec') != 'none']
    choices = {}
    for f in reversed(formats):
        if f.get('vcodec') == 'none':
            continue
        height = int(f.get('height') or 0)
        key = str(height) if height else 'source'
        parts = [f]
        if f.get('acodec') == 'none' and audio:
            preferred = 'm4a' if f['ext'] == 'mp4' else 'webm'
            parts.append(next((a for a in reversed(audio) if a['ext'] == preferred), audio[-1]))
        if key not in choices:
            choices[key] = parts
        elif same_profile(choices[key], parts):
            smaller = key + '-small'
            previous = stream_size(choices.get(smaller, choices[key]))
            if previous and (stream_size(parts) or previous) < previous:
                choices[smaller] = parts
    if audio:
        choices['audio'] = [audio[-1]]
    return choices


def container(parts):
    if len(parts) == 1:
        return parts[0]['ext']
    pair = tuple(p['ext'] for p in parts)
    return {('mp4', 'm4a'): 'mp4', ('webm', 'webm'): 'webm'}.get(pair, 'mkv')


def direct_url(parts):
    f = parts[0]
    headers = {k.lower() for k in (f.get('http_headers') or {})}
    if (len(parts) == 1 and f['protocol'] == 'https' and f['url'].startswith('https://')
            and not f.get('fragments') and not f.get('cookies')
            and not headers.intersection({'authorization', 'cookie', 'referer', 'origin'})):
        return f['url']
    return None


def describe(info):
    rows = []
    for key, parts in candidates(info).items():
        rows.append(dict(key=key, ext=container(parts), fps=parts[0].get('fps'),
                         codec=parts[0].get('vcodec'), size=stream_size(parts),
                         direct=direct_url(parts)))
    if not rows:
        raise ValueError('unsupported')
    thumb = info.get('thumbnail')
    return dict(title=str(info.get('title') or 'video')[:300], duration=info.get('duration'),
                site=info.get('extractor_key'), formats=rows,
                thumbnail=thumb if safe_url(thumb) and thumb.startswith('https://') else None)


def select_format(key):
    def select(ctx):
        parts = candidates(ctx).get(key)
        if not parts:
            return
        if len(parts) == 1:
            yield parts[0]
        else:
            yield dict(format_id='+'.join(p['format_id'] for p in parts),
                       ext=container(parts), requested_formats=parts,
                       protocol='+'.join(p['protocol'] for p in parts))
    return select


def emit(**fields):
    print(json.dumps(fields, ensure_ascii=True, allow_nan=False), flush=True)


def run(data):
    last = 0
    downloading = 'key' in data
    limit = int(os.getenv('CLIP_MAX_MB', '1024')) * 1024**2

    def progress(msg):
        nonlocal last
        done = msg.get('downloaded_bytes') or 0
        total = msg.get('total_bytes') or msg.get('total_bytes_estimate')
        if max(done, total or 0) > limit:
            raise ValueError('too large')
        if time.monotonic() - last >= 0.6 or msg.get('status') == 'finished':
            emit(stage='downloading', received=done, total=total, speed=msg.get('speed'))
            last = time.monotonic()

    def check(info, *, incomplete=False):
        if info.get('is_live') or info.get('live_status') in ('is_live', 'is_upcoming'):
            return 'live stream'

    opts = dict(quiet=True, no_warnings=True, noprogress=True, noplaylist=True,
                playlist_items='1', socket_timeout=12, retries=2, fragment_retries=2,
                extractor_retries=1, proxy='', cachedir=False, match_filter=check,
                hls_prefer_native=True, skip_unavailable_fragments=False,
                outtmpl='media.%(ext)s', fixup='never', max_filesize=limit,
                progress_hooks=[progress], postprocessor_hooks=[lambda _: emit(stage='merging')])
    if downloading:
        opts['format'] = select_format(data['key'])
    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(data['url'], download=downloading)
    if info and 'entries' in info:
        info = next(iter(info['entries']), None)
    if not info or info.get('is_live'):
        raise ValueError('unsupported')
    if not downloading:
        emit(result=describe(info))
        return
    files = [p for p in Path.cwd().glob('media.*') if p.suffix[1:] in MEDIA and p.name.count('.') == 1]
    if len(files) != 1 or not 0 < files[0].stat().st_size <= limit:
        raise ValueError('invalid result')
    emit(result=files[0].name)


if __name__ == '__main__':
    sys.addaudithook(guard)
    try:
        run(json.loads(sys.stdin.buffer.readline()))
    except Exception as exc:
        reason = str(exc).lower()
        message = '解析或下载失败，请确认链接有效、公开，且节点可访问'
        if 'too large' in reason:
            message = '文件超过后端容量限制'
        elif any(s in reason for s in ('login', 'sign in', 'cookies', 'bot')):
            message = '站点要求登录或验证，当前节点无法获取此资源'
        elif 'unsupported' in reason:
            message = '暂不支持此链接、直播或媒体格式'
        emit(error=message)
        sys.exit(1)
