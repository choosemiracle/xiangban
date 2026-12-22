#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""香伴这一年 · 1080P MP4 影片与可打印 PDF 纪念册生成器

数据来源三选一：
  --bundle xiangban-video.zip   后台「下载视频工程包」得到的 ZIP
  --api https://<worker>        直接从 Worker API 拉取（需 --password 或 --cookie）
  --dir ./project               已解压的工程包目录

示例：
  python3 tools/export/export.py --bundle xiangban-video.zip --aspect 16:9 --interval 5 --bgm music.mp3 --out 香伴这一年.mp4
  python3 tools/export/export.py --api https://xiangban.example.workers.dev --password XXX --pdf 纪念册.pdf
"""

import argparse
import io
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.request
import zipfile
from pathlib import Path

try:
    from PIL import Image, ImageDraw, ImageFont, ImageOps
except ImportError:
    sys.exit("缺少 Pillow，请先执行：pip install -r tools/export/requirements.txt")

PAPER = (247, 245, 238)
INK = (44, 48, 39)
MUTED = (120, 123, 112)
SAGE = (64, 91, 56)
GOLD = (176, 139, 79)

FONT_CANDIDATES = [
    "/System/Library/Fonts/STHeiti Medium.ttc",
    "/System/Library/Fonts/STHeiti Light.ttc",
    "/System/Library/Fonts/PingFang.ttc",
    "/System/Library/Fonts/Supplemental/Songti.ttc",
    "/Library/Fonts/Songti.ttc",
    "/usr/share/fonts/opentype/noto/NotoSerifCJK-Regular.ttc",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
    "C:/Windows/Fonts/simsun.ttc",
    "C:/Windows/Fonts/msyh.ttc",
]


def find_font(explicit=None):
    paths = ([explicit] if explicit else []) + FONT_CANDIDATES + [os.environ.get("XIANGBAN_FONT", "")]
    for p in paths:
        if p and os.path.isfile(p):
            return p
    return None


def font(size, path=None):
    if path:
        return ImageFont.truetype(path, size)
    return ImageFont.load_default()


def wrap_text(draw, text, fnt, max_width):
    """按像素宽度折行，兼容中文无空格断行。"""
    lines, cur = [], ""
    for ch in text:
        if ch == "\n":
            lines.append(cur)
            cur = ""
            continue
        if draw.textlength(cur + ch, font=fnt) > max_width and cur:
            lines.append(cur)
            cur = ch
        else:
            cur += ch
    if cur:
        lines.append(cur)
    return lines


def draw_centered(draw, text, y, width, fnt, fill):
    bbox = draw.textbbox((0, 0), text, font=fnt)
    x = (width - (bbox[2] - bbox[0])) / 2 - bbox[0]
    draw.text((x, y), text, font=fnt, fill=fill)


def draw_tracked(draw, text, y, width, fnt, fill, tracking=0):
    total = sum(draw.textlength(c, font=fnt) + tracking for c in text) - tracking
    x = (width - total) / 2
    for c in text:
        draw.text((x, y), c, font=fnt, fill=fill)
        x += draw.textlength(c, font=fnt) + tracking


def make_slide(photo, meta, width, height, font_path, kind="photo", title="香伴这一年"):
    """按画幅合成一张不裁切、含留言与署名的 1080P 画面。"""
    img = Image.new("RGB", (width, height), PAPER)
    draw = ImageDraw.Draw(img)
    portrait = height > width
    pad = int(width * (0.075 if portrait else 0.055))

    if kind == "cover":
        f_brand = font(int(width * 0.018), font_path)
        f_title = font(int(width * 0.062), font_path)
        f_sub = font(int(width * 0.022), font_path)
        draw_tracked(draw, "香伴觉知空间", int(height * 0.36), width, f_brand, SAGE, tracking=int(width * 0.007))
        draw_tracked(draw, title, int(height * 0.43), width, f_title, INK, tracking=int(width * 0.012))
        draw.line([(width // 2 - int(width * 0.035), int(height * 0.545)),
                   (width // 2 + int(width * 0.035), int(height * 0.545))], fill=GOLD, width=max(1, width // 960))
        tagline = "一炷香、一幅字、一杯茶、一顿饭、一次围坐、一个欢笑的瞬间"
        # 长标语按可用宽度自动缩字号，横竖两种画幅都不越界
        sub_size = int(width * 0.022)
        f_sub = font(sub_size, font_path)
        while sub_size > 10 and sum(draw.textlength(c, font=f_sub) for c in tagline) > width * 0.88:
            sub_size = max(10, int(sub_size * 0.9))
            f_sub = font(sub_size, font_path)
        draw_tracked(draw, tagline, int(height * 0.585), width, f_sub, MUTED)
        return img

    if kind == "end":
        f_title = font(int(width * 0.042), font_path)
        f_sub = font(int(width * 0.018), font_path)
        draw_tracked(draw, "谢谢你，让这一年有迹可循", int(height * 0.44), width, f_title, SAGE, tracking=int(width * 0.006))
        draw_tracked(draw, "香伴觉知空间", int(height * 0.54), width, f_sub, MUTED, tracking=int(width * 0.006))
        return img

    # 照片区（保留完整画面，object-fit: contain）
    if portrait:
        top = int(height * 0.085)
        photo_h = int(height * 0.64)
        cap_y = int(height * 0.76)
        f_note = font(int(width * 0.038), font_path)
        f_by = font(int(width * 0.022), font_path)
        f_mark = font(int(width * 0.019), font_path)
    else:
        top = int(height * 0.07)
        photo_h = int(height * 0.60)
        cap_y = int(height * 0.72)
        f_note = font(int(width * 0.024), font_path)
        f_by = font(int(width * 0.014), font_path)
        f_mark = font(int(width * 0.013), font_path)

    draw_tracked(draw, title, int(height * 0.028), width, f_mark, SAGE, tracking=int(width * 0.004))
    box = (pad, top, width - pad, top + photo_h)
    try:
        fitted = ImageOps.contain(photo.convert("RGB"), (box[2] - box[0], box[3] - box[1]), Image.Resampling.LANCZOS)
    except Exception as exc:
        raise RuntimeError(f"无法解码照片 {meta.get('file', '')}：{exc}")
    px = box[0] + (box[2] - box[0] - fitted.width) // 2
    py = box[1] + (box[3] - box[1] - fitted.height) // 2
    # 柔和投影
    shadow = Image.new("RGBA", (fitted.width + 20, fitted.height + 20), (0, 0, 0, 0))
    ImageDraw.Draw(shadow).rectangle((10, 10, fitted.width + 10, fitted.height + 10), fill=(40, 38, 30, 28))
    shadow = shadow.filter(__import__("PIL.ImageFilter", fromlist=["GaussianBlur"]).GaussianBlur(8))
    img.paste(shadow, (px - 10, py - 10), shadow)
    img.paste(fitted, (px, py))

    note = (meta.get("note") or "").strip()
    if note:
        lines = wrap_text(draw, note, f_note, width - pad * 2)[:3]
        for i, line in enumerate(lines):
            draw_centered(draw, line, cap_y + i * int(width * (0.056 if portrait else 0.035)), width, f_note, INK)
        by_y = cap_y + len(lines) * int(width * (0.056 if portrait else 0.035)) + int(height * 0.018)
    else:
        by_y = cap_y + int(height * 0.02)

    by = " · ".join([str(meta.get("author") or meta.get("name") or "匿名"),
                     (meta.get("shotAt") or "")[:10]]).strip(" · ")
    draw_tracked(draw, by, by_y, width, f_by, MUTED, tracking=int(width * 0.003))
    return img


def load_bundle(path, workdir):
    with zipfile.ZipFile(path) as z:
        z.extractall(workdir)
    manifest = Path(workdir) / "manifest.json"
    if not manifest.exists():
        sys.exit("工程包缺少 manifest.json，请从后台「下载视频工程包」重新下载")
    data = json.loads(manifest.read_text("utf-8"))
    for m in data["photos"]:
        m["_path"] = Path(workdir) / m["file"]
    return data


def load_dir(path):
    manifest = Path(path) / "manifest.json"
    if not manifest.exists():
        sys.exit("目录缺少 manifest.json")
    data = json.loads(manifest.read_text("utf-8"))
    for m in data["photos"]:
        m["_path"] = Path(path) / m["file"]
    return data


def load_api(api, password, cookie, workdir):
    base = api.rstrip("/")
    opener = urllib.request.build_opener()
    headers = {}
    if cookie:
        headers["Cookie"] = cookie
    elif password:
        body = json.dumps({"password": password}).encode("utf-8")
        req = urllib.request.Request(base + "/api/login", data=body,
                                     headers={"Content-Type": "application/json"}, method="POST")
        with opener.open(req) as resp:
            set_cookie = resp.headers.get("Set-Cookie") or ""
            headers["Cookie"] = set_cookie.split(";")[0]
    if not headers.get("Cookie"):
        sys.exit("请提供 --password 或 --cookie 以登录管理员账号")
    with opener.open(urllib.request.Request(base + "/api/manifest?scope=approved", headers=headers)) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    photos_dir = Path(workdir) / "photos"
    photos_dir.mkdir(parents=True, exist_ok=True)
    for i, m in enumerate(data["photos"]):
        url = base + m["url"]
        filename = (m.get("file") or m.get("url") or m["key"]).split("/")[-1]
        dest = photos_dir / filename
        with opener.open(urllib.request.Request(url, headers=headers)) as resp:
            dest.write_bytes(resp.read())
        m["file"] = "photos/" + dest.name
        m["_path"] = dest
        print(f"  下载照片 {i + 1}/{len(data['photos'])}: {dest.name}", flush=True)
    return data


def run(cmd):
    subprocess.run(cmd, check=True)


def make_video(slides, out, aspect, interval, transition, bgm, font_path, fps=25, title="香伴这一年"):
    if not shutil.which("ffmpeg"):
        sys.exit("未找到 ffmpeg，请先安装并加入 PATH")
    w, h = (1920, 1080) if aspect == "16:9" else (1080, 1920)
    fade = 0.8 if transition == "fade" else 0.0
    frames = max(2, int(round((interval + fade) * fps)))
    cmd = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y"]
    for s in slides:
        cmd += ["-loop", "1", "-framerate", str(fps), "-t", f"{interval + fade:.3f}", "-i", str(s)]
    audio_idx = len(slides)
    if bgm:
        cmd += ["-i", str(bgm)]

    filters = []
    for i in range(len(slides)):
        # 极缓慢推拉，克制不炫技；最后一帧选择保留等比构图
        filters.append(
            f"[{i}:v]scale={w}:{h}:force_original_aspect_ratio=decrease,"
            f"pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:color={PAPER[0]:02x}{PAPER[1]:02x}{PAPER[2]:02x},"
            f"zoompan=z='min(1+0.00028*on,1.045)':d={frames}:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':"
            f"s={w}x{h}:fps={fps},trim=duration={interval + fade:.3f},setpts=PTS-STARTPTS,format=yuv420p[v{i}]"
        )
    if fade > 0 and len(slides) > 1:
        prev = "v0"
        for i in range(1, len(slides)):
            label = f"x{i}"
            offset = i * interval
            filters.append(f"[{prev}][v{i}]xfade=transition=fade:duration={fade}:offset={offset:.3f}[{label}]")
            prev = label
        final_v = prev
    else:
        # 无转场：直接顺序拼接
        concat = "".join(f"[v{i}]" for i in range(len(slides)))
        filters.append(f"{concat}concat=n={len(slides)}:v=1:a=0[vout]")
        final_v = "vout"

    total = len(slides) * interval
    if bgm:
        filters.append(
            f"[{audio_idx}:a]atrim=0:{total:.3f},asetpts=PTS-STARTPTS,"
            f"afade=t=in:st=0:d=1.5,afade=t=out:st={max(0, total - 2):.3f}:d=2[aout]"
        )
    cmd += ["-filter_complex", ";".join(filters), "-map", f"[{final_v}]"]
    if bgm:
        cmd += ["-map", "[aout]"]
    cmd += ["-t", f"{total:.3f}", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20",
            "-pix_fmt", "yuv420p", "-movflags", "+faststart"]
    if bgm:
        cmd += ["-c:a", "aac", "-b:a", "192k"]
    cmd.append(str(out))
    print("正在用 FFmpeg 合成 1080P 影片…", flush=True)
    run(cmd)


def make_pdf(photos, out, font_path, title="香伴这一年"):
    """A4 150 DPI 可打印图文纪念册（Pillow 原生多页 PDF，中文字体由系统提供）。"""
    pw, ph = 1240, 1754
    pages = []
    cover = make_slide(None, {}, pw, ph, font_path, "cover", title)
    pages.append(cover)
    for meta in photos:
        try:
            with Image.open(meta["_path"]) as im:
                photo = im.copy()
        except Exception as exc:
            print(f"  跳过无法解码的照片 {meta.get('file')}: {exc}")
            continue
        pages.append(make_slide(photo, meta, pw, ph, font_path, "photo", title))
    pages.append(make_slide(None, {}, pw, ph, font_path, "end", title))
    pages[0].save(out, "PDF", resolution=150.0, save_all=True, append_images=pages[1:])
    print(f"纪念册已生成：{out}（{len(pages)} 页）")


def main():
    ap = argparse.ArgumentParser(description="香伴这一年 · MP4 影片与 PDF 纪念册导出")
    src = ap.add_mutually_exclusive_group(required=True)
    src.add_argument("--bundle", help="后台下载的 xiangban-video.zip")
    src.add_argument("--api", help="Worker API 地址，直接从 R2 拉取已通过照片")
    src.add_argument("--dir", help="已解压的工程包目录")
    ap.add_argument("--password", help="管理员密码（配合 --api）")
    ap.add_argument("--cookie", help="管理员会话 Cookie（配合 --api）")
    ap.add_argument("--aspect", default="16:9", choices=["16:9", "9:16", "169", "916"])
    ap.add_argument("--interval", type=float, default=5.0, help="每张照片停留秒数（默认 5）")
    ap.add_argument("--transition", default="fade", choices=["fade", "none"])
    ap.add_argument("--bgm", help="背景音乐文件路径（MP3/M4A/WAV）")
    ap.add_argument("--font", help="中文字体文件路径（可选，自动探测）")
    ap.add_argument("--title", default="香伴这一年")
    ap.add_argument("--out", default="香伴这一年.mp4")
    ap.add_argument("--pdf", help="同时生成可打印 PDF 纪念册，指定输出路径")
    ap.add_argument("--workdir", help="临时目录（默认系统临时目录）")
    args = ap.parse_args()

    aspect = "16:9" if args.aspect in ("16:9", "169") else "9:16"
    font_path = find_font(args.font)
    print("字体：" + (font_path or "系统默认（可能不支持中文）"))

    workdir = Path(tempfile.mkdtemp(prefix="xiangban-", dir=args.workdir))
    try:
        if args.bundle:
            data = load_bundle(args.bundle, workdir / "bundle")
        elif args.dir:
            data = load_dir(args.dir)
        else:
            data = load_api(args.api, args.password, args.cookie, workdir / "api")
        photos = data.get("photos", [])
        if not photos:
            sys.exit("没有可导出的照片")
        title = data.get("title") or args.title
        print(f"共 {len(photos)} 张照片，画幅 {aspect}，每张 {args.interval} 秒")

        bgm = args.bgm
        if not bgm and args.bundle:
            for f in (Path(workdir) / "bundle").glob("*.mp3"):
                bgm = str(f)
                break

        slides_dir = workdir / "slides"
        slides_dir.mkdir(exist_ok=True)
        w, h = (1920, 1080) if aspect == "16:9" else (1080, 1920)
        slide_files = []
        slide_files.append(slides_dir / "000-cover.jpg")
        make_slide(None, {}, w, h, font_path, "cover", title).save(slide_files[-1], quality=94)
        for i, meta in enumerate(photos, 1):
            try:
                with Image.open(meta["_path"]) as im:
                    photo = im.copy()
            except Exception as exc:
                print(f"  跳过无法解码的照片 {meta.get('file')}: {exc}")
                continue
            p = slides_dir / f"{i:03d}.jpg"
            make_slide(photo, meta, w, h, font_path, "photo", title).save(p, quality=94)
            slide_files.append(p)
        slide_files.append(slides_dir / "999-end.jpg")
        make_slide(None, {}, w, h, font_path, "end", title).save(slide_files[-1], quality=94)

        make_video(slide_files, args.out, aspect, args.interval, args.transition, bgm, font_path, title=title)
        print(f"视频已生成：{args.out}")
        if args.pdf:
            make_pdf(photos, args.pdf, font_path, title)
    finally:
        if not os.environ.get("XIANGBAN_KEEP_TEMP"):
            shutil.rmtree(workdir, ignore_errors=True)
        else:
            print("临时目录保留在：" + str(workdir))


if __name__ == "__main__":
    main()
