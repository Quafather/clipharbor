import asyncio
import socket
import pytest
from fastapi.testclient import TestClient
from backend import app, worker


def stream(key, ext, video, audio, **extra):
    return dict(format_id=key, ext=ext, vcodec=video, acodec=audio, protocol='https',
                url='https://example.org/' + key, filesize=100, **extra)


def test_adaptive_video():
    v = stream('v', 'mp4', 'h264', 'none', height=1080)
    a = stream('a', 'm4a', 'none', 'aac')
    info = {'formats': [a, v]}
    row, audio = worker.describe(info)['formats']
    assert row['direct'] is None and row['size'] == 200
    assert row['primary']['url'] == v['url'] and row['audioId'] == 'a'
    assert worker.describe(info)['audioTracks'][0]['url'] == a['url']
    assert list(worker.select_format('1080', 'a')(info)) == [a]
    assert list(worker.select_format('1080', 'v')(info)) == [v]
    assert list(worker.select_format('1080', 'missing')(info)) == []
    assert audio['key'] == 'audio'
    assert next(worker.select_format('1080')(info))['requested_formats'] == [v, a]
    assert not list(worker.select_format('720')(info))


def test_small_source_requires_same_video_profile():
    original = stream('main', 'mp4', 'avc1', 'aac', width=1920, height=1080, fps=60)
    small = dict(original, format_id='efficient', filesize=78, vcodec='av01')
    others = [dict(small, filesize=50, **change) for change in
              ({'fps': 30}, {'width': 1440}, {'dynamic_range': 'HDR'}, {'acodec': 'none'})]
    info = {'formats': others + [small, original]}
    main, efficient = worker.describe(info)['formats']
    assert main['key'] == '1080'
    assert efficient['key'] == '1080-small' and efficient['size'] == 78
    assert next(worker.select_format('1080-small')(info)) == small


def test_direct_and_guard():
    v = stream('v', 'mp4', 'h264', 'aac')
    assert worker.direct_url([v]) == v['url']
    v['http_headers'] = {'Referer': 'https://example.org'}
    assert worker.direct_url([v]) is None
    assert worker.track(v)['headers'] == {'referer': 'https://example.org'}
    assert 'url' not in worker.track(dict(v, http_headers={'Cookie':'private'}))
    chunks = worker.track(dict(v, protocol='http_dash_segments',
                               fragments=[{'path': 'init'}, {'path':'media'}]))
    assert chunks['chunks'] == ['https://example.org/init', 'https://example.org/media']
    assert not worker.safe_url('file:///etc/passwd')
    assert not worker.safe_url('https://user@example.org/')
    assert not worker.safe_url('https://localhost:8000/')
    assert not worker.usable(dict(v, has_drm=True))
    with socket.socket() as s:
        with pytest.raises(PermissionError):
            worker.guard('socket.connect', (s, ('127.0.0.1', 80)))
    for addr in ['127.0.0.1', '169.254.169.254', '::ffff:127.0.0.1', '10.0.0.1', '::1', '224.0.0.1']:
        assert not worker.public_ip(addr)


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(app, 'TOKEN', 'x' * 40)
    monkeypatch.setattr(app, 'ROOT', tmp_path)
    with TestClient(app.app) as c:
        yield c


def test_auth_and_rejection(client):
    assert client.get('/health').is_success
    assert client.get('/api/check').status_code == 401
    client.headers['Authorization'] = 'Bearer ' + 'x' * 40
    assert client.get('/api/check').is_success
    for url in ('http://127.0.0.1/', 'http://169.254.169.254/', 'file:///x'):
        assert client.post('/api/parse', json=dict(url=url)).status_code == 400
    assert client.post('/api/jobs', json=dict(url='https://example.org', key='-x')).status_code == 422
    assert client.post('/api/jobs', json=dict(url='https://example.org', key='720',
                                              compression='balanced')).status_code == 422
    assert client.get('/file/missing').status_code == 404


def test_jobs(client, monkeypatch):
    async def execute(data, path, state, timeout):
        (path / 'media.mp4').write_bytes(b'sample')
        return 'media.mp4'

    async def validate(_):
        pass

    monkeypatch.setattr(app, 'execute', execute)
    monkeypatch.setattr(app, 'validate', validate)
    client.headers['Authorization'] = 'Bearer ' + 'x' * 40
    job = client.post('/api/jobs', json=dict(url='https://example.org', key='720')).json()
    path = '/api/jobs/' + job['id']
    assert client.get(path).json()['stage'] == 'ready'
    ticket = client.post(path + '/ticket', json={}).json()['path']
    client.headers.pop('Authorization')
    assert client.get(ticket).content == b'sample'
    client.headers['Authorization'] = 'Bearer ' + 'x' * 40
    assert client.delete(path).is_success
    assert client.get(ticket).status_code == 404


def test_cancel(client, monkeypatch):
    async def wait(*args):
        await asyncio.sleep(30)

    async def validate(_):
        pass

    monkeypatch.setattr(app, 'execute', wait)
    monkeypatch.setattr(app, 'validate', validate)
    client.headers['Authorization'] = 'Bearer ' + 'x' * 40
    data = dict(url='https://example.org', key='720')
    job = client.post('/api/jobs', json=data).json()
    assert client.post('/api/jobs', json=data).status_code == 429
    assert client.delete('/api/jobs/' + job['id']).is_success
