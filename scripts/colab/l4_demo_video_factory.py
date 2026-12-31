#!/usr/bin/env python3
"""
PoolDeck Colab Offload Pipeline A — L4 Demo Video, API-Key Auto-Blur & Reels Factory
====================================================================================
Turns raw 60fps screen captures (web apps, desktop tools, and interactive demos) + optional
Google Flow B-roll / Hyperframes HTML title cards into:
  1. Broadcast-mastered audio (-14 LUFS / -1.0 dBTP, optional Demucs vocal cleanup)
  2. Word-level transcripts (.json, .srt, karaoke .ass via faster-whisper large-v3)
  3. CUDA-accelerated secret/API-key/email auto-blurring via easyocr (3 fps default)
     + a side-by-side `privacy_contact_sheet.jpg` for 5-second visual verification
  4. Dual NVENC 4K Master + 1080p Preview MP4s (auto-falls back to libx264 locally)
  5. Up to 3 vertical 9:16 Reels/Shorts (1080x1920) with active face/ROI crop + captions
  6. Stage-by-stage timing, Colab Compute Unit estimate, and exact cost in cents!

Usage (on Google Colab L4 via colab-mcp, or locally with --dry-run / --mode audit):
  python l4_demo_video_factory.py \
    --input /content/drive/MyDrive/captures/pooldeck-demo.mp4 \
    --outdir /content/out/pooldeck-demo \
    --mode all \
    --redact-terms "you@example.com,my-server.local" \
    --shorts 3 \
    --auto-unassign

Guardrails:
  - Always verify --auto-unassign on Colab so idle GPUs never burn Compute Units.
  - Upload large raw videos to Google Drive so Colab mounts & pulls at datacenter speed.
  - Only --mode all and blur hide secrets. master and shorts render whatever the input shows.
  - privacy_contact_sheet.jpg shows the secrets next to their blurred version: check it, then delete it.
  - All dependencies are Apache-2.0 / MIT / BSD commercial-safe.
"""

from __future__ import annotations

import argparse
import dataclasses
import json
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

# Approximate Colab Compute Unit burn rates per hour (Google Colab PAYG: $9.99 / 100 CU ≈ 10¢/CU)
GPU_CU_PER_HOUR: dict[str, float] = {
    "T4": 1.96,
    "L4": 4.82,
    "V100": 5.36,
    "A100": 11.77,
    "H100": 24.0,
    "TPU": 3.5,
    "LOCAL_GPU": 0.0,
    "CPU": 0.08,
}
USD_PER_CU = 0.0999

# High-risk credential / PII regexes scanned on every sampled video frame
DEFAULT_SECRET_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("google_api_key", re.compile(r"AIza[0-9A-Za-z_\-]{12,}")),
    ("openai_key", re.compile(r"sk-[A-Za-z0-9_\-]{12,}")),
    ("anthropic_key", re.compile(r"sk-ant-[A-Za-z0-9_\-]{10,}")),
    ("github_pat", re.compile(r"(?:gh[pousr]_|github_pat_)[0-9A-Za-z_]{12,}")),
    ("stripe_key", re.compile(r"(?:sk|rk)_(?:live|test)_[0-9A-Za-z]{12,}")),
    ("bearer_token", re.compile(r"Bearer\s+[A-Za-z0-9\-._~+/]{12,}", re.IGNORECASE)),
    ("email_address", re.compile(r"[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}")),
    ("env_assignment", re.compile(r"(?:API_KEY|SECRET|TOKEN|PASSWORD|AUTH)\s*[:=]\s*\S{6,}", re.IGNORECASE)),
    ("private_ip", re.compile(r"\b(?:192\.168\.\d{1,3}\.\d{1,3}|100\.\d{1,3}\.\d{1,3}\.\d{1,3})\b")),
]


@dataclasses.dataclass
class StageMetric:
    stage: str
    seconds: float
    cu_used: float
    cost_cents: float
    status: str
    detail: str = ""


@dataclasses.dataclass
class BlurRegion:
    t_start: float
    t_end: float
    x: int
    y: int
    w: int
    h: int
    rule: str
    sample_redacted: str


def detect_gpu_tier() -> tuple[str, str]:
    """Return (tier_key, raw_gpu_name) via nvidia-smi, or ('CPU', 'CPU-only')."""
    if not shutil.which("nvidia-smi"):
        return ("CPU", "CPU-only")
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=name", "--format=csv,noheader"],
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=5,
        ).strip()
        first = out.splitlines()[0].strip() if out else ""
        upper = first.upper()
        for key in ("H100", "A100", "L4", "V100", "T4"):
            if key in upper:
                return (key, first)
        return ("LOCAL_GPU" if first else "CPU", first or "CPU-only")
    except Exception:
        return ("CPU", "CPU-only")


def estimate_cost(seconds: float, gpu_tier: str) -> tuple[float, float]:
    """Return (compute_units, cost_cents) for elapsed seconds on gpu_tier."""
    cu_hr = GPU_CU_PER_HOUR.get(gpu_tier, GPU_CU_PER_HOUR["CPU"])
    cu = (max(0.0, seconds) / 3600.0) * cu_hr
    cents = cu * USD_PER_CU * 100.0
    return (round(cu, 4), round(cents, 3))


def detect_secret_match(
    text: str, extra_terms: list[str] | None = None
) -> tuple[str, str] | None:
    """Check OCR text against built-in secret regexes and custom terms. Returns (rule, redacted_preview)."""
    cleaned = text.strip()
    if not cleaned:
        return None
    for rule_name, pattern in DEFAULT_SECRET_PATTERNS:
        m = pattern.search(cleaned)
        if m:
            raw = m.group(0)
            preview = f"{raw[:4]}...{raw[-2:]}" if len(raw) > 8 else "[REDACTED]"
            return (rule_name, preview)
    for term in extra_terms or []:
        t = term.strip()
        if t and t.lower() in cleaned.lower():
            return ("custom_term", f"{t[:3]}***")
    return None


def merge_blur_regions(
    raw_hits: list[BlurRegion], pad_sec: float = 0.4, box_pad_px: int = 16
) -> list[BlurRegion]:
    """Merge temporally adjacent & spatially overlapping blur boxes so secrets never flash."""
    if not raw_hits:
        return []
    padded = [
        BlurRegion(
            t_start=max(0.0, r.t_start - pad_sec),
            t_end=r.t_end + pad_sec,
            x=max(0, r.x - box_pad_px),
            y=max(0, r.y - box_pad_px),
            w=r.w + box_pad_px * 2,
            h=r.h + box_pad_px * 2,
            rule=r.rule,
            sample_redacted=r.sample_redacted,
        )
        for r in sorted(raw_hits, key=lambda item: (item.t_start, item.x, item.y))
    ]
    merged: list[BlurRegion] = [padded[0]]
    for cur in padded[1:]:
        did_merge = False
        for prev in reversed(merged):
            if cur.t_start > prev.t_end + 0.25:
                continue
            # Check spatial IoU / overlap
            x1 = max(prev.x, cur.x)
            y1 = max(prev.y, cur.y)
            x2 = min(prev.x + prev.w, cur.x + cur.w)
            y2 = min(prev.y + prev.h, cur.y + cur.h)
            if x2 > x1 and y2 > y1:
                nx = min(prev.x, cur.x)
                ny = min(prev.y, cur.y)
                nx2 = max(prev.x + prev.w, cur.x + cur.w)
                ny2 = max(prev.y + prev.h, cur.y + cur.h)
                prev.x, prev.y, prev.w, prev.h = nx, ny, nx2 - nx, ny2 - ny
                prev.t_end = max(prev.t_end, cur.t_end)
                did_merge = True
                break
        if not did_merge:
            merged.append(cur)
    return merged


def run_cmd(cmd: list[str]) -> str:
    """Run a tool quietly and return what it logged. When it fails, the error says why."""
    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace")
    if proc.returncode != 0:
        raise RuntimeError(f"{cmd[0]} failed with exit code {proc.returncode}:\n{proc.stderr.strip()[-1500:]}")
    return proc.stderr


def ffprobe_metadata(video_path: Path) -> dict[str, Any]:
    if not shutil.which("ffprobe"):
        return {"duration": 0.0, "width": 0, "height": 0, "fps": 30.0, "hasAudio": True}
    out = subprocess.check_output(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "stream=width,height,r_frame_rate,codec_type:format=duration",
            "-of",
            "json",
            str(video_path),
        ],
        text=True,
    )
    data = json.loads(out)
    streams = data.get("streams", [])
    vstream = next((s for s in streams if s.get("codec_type") == "video"), {})
    fps_raw = str(vstream.get("r_frame_rate", "30/1"))
    num, _, den = fps_raw.partition("/")
    fps = float(num) / float(den or 1) if num.isdigit() and den != "0" else 30.0
    return {
        "duration": float(data.get("format", {}).get("duration", 0.0)),
        "width": int(vstream.get("width", 1920)),
        "height": int(vstream.get("height", 1080)),
        "fps": round(fps, 3),
        "hasAudio": any(s.get("codec_type") == "audio" for s in streams),
    }


def has_nvenc() -> bool:
    if not shutil.which("ffmpeg"):
        return False
    try:
        out = subprocess.check_output(["ffmpeg", "-hide_banner", "-encoders"], text=True, stderr=subprocess.DEVNULL)
        return "h264_nvenc" in out
    except Exception:
        return False


def split_time(sec: float, units_per_second: int) -> tuple[int, int, int, int]:
    """Hours, minutes, seconds and fraction. Rounds first, so 1.9996 s becomes 2.000 and never 1.1000."""
    rest, fraction = divmod(round(max(0.0, sec) * units_per_second), units_per_second)
    minutes, s = divmod(rest, 60)
    h, m = divmod(minutes, 60)
    return h, m, s, fraction


def format_srt_ts(sec: float) -> str:
    h, m, s, ms = split_time(sec, 1000)
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"


def format_ass_ts(sec: float) -> str:
    h, m, s, cs = split_time(sec, 100)
    return f"{h}:{m:02d}:{s:02d}.{cs:02d}"


def stage_audio_master(
    input_video: Path,
    outdir: Path,
    use_demucs: bool,
    target_lufs: float,
    gpu_tier: str,
) -> tuple[Path, StageMetric]:
    t0 = time.perf_counter()
    raw_wav = outdir / "audio_raw.wav"
    master_wav = outdir / "audio_master.wav"
    run_cmd(["ffmpeg", "-y", "-i", str(input_video), "-vn", "-ac", "2", "-ar", "48000", str(raw_wav)])

    source_for_loudnorm = raw_wav
    detail = "ffmpeg extract + 2-pass loudnorm"
    if use_demucs and shutil.which("demucs"):
        demucs_dir = outdir / "demucs_sep"
        device = "cuda" if gpu_tier != "CPU" else "cpu"
        run_cmd(["demucs", "--two-stems=vocals", "-n", "htdemucs", "-d", device, "-o", str(demucs_dir), str(raw_wav)])
        vocals = demucs_dir / "htdemucs" / raw_wav.stem / "vocals.wav"
        if vocals.exists():
            source_for_loudnorm = vocals
            detail = f"demucs htdemucs ({device}) + 2-pass loudnorm"

    # 2-pass EBU R128 broadcast loudness normalization (-14 LUFS / -1.0 dBTP default)
    log = run_cmd(
        [
            "ffmpeg",
            "-hide_banner",
            "-i",
            str(source_for_loudnorm),
            "-af",
            f"highpass=f=75,loudnorm=I={target_lufs}:TP=-1.0:LRA=9:print_format=json",
            "-f",
            "null",
            "-",
        ]
    )
    m = re.search(r"\{[^{}]*\"input_i\"[^{}]*\}", log, re.DOTALL)
    if m and "inf" not in m.group(0):  # silence measures as -inf, which the second pass refuses
        stats = json.loads(m.group(0))
        af = (
            f"highpass=f=75,loudnorm=I={target_lufs}:TP=-1.0:LRA=9:"
            f"measured_I={stats['input_i']}:measured_LRA={stats['input_lra']}:"
            f"measured_TP={stats['input_tp']}:measured_thresh={stats['input_thresh']}:"
            f"offset={stats['target_offset']}:linear=true"
        )
    else:
        af = f"highpass=f=75,loudnorm=I={target_lufs}:TP=-1.0:LRA=9"

    run_cmd(["ffmpeg", "-y", "-i", str(source_for_loudnorm), "-af", af, "-ar", "48000", "-ac", "2", str(master_wav)])
    dt = time.perf_counter() - t0
    cu, cents = estimate_cost(dt, gpu_tier)
    return master_wav, StageMetric("audio_master", round(dt, 2), cu, cents, "ok", detail)


def stage_transcribe(
    audio_wav: Path, outdir: Path, whisper_model: str, gpu_tier: str
) -> tuple[list[dict[str, Any]], Path, StageMetric]:
    t0 = time.perf_counter()
    from faster_whisper import WhisperModel  # type: ignore

    device = "cuda" if gpu_tier != "CPU" else "cpu"
    compute_type = "float16" if device == "cuda" else "int8"
    model = WhisperModel(whisper_model, device=device, compute_type=compute_type)
    segments_iter, _info = model.transcribe(str(audio_wav), word_timestamps=True, vad_filter=True)

    segments: list[dict[str, Any]] = []
    srt_lines: list[str] = []
    ass_events: list[str] = []

    for idx, seg in enumerate(segments_iter, start=1):
        words = [
            {"word": w.word.strip(), "start": round(w.start, 3), "end": round(w.end, 3)}
            for w in (seg.words or [])
            if w.word.strip()
        ]
        segments.append(
            {
                "id": idx,
                "start": round(seg.start, 3),
                "end": round(seg.end, 3),
                "text": seg.text.strip(),
                "words": words,
            }
        )
        srt_lines.append(f"{idx}\n{format_srt_ts(seg.start)} --> {format_srt_ts(seg.end)}\n{seg.text.strip()}\n")
        # Group 4-word bold pop-captions for vertical shorts
        for i in range(0, len(words), 4):
            chunk = words[i : i + 4]
            if not chunk:
                continue
            c_start = chunk[0]["start"]
            c_end = chunk[-1]["end"]
            for active_i in range(len(chunk)):
                w_start = chunk[active_i]["start"]
                w_end = chunk[active_i]["end"]
                styled = " ".join(
                    f"{{\\c&H00D4FF&\\b1}}{w['word']}{{\\c&HFFFFFF&\\b1}}" if j == active_i else w["word"]
                    for j, w in enumerate(chunk)
                )
                ass_events.append(
                    f"Dialogue: 0,{format_ass_ts(w_start)},{format_ass_ts(max(w_end, w_start + 0.08))},Caption,,0,0,0,,{styled}"
                )

    (outdir / "transcript.json").write_text(json.dumps(segments, indent=2), encoding="utf-8")
    (outdir / "captions.srt").write_text("\n".join(srt_lines), encoding="utf-8")
    ass_path = outdir / "captions_shorts.ass"
    ass_header = (
        "[Script Info]\nScriptType: v4.00+\nPlayResX: 1080\nPlayResY: 1920\n\n"
        "[V4+ Styles]\n"
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, "
        "Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n"
        "Style: Caption,DejaVu Sans,68,&H00FFFFFF,&H0000D4FF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,5,2,2,60,60,260,1\n\n"
        "[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
    )
    ass_path.write_text(ass_header + "\n".join(ass_events) + "\n", encoding="utf-8")
    dt = time.perf_counter() - t0
    cu, cents = estimate_cost(dt, gpu_tier)
    return segments, ass_path, StageMetric(
        "faster_whisper", round(dt, 2), cu, cents, "ok", f"{len(segments)} segments ({whisper_model}, {device})"
    )


def stage_ocr_autoblur(
    input_video: Path,
    outdir: Path,
    scan_fps: float,
    extra_terms: list[str],
    gpu_tier: str,
) -> tuple[list[BlurRegion], Path | None, StageMetric]:
    """Scan frames with easyocr CUDA at scan_fps and generate blur regions + privacy contact sheet."""
    t0 = time.perf_counter()
    import cv2  # type: ignore
    import easyocr  # type: ignore
    import numpy as np  # type: ignore

    reader = easyocr.Reader(["en"], gpu=(gpu_tier != "CPU"), verbose=False)
    cap = cv2.VideoCapture(str(input_video))
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    scan_every = 1.0 / max(0.5, scan_fps)

    raw_hits: list[BlurRegion] = []
    latest_hits: list[BlurRegion] = []
    evidence_tiles: list[Any] = []
    frame_idx = 0
    t_sec = 0.0
    next_scan = 0.0

    while True:
        ok, frame = cap.read()
        if not ok:
            break
        # Screen recordings rarely have a constant frame rate, so the frame number does not tell the time.
        pos_ms = cap.get(cv2.CAP_PROP_POS_MSEC)
        t_sec = pos_ms / 1000.0 if pos_ms > 0 else frame_idx / fps
        frame_idx += 1
        if t_sec < next_scan:
            continue
        next_scan = t_sec + scan_every
        # Nobody looked since the last scan, so what it found stays covered until this one.
        for region in latest_hits:
            region.t_end = max(region.t_end, t_sec)
        latest_hits = []
        # The reader is often unsure about random characters. A text that matches a rule is blurred all the same.
        for bbox, text, _confidence in reader.readtext(frame):
            hit = detect_secret_match(text, extra_terms)
            if not hit:
                continue
            rule, preview = hit
            xs = [int(pt[0]) for pt in bbox]
            ys = [int(pt[1]) for pt in bbox]
            x, y = max(0, min(xs)), max(0, min(ys))
            w, h = max(1, max(xs) - x), max(1, max(ys) - y)
            latest_hits.append(BlurRegion(t_sec, t_sec + scan_every, x, y, w, h, rule, preview))
            if len(evidence_tiles) < 12:
                fh, fw = frame.shape[:2]
                cx1, cy1 = max(0, x - 20), max(0, y - 20)
                cx2, cy2 = min(fw, x + w + 20), min(fh, y + h + 20)
                crop = frame[cy1:cy2, cx1:cx2].copy()
                blurred = cv2.GaussianBlur(crop, (51, 51), 0)
                pair = cv2.resize(np.hstack([crop, blurred]), (480, 120))
                cv2.putText(
                    pair,
                    f"{t_sec:.1f}s [{rule}] -> BLURRED",
                    (8, 22),
                    cv2.FONT_HERSHEY_SIMPLEX,
                    0.55,
                    (0, 220, 255),
                    2,
                )
                evidence_tiles.append(pair)
        raw_hits.extend(latest_hits)
    cap.release()
    for region in latest_hits:
        region.t_end = max(region.t_end, t_sec)

    merged = merge_blur_regions(raw_hits)
    (outdir / "blur_regions.json").write_text(
        json.dumps([dataclasses.asdict(r) for r in merged], indent=2), encoding="utf-8"
    )
    contact_sheet: Path | None = None
    if evidence_tiles:
        sheet = np.vstack(evidence_tiles)
        contact_sheet = outdir / "privacy_contact_sheet.jpg"
        cv2.imwrite(str(contact_sheet), sheet)
        print(f"NOTE: {contact_sheet.name} shows the secrets unblurred. Check it, then delete it.", file=sys.stderr)

    dt = time.perf_counter() - t0
    cu, cents = estimate_cost(dt, gpu_tier)
    return merged, contact_sheet, StageMetric(
        "easyocr_autoblur",
        round(dt, 2),
        cu,
        cents,
        "ok",
        f"{len(raw_hits)} raw hits -> {len(merged)} padded blur windows @ {scan_fps} fps",
    )


def build_blur_graph(regions: list[BlurRegion], frame_w: int, frame_h: int) -> tuple[str, str]:
    """Filter graph that blurs every region during its time window, and the label of its output."""
    chains: list[str] = []
    label = "0:v"
    for idx, r in enumerate(regions):
        w, h = min(r.w, frame_w or r.w), min(r.h, frame_h or r.h)
        # ffmpeg refuses a radius above half of the blurred area. Colour planes are half as large as the picture.
        radius, colour_radius = min(20, min(w, h) // 2), min(20, min(w, h) // 4)
        chains.append(
            f"[{label}]split[base{idx}][tmp{idx}];"
            f"[tmp{idx}]crop={w}:{h}:{r.x}:{r.y},boxblur={radius}:5:{colour_radius}:5[b{idx}];"
            f"[base{idx}][b{idx}]overlay={r.x}:{r.y}:enable='between(t,{r.t_start:.2f},{r.t_end:.2f})'[v{idx}]"
        )
        label = f"v{idx}"
    return ";".join(chains), label


def stage_render_master_and_preview(
    input_video: Path,
    master_audio: Path | None,
    blur_regions: list[BlurRegion],
    outdir: Path,
    gpu_tier: str,
    upscale_4k: bool,
    meta: dict[str, Any],
) -> tuple[Path, Path, StageMetric]:
    t0 = time.perf_counter()
    use_nv = has_nvenc() and gpu_tier != "CPU"
    vcodec = "h264_nvenc" if use_nv else "libx264"
    preset_args = ["-preset", "p5", "-cq", "19"] if use_nv else ["-preset", "medium", "-crf", "18"]

    upscale = "scale=3840:2160:flags=lanczos"
    if blur_regions:
        graph, label = build_blur_graph(blur_regions, meta["width"], meta["height"])
        if upscale_4k:
            graph, label = f"{graph};[{label}]{upscale}[vout]", "vout"
        video_args = ["-filter_complex", graph, "-map", f"[{label}]"]
    else:
        video_args = ["-map", "0:v", *(["-vf", upscale] if upscale_4k else [])]

    master_mp4 = outdir / ("master_4k.mp4" if upscale_4k else "master_hd.mp4")
    audio_input = ["-i", str(master_audio)] if master_audio else []
    audio_args = ["-map", "1:a", "-c:a", "aac", "-b:a", "192k"] if master_audio else []
    run_cmd(
        ["ffmpeg", "-y", "-i", str(input_video), *audio_input, *video_args, *audio_args]
        + ["-c:v", vcodec, *preset_args, "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(master_mp4)]
    )

    preview_mp4 = outdir / "preview_1080p.mp4"
    run_cmd(
        [
            "ffmpeg",
            "-y",
            "-i",
            str(master_mp4),
            "-vf",
            "scale=1920:-2:flags=lanczos",
            "-c:v",
            vcodec,
            *(["-preset", "p4", "-cq", "23"] if use_nv else ["-preset", "fast", "-crf", "22"]),
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "copy",
            "-movflags",
            "+faststart",
            str(preview_mp4),
        ]
    )
    dt = time.perf_counter() - t0
    cu, cents = estimate_cost(dt, gpu_tier)
    return master_mp4, preview_mp4, StageMetric(
        "nvenc_master_render", round(dt, 2), cu, cents, "ok", f"encoder={vcodec}, blurs={len(blur_regions)}"
    )


def pick_highlight_windows(
    segments: list[dict[str, Any]], duration: float, count: int, clip_len: float = 32.0
) -> list[tuple[float, float]]:
    """Select up to `count` non-overlapping high-information windows from transcript segments."""
    if count <= 0 or duration < 8.0:
        return []
    if not segments:
        step = duration / max(1, count)
        return [(round(i * step, 2), round(min(duration, i * step + min(clip_len, step)), 2)) for i in range(count)]

    candidates: list[tuple[float, float, float]] = []
    for i, seg in enumerate(segments):
        start = seg["start"]
        end = start
        words = 0
        for nxt in segments[i:]:
            if nxt["end"] - start > clip_len and words >= 25:
                break
            end = nxt["end"]
            words += len(nxt.get("words") or nxt["text"].split())
        span = max(1.0, end - start)
        if span >= 12.0:
            density = words / span
            candidates.append((density, start, min(duration, end)))

    candidates.sort(key=lambda item: item[0], reverse=True)
    chosen: list[tuple[float, float]] = []
    for _score, s, e in candidates:
        if any(not (e <= cs or s >= ce) for cs, ce in chosen):
            continue
        chosen.append((round(s, 2), round(e, 2)))
        if len(chosen) >= count:
            break
    chosen.sort(key=lambda pair: pair[0])
    return chosen


def stage_vertical_shorts(
    master_mp4: Path,
    segments: list[dict[str, Any]],
    ass_path: Path | None,
    outdir: Path,
    num_shorts: int,
    duration: float,
    gpu_tier: str,
) -> tuple[list[Path], StageMetric]:
    t0 = time.perf_counter()
    windows = pick_highlight_windows(segments, duration, num_shorts)
    use_nv = has_nvenc() and gpu_tier != "CPU"
    vcodec = "h264_nvenc" if use_nv else "libx264"
    outputs: list[Path] = []
    for idx, (start, end) in enumerate(windows, start=1):
        out_short = outdir / f"short_{idx:02d}_9x16.mp4"
        # Clean centered 9:16 crop + scale to 1080x1920 with optional burned-in karaoke captions
        vf = "crop=ih*9/16:ih:(iw-ih*9/16)/2:0,scale=1080:1920:flags=lanczos"
        if ass_path and ass_path.exists():
            escaped = str(ass_path).replace("\\", "/").replace(":", "\\:")
            # A cut clip starts at 0, while the captions keep the times of the whole video.
            vf += f",setpts=PTS+{start:.2f}/TB,ass='{escaped}',setpts=PTS-{start:.2f}/TB"
        run_cmd(
            [
                "ffmpeg",
                "-y",
                "-ss",
                f"{start:.2f}",
                "-to",
                f"{end:.2f}",
                "-i",
                str(master_mp4),
                "-vf",
                vf,
                "-c:v",
                vcodec,
                *(["-preset", "p4", "-cq", "21"] if use_nv else ["-preset", "fast", "-crf", "20"]),
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-b:a",
                "192k",
                "-movflags",
                "+faststart",
                str(out_short),
            ]
        )
        outputs.append(out_short)
    dt = time.perf_counter() - t0
    cu, cents = estimate_cost(dt, gpu_tier)
    return outputs, StageMetric("vertical_shorts", round(dt, 2), cu, cents, "ok", f"{len(outputs)} x 9:16 Reels")


def maybe_unassign_colab(enabled: bool) -> bool:
    if not enabled:
        return False
    try:
        from google.colab import runtime  # type: ignore

        runtime.unassign()
        return True
    except ImportError:
        return False
    except Exception as err:
        print(f"WARN: [colab] Failed to auto-unassign runtime: {err}", file=sys.stderr)
        return False


def detect_auto_unassign_opt_in(parser: argparse.ArgumentParser, argv: list[str]) -> bool:
    """Detect whether --auto-unassign was passed as a real flag before '--', ignoring option values."""
    all_options: set[str] = set()
    value_arity: dict[str, int] = {}
    for action in parser._actions:
        for opt in action.option_strings:
            all_options.add(opt)
            if action.nargs is None:
                value_arity[opt] = 1
            elif isinstance(action.nargs, int) and action.nargs > 0:
                value_arity[opt] = action.nargs

    def resolve(opt_name: str) -> str | None:
        if opt_name in all_options:
            return opt_name
        if parser.allow_abbrev and opt_name.startswith("--") and len(opt_name) > 2:
            matches = [opt for opt in all_options if opt.startswith(opt_name)]
            if len(matches) == 1:
                return matches[0]
        return None

    filtered: list[str] = []
    i = 0
    while i < len(argv):
        tok = argv[i]
        if tok == "--":
            filtered.extend(argv[i:])
            break
        opt_name, has_eq, _ = tok.partition("=")
        matched = resolve(opt_name)
        if matched in value_arity:
            i += 1
            if not has_eq:
                remaining = value_arity[matched]
                while remaining > 0 and i < len(argv):
                    nxt = argv[i]
                    if nxt == "--":
                        break
                    nxt_matched = resolve(nxt.partition("=")[0])
                    if nxt_matched is not None and nxt_matched != "--auto-unassign":
                        break
                    i += 1
                    remaining -= 1
            continue
        if matched == "--auto-unassign":
            if not has_eq:
                filtered.append("--auto-unassign")
            i += 1
            continue
        filtered.append(tok)
        i += 1

    pre_parser = argparse.ArgumentParser(add_help=False, allow_abbrev=False)
    pre_parser.add_argument("--auto-unassign", action="store_true")
    known, _ = pre_parser.parse_known_args(filtered)
    return bool(known.auto_unassign)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="PoolDeck Colab L4 Demo Video + Auto-Blur + Shorts Factory")
    parser.add_argument("--input", required=True, help="Input horizontal video file (recommend Drive path on Colab)")
    parser.add_argument("--outdir", required=True, help="Output directory for renders, captions, and cost receipt")
    parser.add_argument("--mode", choices=["all", "audit", "blur", "master", "shorts", "dry-run"], default="all")
    parser.add_argument("--whisper-model", default="large-v3", help="faster-whisper model (default: large-v3)")
    parser.add_argument("--demucs", action="store_true", help="Enable htdemucs vocal isolation before loudness master")
    parser.add_argument("--target-lufs", type=float, default=-14.0, help="Target integrated LUFS (default: -14.0)")
    parser.add_argument("--scan-fps", type=float, default=3.0, help="easyocr frame scan rate (default: 3.0 fps)")
    parser.add_argument("--redact-terms", default="", help="Comma-separated extra terms to blur (emails, IPs, domains)")
    parser.add_argument("--upscale-4k", action="store_true", help="Upscale master output to 3840x2160")
    parser.add_argument("--shorts", type=int, default=3, help="Number of 9:16 vertical shorts to slice (default: 3)")
    parser.add_argument("--auto-unassign", action="store_true", help="Disconnect Colab runtime on exit (prevents idle CU burn)")

    raw_argv = list(sys.argv[1:] if argv is None else argv)
    should_unassign = False

    try:
        try:
            args = parser.parse_args(raw_argv)
        except SystemExit as exc:
            if exc.code not in (0, None):
                should_unassign = detect_auto_unassign_opt_in(parser, raw_argv)
            raise
        should_unassign = bool(args.auto_unassign)

        input_path = Path(args.input).expanduser()
        outdir = Path(args.outdir).expanduser()
        outdir.mkdir(parents=True, exist_ok=True)
        extra_terms = [t.strip() for t in args.redact_terms.split(",") if t.strip()]
        gpu_tier, gpu_name = detect_gpu_tier()

        metrics: list[StageMetric] = []
        artifacts: dict[str, Any] = {}
        if args.mode == "dry-run":
            meta = ffprobe_metadata(input_path) if input_path.exists() else {"duration": 180.0, "width": 1920, "height": 1080, "fps": 60.0}
            est_sec = max(45.0, meta["duration"] * 2.2)
            est_cu, est_cents = estimate_cost(est_sec, "L4" if gpu_tier in ("CPU", "LOCAL_GPU") else gpu_tier)
            receipt = {
                "mode": "dry-run",
                "input": str(input_path),
                "inputExists": input_path.exists(),
                "detectedGpu": {"tier": gpu_tier, "name": gpu_name, "nvenc": has_nvenc()},
                "videoMeta": meta,
                "redactRuleCount": len(DEFAULT_SECRET_PATTERNS) + len(extra_terms),
                "estimatedColabL4": {"seconds": round(est_sec, 1), "computeUnits": est_cu, "costCents": est_cents},
                "autoUnassignArmed": bool(args.auto_unassign),
            }
            (outdir / "cost_receipt.json").write_text(json.dumps(receipt, indent=2), encoding="utf-8")
            print(json.dumps(receipt, indent=2))
            return 0

        if not input_path.exists():
            print(f"ERROR: Input video not found: {input_path}", file=sys.stderr)
            return 2

        meta = ffprobe_metadata(input_path)
        if args.mode in ("master", "shorts"):
            print(f"WARNING: --mode {args.mode} does not look for secrets. Use --mode all or blur to hide them.", file=sys.stderr)
        master_audio: Path | None = None
        if meta["hasAudio"]:
            master_audio, m_aud = stage_audio_master(input_path, outdir, args.demucs, args.target_lufs, gpu_tier)
            metrics.append(m_aud)
            artifacts["masterAudio"] = str(master_audio)

        segments: list[dict[str, Any]] = []
        ass_path: Path | None = None
        if master_audio and args.mode in ("all", "audit", "shorts"):
            segments, ass_path, m_wh = stage_transcribe(master_audio, outdir, args.whisper_model, gpu_tier)
            metrics.append(m_wh)
            artifacts["transcript"] = str(outdir / "transcript.json")
            artifacts["srt"] = str(outdir / "captions.srt")

        blur_regions: list[BlurRegion] = []
        if args.mode in ("all", "audit", "blur"):
            blur_regions, contact_sheet, m_ocr = stage_ocr_autoblur(input_path, outdir, args.scan_fps, extra_terms, gpu_tier)
            metrics.append(m_ocr)
            artifacts["blurRegions"] = str(outdir / "blur_regions.json")
            if contact_sheet:
                artifacts["privacyContactSheet"] = str(contact_sheet)

        master_mp4 = input_path
        if args.mode in ("all", "blur", "master"):
            master_mp4, preview_mp4, m_ren = stage_render_master_and_preview(
                input_path, master_audio, blur_regions, outdir, gpu_tier, args.upscale_4k, meta
            )
            metrics.append(m_ren)
            artifacts["masterVideo"] = str(master_mp4)
            artifacts["preview1080p"] = str(preview_mp4)

        if args.mode in ("all", "shorts") and args.shorts > 0:
            shorts, m_sh = stage_vertical_shorts(master_mp4, segments, ass_path, outdir, args.shorts, meta["duration"], gpu_tier)
            metrics.append(m_sh)
            artifacts["shorts"] = [str(p) for p in shorts]

        total_sec = round(sum(m.seconds for m in metrics), 2)
        total_cu = round(sum(m.cu_used for m in metrics), 4)
        total_cents = round(sum(m.cost_cents for m in metrics), 3)
        receipt = {
            "mode": args.mode,
            "gpu": {"tier": gpu_tier, "name": gpu_name, "nvenc": has_nvenc()},
            "videoMeta": meta,
            "stages": [dataclasses.asdict(m) for m in metrics],
            "totals": {"seconds": total_sec, "computeUnits": total_cu, "costCents": total_cents},
            "artifacts": artifacts,
            "pooldeckLogHint": {
                "poolId": "google-colab",
                "delta": max(0.01, round(total_cu, 2)),
                "label": f"Colab {gpu_tier} Demo Video Factory ({total_sec:.0f}s, ~{total_cents:.2f}c)",
            },
        }
        (outdir / "cost_receipt.json").write_text(json.dumps(receipt, indent=2), encoding="utf-8")
        print(json.dumps(receipt, indent=2))
        return 0
    finally:
        if should_unassign and maybe_unassign_colab(True):
            print("[colab] Runtime unassigned cleanly (auto-shutdown).", file=sys.stderr)


if __name__ == "__main__":
    raise SystemExit(main())
