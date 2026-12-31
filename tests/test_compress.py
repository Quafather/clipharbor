import shutil
import subprocess

import pytest

from local_tools import compress as codec


def test_quality_rejection_and_original_preserved(tmp_path, monkeypatch):
    source = tmp_path / 'original.mp4'
    source.write_bytes(b'original')
    original = source.read_bytes()
    monkeypatch.setattr(codec, 'encode', lambda *args: (source, 'keep'))
    result, note = codec.compress(source, 'balanced')
    assert (result, note) == (source, 'keep')
    assert source.read_bytes() == original

    def encode(src, directory, setting, progress):
        output = directory / 'compact.mp4'
        output.write_bytes(b'ok')
        return output, 'done'

    monkeypatch.setattr(codec, 'encode', encode)
    result, _ = codec.compress(source, 'balanced')
    assert result.read_bytes() == b'ok' and source.read_bytes() == original
    result.write_bytes(b'previous')
    assert codec.compress(source, 'balanced')[0] == source
    assert result.read_bytes() == b'previous'


def test_frame_change_rejected():
    v = dict(codec_name='h264', width=1920, height=1080, pix_fmt='yuv420p',
             nb_read_packets='240', avg_frame_rate='30000/1001')
    reference = v, [], 8.008
    converted = dict(v, codec_name='hevc')
    assert codec.compatible(reference, (converted, [], 8.008))
    for change in [dict(height=720), dict(nb_read_packets='239'), dict(avg_frame_rate='24/1')]:
        assert not codec.compatible(reference, (dict(converted, **change), [], 8.008))


@pytest.mark.skipif(not shutil.which('ffmpeg') or not shutil.which('ffprobe'), reason='needs FFmpeg')
def test_real_encode_and_quality_gate(tmp_path, monkeypatch):
    if (b'libvmaf' not in subprocess.check_output(['ffmpeg', '-hide_banner', '-filters'])
            or b'libx265' not in subprocess.check_output(['ffmpeg', '-hide_banner', '-encoders'])):
        pytest.skip('requires libvmaf and libx265')
    source = tmp_path / 'example.mp4'
    subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-f', 'lavfi', '-i',
                    'testsrc2=size=640x360:rate=30000/1001', '-f', 'lavfi', '-i', 'anullsrc',
                    '-t', '2', '-c:v', 'libx264', '-crf', '10', '-c:a', 'aac', str(source)], check=True)
    output, note = codec.compress(source, 'quality')
    assert output != source and output.stat().st_size < source.stat().st_size, note
    assert codec.compatible(codec.probe(source), codec.probe(output))
    monkeypatch.setattr(codec, 'vmaf_score', lambda *_: 40)
    result, note = codec.compress(source, 'balanced')
    assert result == source and '未达标' in note
