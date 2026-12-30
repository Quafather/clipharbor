"""Start the loopback-only backend and generate a private browser import file."""
import json
import os
from pathlib import Path
import secrets

import uvicorn


def main():
    folder = Path.home() / '.clipharbor'
    folder.mkdir(exist_ok=True, mode=0o700)
    path = folder / 'local.json'
    endpoint = 'http://127.0.0.1:8765'
    if not path.exists():
        config = dict(endpoint=endpoint, token=secrets.token_urlsafe(36))
        with open(path, 'x', encoding='utf-8', opener=lambda name, flags: os.open(name, flags, 0o600)) as fp:
            json.dump(config, fp, indent=2)
    settings = json.loads(path.read_text('utf-8'))
    if settings.get('endpoint') != endpoint:
        raise ValueError('Unexpected endpoint in local.json')
    os.environ.update(CLIP_TOKEN=settings['token'], CLIP_DATA=str(folder / 'media'))
    print(f'Import this private file in ClipHarbor: {path}')
    uvicorn.run('backend.app:app', host='127.0.0.1', port=8765, access_log=False, proxy_headers=False)


if __name__ == '__main__':
    main()
