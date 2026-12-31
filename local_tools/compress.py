"""Optional HEVC encoding for ClipHarbor and existing local videos. No uploads."""
import argparse
from fractions import Fraction
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

# CRF, fraction of source video bitrate, minimum sampled mean VMAF.
QUALITY = {'quality': (22, 0.85, 93), 'balanced': (26, 0.70, 90)}
ORIGINAL = '已保留原片'


def probe(path):
    result = subprocess.check_output([
        'ffprobe', '-v', 'error', '-protocol_whitelist', 'file', '-count_packets',
        '-show_streams', '-show_format', '-of', 'json', str(path)
    ], stderr=subprocess.DEVNULL, timeout=120)
    info = json.loads(result)
    tracks = info['streams']
    videos = [t for t in tracks if t['codec_type'] == 'video']
    if len(videos) != 1 or any(t['codec_type'] not in ('audio', 'video') for t in tracks):
        raise ValueError('unsupported tracks')
    return videos[0], [t for t in tracks if t['codec_type'] == 'audio'], float(info['format']['duration'])


def compatible(before, after):
    src, sound, seconds = before
    out, audio, duration = after
    if out['codec_name'] != 'hevc' or abs(seconds - duration) > 0.05:
        return False
    if any(src[k] != out[k] for k in ('width', 'height', 'pix_fmt', 'nb_read_packets')):
        return False
    if abs(float(Fraction(src['avg_frame_rate']) - Fraction(out['avg_frame_rate']))) > 0.01:
        return False
    def signature(tracks):
        return [(t['codec_name'], t['channels'], t['sample_rate']) for t in tracks]
    return signature(sound) == signature(audio)


def vmaf_score(source, output):
    # Decode both inputs in presentation order. Subsample to limit CPU on small hosts.
    cmd = ['ffmpeg', '-nostdin', '-hide_banner', '-nostats', '-xerror']
    for path in (output, source):
        cmd += ['-protocol_whitelist', 'file', '-threads', '2', '-i', str(path)]
    filters = ('[0:v]settb=AVTB,setpts=PTS-STARTPTS[dist];'
               '[1:v]settb=AVTB,setpts=PTS-STARTPTS[ref];'
               '[dist][ref]libvmaf=n_threads=2:n_subsample=12')
    result = subprocess.run(cmd + ['-lavfi', filters, '-an', '-f', 'null', '-'],
                            stderr=subprocess.PIPE, check=True, timeout=3600)
    match = re.search(rb'VMAF score:\s*([0-9.]+)', result.stderr)
    if not match:
        raise ValueError('no quality score')
    return float(match[1])


def encode(source, target, setting, progress):
    """Write a candidate in a private directory. Keep the source on failure."""
    original = source.stat().st_size
    before = probe(source)
    video, audio, duration = before
    if (video.get('pix_fmt') not in ('yuv420p', 'yuv420p10le')
            or video.get('color_transfer') in ('smpte2084', 'arib-std-b67')
            or video.get('color_primaries') == 'bt2020'
            or video.get('field_order') not in (None, 'unknown', 'progressive')
            or video.get('side_data_list') or video['width'] * video['height'] > 2560 * 1440
            or duration <= 0):
        return source, '不支持该视频规格，' + ORIGINAL
    mp4 = all(a['codec_name'] in ('aac', 'mp3', 'alac', 'ac3', 'eac3') for a in audio)
    output = target / ('compact.mp4' if mp4 else 'compact.mkv')
    crf, fraction, minimum = QUALITY[setting]
    if b'libvmaf' not in subprocess.check_output(['ffmpeg', '-hide_banner', '-filters'],
                                                stderr=subprocess.STDOUT, timeout=15):
        return source, 'FFmpeg 缺少 libvmaf，' + ORIGINAL
    rate = int(video.get('bit_rate') or
               (original * 8 / duration - sum(int(a.get('bit_rate') or 128000) for a in audio)))
    cap = str(max(32000, int(rate * fraction)))
    cmd = [
        'ffmpeg', '-nostdin', '-v', 'error', '-xerror', '-n', '-progress', 'pipe:1',
        '-protocol_whitelist', 'file', '-threads', '2', '-noautorotate', '-i', str(source),
        '-map', '0:v:0', '-map', '0:a?', '-c:a', 'copy', '-c:v', 'libx265',
        '-preset', 'fast', '-crf', str(crf), '-maxrate', cap, '-bufsize', cap,
        '-pix_fmt', video['pix_fmt'],
        '-x265-params', 'pools=2:frame-threads=2:log-level=error',
        '-fps_mode', 'passthrough', '-enc_time_base:v', video['time_base'], '-fs', str(original)
    ]
    if mp4:
        cmd += ['-tag:v', 'hvc1', '-movflags', '+faststart']
    with subprocess.Popen(cmd + [str(output)], stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, text=True) as proc:
        try:
            for line in proc.stdout:
                name, _, value = line.strip().partition('=')
                if name == 'out_time_us' and value.isdecimal():
                    progress(min(99, int(int(value) / (10000 * duration))))
            if proc.wait():
                raise ValueError('encode failed')
        finally:
            if proc.poll() is None:
                proc.kill()
    if not 0 < output.stat().st_size < original:
        return source, '压缩后没有变小，' + ORIGINAL
    if not compatible(before, probe(output)):
        return source, '帧率、轨道或时长校验未通过，' + ORIGINAL
    progress(100)
    score = vmaf_score(source, output)
    if score < minimum:
        return source, f'抽样画质未达标（{score:.1f}），' + ORIGINAL
    return output, f'H.265 · 抽样 VMAF {score:.1f}'


def compress(source, setting, progress=lambda _: None):
    source = source.resolve(strict=True)
    with tempfile.TemporaryDirectory(dir=source.parent, prefix='.encoding-') as tmp:
        try:
            output, reason = encode(source, Path(tmp), setting, progress)
        except (OSError, ValueError, KeyError, TypeError, ZeroDivisionError, subprocess.SubprocessError):
            return source, '无法安全压缩，' + ORIGINAL
        if output == source:
            return source, reason
        dest = source.with_name(source.stem + '.hevc' + output.suffix)
        # Never overwrite a previous result or the input, including in local CLI mode.
        try:
            os.link(output, dest)
        except FileExistsError:
            return source, '目标文件已存在，' + ORIGINAL
        except OSError:
            return source, '无法保存压缩副本，' + ORIGINAL
        return dest, reason


def main():
    parser = argparse.ArgumentParser(description='本地压缩，保留原文件')
    parser.add_argument('file', type=Path, nargs='?')
    parser.add_argument('--mode', choices=QUALITY, default='quality')
    args = parser.parse_args()
    if args.file is None:
        from tkinter import Tk, filedialog
        root = Tk()
        root.withdraw()
        name = filedialog.askopenfilename(title='选择要压缩的视频（保留原文件）',
                                           filetypes=[('视频', '*.mp4 *.mkv *.webm *.mov *.m4v')])
        root.destroy()
        if not name:
            return
        args.file = Path(name)
    if not args.file.is_file():
        parser.error('找不到输入文件')
    size = args.file.stat().st_size
    out, note = compress(args.file, args.mode, lambda p: print(f'\r{p:3d}%', end='', flush=True))
    print(f'\n{note} · {size/1e6:.2f} MB → {out.stat().st_size/1e6:.2f} MB\n{out}')


if __name__ == '__main__':
    main()
