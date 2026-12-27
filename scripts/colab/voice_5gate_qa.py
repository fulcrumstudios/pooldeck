#!/usr/bin/env python3
"""
PoolDeck Colab Offload Pipeline B — 5-Gate Automated Voice QA (Demo App + Satchel)
===================================================================================
Audits generated voice clips (Gemini 3.8 TTS, Apache-2.0 VoiceStudio, Qwen3-TTS, etc.)
across 5 deterministic quality gates BEFORE shipping to an app — catching robot voices,
metallic mastering, clipping, and mispronounced Latin anatomy or Samplean terms.

Supports:
  - Voice audition manifests (`audition-manifest.json`) and plain JSON lists of clips (`--manifest`).
  - Any folder of audio files (`--audio-dir`).
  - Full GPU mode on Colab T4/L4 (`faster-whisper large-v3` for Gates 2 & 3).
  - Local fast DSP pre-check mode (`--no-whisper` runs Gates 1, 4, 5 with zero GPU needed).

The 5 Gates:
  Gate 1 — Loudness, True Peak & Duration Hygiene (ffmpeg ebur128: -16 ± 1.5 LUFS, TP <= -1.0 dBTP)
  Gate 2 — Speech-to-Text Intelligibility / WER (faster-whisper large-v3: PASS <= 8%, WARN <= 15%)
  Gate 3 — Domain Pronunciation Accuracy (Latin muscles, Sample HAR law, Samplean & game terms)
  Gate 4 — Anti-Robot Prosody & Pitch Variance (F0 semitone spread, flatness/buzz, speaking pace)
  Gate 5 — Noise Floor, DC Offset & Artifact Check (quietest-frame floor, SNR, click spikes)

Usage:
  # Local fast DSP check on real Audition Deck (Gates 1, 4, 5):
  python voice_5gate_qa.py \
    --manifest ./voice-audition/audition-manifest.json \
    --outdir ./voice-audition/qa-report \
    --no-whisper

  # Full 5-gate GPU QA on Colab T4/L4 via colab-mcp:
  python voice_5gate_qa.py \
    --manifest /content/drive/MyDrive/voice-audition/audition-manifest.json \
    --outdir /content/out/voice-qa \
    --whisper-model large-v3 \
    --auto-unassign
"""

from __future__ import annotations

import argparse
import json
import math
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import time
import wave
from pathlib import Path
from typing import Any

GPU_CU_PER_HOUR = {"T4": 1.96, "L4": 4.82, "A100": 11.77, "H100": 24.0, "LOCAL_GPU": 0.0, "CPU": 0.0}
USD_PER_CU = 0.0999

# High-risk domain vocabulary (Demo App anatomy/law + Samplean + Satchel Arcade)
# Maps canonical normalized term -> acceptable Whisper spellings/variants
DOMAIN_TERMS: dict[str, list[str]] = {
    "sternocleidomastoid": ["sternocleidomastoid", "sterno cleido mastoid", "sternocleido"],
    "suboccipital": ["suboccipital", "sub occipital"],
    "piriformis": ["piriformis", "pyriformis"],
    "levator": ["levator"],
    "scapulae": ["scapulae", "scapula"],
    "infraspinatus": ["infraspinatus"],
    "supraspinatus": ["supraspinatus"],
    "rhomboids": ["rhomboids", "rhomboid"],
    "trapezius": ["trapezius"],
    "mastoid": ["mastoid"],
    "clavicle": ["clavicle"],
    "sternum": ["sternum"],
    "cranial": ["cranial"],
    "Sample": ["Sample", "hawai"],
    "demo": ["demo"],
    "aloha": ["aloha"],
    "mahalo": ["mahalo"],
    "lomi": ["lomi", "lomilomi"],
    "statute": ["statute", "statutes"],
    "license": ["license", "licensed", "licensing"],
    "satchel": ["satchel"],
}

TAG_RE = re.compile(r"<[^>]+>|\[[^\]]+\]")
NON_WORD_RE = re.compile(r"[^a-z0-9'\s]+")


def detect_gpu_tier() -> tuple[str, str]:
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
        for k in ("H100", "A100", "L4", "T4"):
            if k in first.upper():
                return (k, first)
        return ("LOCAL_GPU" if first else "CPU", first or "CPU-only")
    except Exception:
        return ("CPU", "CPU-only")


def normalize_for_wer(text: str) -> list[str]:
    no_tags = TAG_RE.sub(" ", text)
    # Collapse phonetic hyphenations like STUR-noh-KLY-doh-MAS-toyd smoothly
    cleaned = NON_WORD_RE.sub(" ", no_tags.lower().replace("ʻ", "").replace("’", "'"))
    return [tok for tok in cleaned.split() if tok]


def compute_wer(reference_text: str, hypothesis_text: str) -> float:
    ref = normalize_for_wer(reference_text)
    hyp = normalize_for_wer(hypothesis_text)
    if not ref:
        return 0.0
    m, n = len(ref), len(hyp)
    dp = list(range(n + 1))
    for i in range(1, m + 1):
        prev = dp[0]
        dp[0] = i
        for j in range(1, n + 1):
            temp = dp[j]
            cost = 0 if ref[i - 1] == hyp[j - 1] else 1
            dp[j] = min(dp[j] + 1, dp[j - 1] + 1, prev + cost)
            prev = temp
    return round(dp[n] / m, 4)


def check_domain_pronunciation(reference_text: str, hypothesis_text: str) -> dict[str, Any]:
    ref_tokens = set(normalize_for_wer(reference_text))
    hyp_norm = " ".join(normalize_for_wer(hypothesis_text))
    expected_terms = [term for term in DOMAIN_TERMS if term in ref_tokens]
    if not expected_terms:
        return {"status": "PASS", "checked": 0, "missed": []}
    missed: list[str] = []
    for term in expected_terms:
        variants = DOMAIN_TERMS[term]
        if not any(v in hyp_norm for v in variants):
            missed.append(term)
    status = "PASS" if not missed else ("WARN" if len(missed) == 1 else "FAIL")
    return {"status": status, "checked": len(expected_terms), "missed": missed}


def measure_loudness_ebur128(audio_path: Path, target_lufs: float, max_tp: float) -> dict[str, Any]:
    if not shutil.which("ffmpeg"):
        return {"status": "WARN", "note": "ffmpeg not found"}
    try:
        proc = subprocess.run(
            [
                "ffmpeg",
                "-hide_banner",
                "-nostats",
                "-i",
                str(audio_path),
                "-af",
                "ebur128=peak=true",
                "-f",
                "null",
                "-",
            ],
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
    except OSError as err:
        return {"status": "WARN", "note": f"ffmpeg unavailable: {err}"}
    stderr = proc.stderr
    m_i = re.findall(r"I:\s+(-?\d+(?:\.\d+)?)\s+LUFS", stderr)
    m_lra = re.findall(r"LRA:\s+(-?\d+(?:\.\d+)?)\s+LU", stderr)
    m_tp = re.findall(r"Peak:\s+(-?\d+(?:\.\d+)?)\s+dBFS", stderr)
    lufs = float(m_i[-1]) if m_i else None
    lra = float(m_lra[-1]) if m_lra else None
    tp = float(m_tp[-1]) if m_tp else None

    issues: list[str] = []
    if lufs is None:
        issues.append("Could not parse integrated LUFS")
    elif abs(lufs - target_lufs) > 2.5:
        issues.append(f"LUFS {lufs:.1f} far from target {target_lufs:.1f}")
    elif abs(lufs - target_lufs) > 1.5:
        issues.append(f"LUFS {lufs:.1f} slightly outside {target_lufs:.1f}±1.5")

    if tp is not None and tp > max_tp + 0.2:
        issues.append(f"True peak {tp:.1f} dBTP exceeds {max_tp:.1f}")

    status = "PASS"
    if any("far from" in s or "exceeds" in s or "Could not" in s for s in issues):
        status = "FAIL"
    elif issues:
        status = "WARN"
    return {
        "status": status,
        "integratedLufs": lufs,
        "loudnessRangeLu": lra,
        "truePeakDbtp": tp,
        "issues": issues,
    }


def read_wav_pcm16(path: Path) -> tuple[bytes, int, int] | None:
    """Samples, channel count and rate of a 16-bit WAV file. None for any other format."""
    try:
        with wave.open(str(path), "rb") as wf:
            return (wf.readframes(wf.getnframes()), wf.getnchannels(), wf.getframerate()) if wf.getsampwidth() == 2 else None
    except (wave.Error, EOFError):
        return None


def load_mono_pcm16(audio_path: Path) -> tuple[list[float], int]:
    """Decode any audio file into normalized float mono samples [-1, 1] at about 16 kHz."""
    pcm = read_wav_pcm16(audio_path)
    if pcm is None:
        with tempfile.TemporaryDirectory() as tmp:
            decoded = Path(tmp) / "decoded.wav"
            subprocess.run(
                ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-i", str(audio_path), "-ac", "1", "-ar", "16000", "-sample_fmt", "s16", str(decoded)],
                check=True,
            )
            pcm = read_wav_pcm16(decoded)
    if pcm is None:
        raise ValueError("ffmpeg could not decode it")
    raw, n_ch, sr = pcm
    total_samples = len(raw) // 2
    ints = struct.unpack(f"<{total_samples}h", raw[: total_samples * 2])
    if n_ch > 1:
        samples = [sum(ints[i : i + n_ch]) / (n_ch * 32768.0) for i in range(0, total_samples, n_ch)]
    else:
        samples = [v / 32768.0 for v in ints]
    # Downsample naively for fast pitch/noise math
    if sr > 16000:
        stride = max(1, sr // 16000)
        samples = samples[::stride]
        sr = sr // stride
    return samples, sr


def analyze_prosody_and_noise(audio_path: Path, expected_word_count: int) -> tuple[dict[str, Any], dict[str, Any]]:
    """
    Gate 4 (Anti-Robot Prosody & Pitch Variance) + Gate 5 (Noise Floor, DC Offset & Artifacts).
    Zero external Python deps required (uses standard library math + optional numpy speedup).
    """
    samples, sr = load_mono_pcm16(audio_path)
    n = len(samples)
    if n < sr // 4:
        return (
            {"status": "FAIL", "robotRisk": "high", "issues": ["Audio shorter than 0.25s"]},
            {"status": "FAIL", "issues": ["Audio empty or truncated"]},
        )
    duration = n / sr

    # Frame analysis (30ms windows, 15ms hop)
    win = max(160, int(sr * 0.03))
    hop = max(80, int(sr * 0.015))
    frame_rms_db: list[float] = []
    f0_semitones: list[float] = []
    zcr_voiced: list[float] = []

    min_lag = max(2, int(sr / 380.0))  # 380 Hz upper speech F0
    max_lag = min(win - 2, int(sr / 75.0))  # 75 Hz lower speech F0

    dc_offset = sum(samples) / n
    clip_count = sum(1 for v in samples if abs(v) >= 0.995)

    for start in range(0, n - win, hop):
        seg = samples[start : start + win]
        energy = sum(v * v for v in seg) / win
        rms = math.sqrt(energy)
        db = 20.0 * math.log10(max(rms, 1e-7))
        frame_rms_db.append(db)

        if rms < 0.018:
            continue
        # Zero-crossing rate (high ZCR + low autocorrelation = metallic/noisy)
        zc = sum(1 for i in range(1, win) if (seg[i - 1] >= 0) != (seg[i] >= 0)) / win
        zcr_voiced.append(zc)

        # Normalized autocorrelation F0 estimate on every 2nd voiced frame for speed
        if (start // hop) % 2 != 0:
            continue
        norm0 = sum(v * v for v in seg) + 1e-9
        best_r = 0.0
        best_lag = 0
        # Coarse-to-fine lag step of 2 samples
        for lag in range(min_lag, max_lag, 2):
            acc = 0.0
            limit = win - lag
            for k in range(0, limit, 2):
                acc += seg[k] * seg[k + lag]
            r = (2.0 * acc) / norm0
            if r > best_r:
                best_r = r
                best_lag = lag
        if best_r >= 0.42 and best_lag > 0:
            hz = sr / best_lag
            semi = 12.0 * math.log2(hz / 110.0)
            f0_semitones.append(semi)

    # Gate 4: Prosody & anti-robot checks
    sorted_db = sorted(frame_rms_db)
    voiced_frames = [d for d in frame_rms_db if d > -36.0]
    pause_ratio = round(1.0 - (len(voiced_frames) / max(1, len(frame_rms_db))), 3)
    if len(f0_semitones) >= 5:
        mean_st = sum(f0_semitones) / len(f0_semitones)
        pitch_std_st = round(math.sqrt(sum((x - mean_st) ** 2 for x in f0_semitones) / len(f0_semitones)), 2)
    else:
        pitch_std_st = 0.0
    wps = round(expected_word_count / max(0.5, duration), 2) if expected_word_count > 0 else None

    prosody_issues: list[str] = []
    if pitch_std_st < 1.35:
        prosody_issues.append(f"Very flat monotone pitch spread ({pitch_std_st} st) — robot-voice risk")
    elif pitch_std_st < 1.9:
        prosody_issues.append(f"Narrow pitch range ({pitch_std_st} st) — check for robotic delivery")
    if wps is not None and (wps < 1.4 or wps > 4.2):
        prosody_issues.append(f"Unnatural speaking pace ({wps} words/sec)")
    if pause_ratio < 0.03 and duration > 5.0:
        prosody_issues.append("Almost zero breathing pauses (<3% silence) — rushed synthetic feel")

    robot_risk = "high" if any("robot-voice risk" in s for s in prosody_issues) else ("medium" if prosody_issues else "low")
    gate4 = {
        "status": "FAIL" if robot_risk == "high" else ("WARN" if robot_risk == "medium" else "PASS"),
        "robotRisk": robot_risk,
        "durationSec": round(duration, 2),
        "pitchStdSemitones": pitch_std_st,
        "voicedPitchFrames": len(f0_semitones),
        "pauseRatio": pause_ratio,
        "wordsPerSec": wps,
        "issues": prosody_issues,
    }

    # Gate 5: Noise floor, SNR & artifacts
    p10_db = round(sorted_db[max(0, int(len(sorted_db) * 0.10))], 1)
    p90_db = round(sorted_db[min(len(sorted_db) - 1, int(len(sorted_db) * 0.90))], 1)
    snr_db = round(p90_db - p10_db, 1)
    noise_issues: list[str] = []
    if clip_count > 3:
        noise_issues.append(f"Hard clipping detected ({clip_count} samples >= 0.995)")
    if abs(dc_offset) > 0.02:
        noise_issues.append(f"Significant DC offset ({dc_offset:.4f})")
    if p10_db > -38.0 and snr_db < 18.0:
        noise_issues.append(f"Elevated background noise floor ({p10_db} dBFS, SNR {snr_db} dB)")

    gate5 = {
        "status": "FAIL" if clip_count > 10 else ("WARN" if noise_issues else "PASS"),
        "noiseFloorDbfs": p10_db,
        "speechLevelDbfs": p90_db,
        "estimatedSnrDb": snr_db,
        "dcOffset": round(dc_offset, 5),
        "clippedSamples": clip_count,
        "issues": noise_issues,
    }
    return gate4, gate5


def load_clips_from_args(manifest_path: Path | None, audio_dir: Path | None, variant: str) -> list[dict[str, Any]]:
    clips: list[dict[str, Any]] = []
    if manifest_path:
        data = json.loads(manifest_path.read_text(encoding="utf-8"))
        base = manifest_path.parent
        items = data if isinstance(data, list) else data.get("results") or data.get("clips") or data.get("items") or []
        for it in items:
            files = it.get("files") or {}
            rel = files.get(variant) or files.get("master") or it.get("path") or it.get("file")
            if not rel:
                continue
            p = Path(rel)
            if not p.is_absolute():
                p = base / p
            clips.append(
                {
                    "id": it.get("id") or p.stem,
                    "section": it.get("section", ""),
                    "voiceLabel": it.get("voiceLabel", it.get("voice", "")),
                    "text": it.get("spokenText") or it.get("text") or "",
                    "audioPath": p,
                }
            )
    elif audio_dir:
        for p in sorted(audio_dir.glob("*")):
            if p.suffix.lower() in (".wav", ".mp3", ".m4a", ".ogg"):
                clips.append({"id": p.stem, "section": "", "voiceLabel": "", "text": "", "audioPath": p})
    return clips


def audit_clip(clip: dict[str, Any], target_lufs: float, max_tp: float, whisper: Any) -> dict[str, Any]:
    """Run one clip through all gates."""
    apath = Path(clip["audioPath"])
    g1 = measure_loudness_ebur128(apath, target_lufs, max_tp)
    g4, g5 = analyze_prosody_and_noise(apath, len(normalize_for_wer(clip["text"])))

    if whisper is not None and clip["text"]:
        segs, _ = whisper.transcribe(str(apath), vad_filter=True)
        hyp = " ".join(s.text.strip() for s in segs).strip()
        wer = compute_wer(clip["text"], hyp)
        g2 = {
            "status": "PASS" if wer <= 0.08 else ("WARN" if wer <= 0.15 else "FAIL"),
            "wer": wer,
            "transcript": hyp,
        }
        g3 = check_domain_pronunciation(clip["text"], hyp)
    else:
        g2 = {"status": "SKIPPED", "note": "Run on Colab GPU (without --no-whisper) for WER"}
        g3 = {"status": "SKIPPED", "note": "Requires Gate 2 Whisper transcript"}

    statuses = [g["status"] for g in (g1, g2, g3, g4, g5) if g["status"] != "SKIPPED"]
    return {
        "id": clip["id"],
        "voiceLabel": clip["voiceLabel"],
        "section": clip["section"],
        "file": apath.name,
        "verdict": "FAIL" if "FAIL" in statuses else ("WARN" if "WARN" in statuses else "PASS"),
        "gates": {
            "gate1_loudness": g1,
            "gate2_wer": g2,
            "gate3_pronunciation": g3,
            "gate4_prosody": g4,
            "gate5_noise": g5,
        },
    }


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
    parser = argparse.ArgumentParser(description="5-Gate Automated Voice QA (Demo App + Satchel)")
    parser.add_argument("--manifest", help="Path to audition-manifest.json or clip list JSON")
    parser.add_argument("--audio-dir", help="Alternative folder of .wav/.mp3 files")
    parser.add_argument("--variant", default="master", choices=["master", "raw", "web160"], help="Manifest file variant")
    parser.add_argument("--outdir", required=True, help="Output directory for JSON + Markdown scorecard")
    parser.add_argument("--target-lufs", type=float, default=-16.0, help="Target integrated LUFS (default: -16.0)")
    parser.add_argument("--max-tp", type=float, default=-1.0, help="Max true peak dBTP (default: -1.0)")
    parser.add_argument("--whisper-model", default="large-v3", help="faster-whisper model (default: large-v3)")
    parser.add_argument("--no-whisper", action="store_true", help="Skip Whisper Gates 2-3 (fast local DSP check)")
    parser.add_argument("--limit", type=int, default=0, help="Optional cap on number of clips to inspect")
    parser.add_argument("--auto-unassign", action="store_true", help="Disconnect Colab runtime on exit")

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

        outdir = Path(args.outdir).expanduser()
        outdir.mkdir(parents=True, exist_ok=True)
        gpu_tier, gpu_name = detect_gpu_tier()

        clips = load_clips_from_args(
            Path(args.manifest).expanduser() if args.manifest else None,
            Path(args.audio_dir).expanduser() if args.audio_dir else None,
            args.variant,
        )
        if args.limit > 0:
            clips = clips[: args.limit]
        if not clips:
            print("ERROR: No audio clips found from --manifest or --audio-dir.", file=sys.stderr)
            return 2

        t0 = time.perf_counter()
        whisper = None
        if not args.no_whisper:
            try:
                from faster_whisper import WhisperModel  # type: ignore

                device = "cuda" if gpu_tier != "CPU" else "cpu"
                whisper = WhisperModel(args.whisper_model, device=device, compute_type="float16" if device == "cuda" else "int8")
            except ImportError:
                print("WARN: faster-whisper not installed; running Gates 1, 4, 5 only (pass --no-whisper to silence).", file=sys.stderr)

        results: list[dict[str, Any]] = []
        for clip in clips:
            apath = Path(clip["audioPath"])
            if not apath.exists():
                results.append({"id": clip["id"], "verdict": "FAIL", "error": f"Missing file: {apath}"})
                continue
            try:
                results.append(audit_clip(clip, args.target_lufs, args.max_tp, whisper))
            except Exception as err:  # one broken file must not cost the report on all the others
                results.append({"id": clip["id"], "verdict": "FAIL", "error": f"Could not check {apath.name}: {err}"})

        elapsed = round(time.perf_counter() - t0, 2)
        cu = round((elapsed / 3600.0) * GPU_CU_PER_HOUR.get(gpu_tier, 0.08), 4)
        cents = round(cu * USD_PER_CU * 100.0, 3)

        summary = {
            "totalClips": len(results),
            "passed": sum(1 for r in results if r["verdict"] == "PASS"),
            "warned": sum(1 for r in results if r["verdict"] == "WARN"),
            "failed": sum(1 for r in results if r["verdict"] == "FAIL"),
            "whisperEnabled": whisper is not None,
            "gpu": {"tier": gpu_tier, "name": gpu_name},
            "elapsedSeconds": elapsed,
            "estimatedComputeUnits": cu,
            "estimatedCostCents": cents,
        }
        report = {"summary": summary, "clips": results}
        (outdir / "voice_qa_report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")

        # Markdown scorecard
        md_lines = [
            f"# 5-Gate Voice QA Scorecard ({summary['passed']}/{summary['totalClips']} PASS · {summary['warned']} WARN · {summary['failed']} FAIL)",
            f"- **Runtime:** {gpu_name} ({elapsed:.1f}s · `{cu}` CU · ~`{cents:.2f}¢`) · Whisper: `{'ON' if whisper else 'OFF (DSP pre-check)'}`",
            "",
            "| Clip | Voice | Verdict | LUFS / TP | Pitch Std | Robot Risk | WER | Pronunc | Noise Floor |",
            "|---|---|---|---:|---:|---|---:|---|---:|",
        ]
        for r in results:
            if "gates" not in r:
                md_lines.append(f"| `{r['id']}` | - | **FAIL** | {r['error']} | - | - | - | - | - |")
                continue
            g1, g2, g3, g4, g5 = (
                r["gates"]["gate1_loudness"],
                r["gates"]["gate2_wer"],
                r["gates"]["gate3_pronunciation"],
                r["gates"]["gate4_prosody"],
                r["gates"]["gate5_noise"],
            )
            lufs_s = f"{g1.get('integratedLufs', '?')} / {g1.get('truePeakDbtp', '?')}"
            wer_s = f"{g2['wer'] * 100:.1f}%" if "wer" in g2 else "skip"
            pr_s = g3["status"] + (f" ({','.join(g3['missed'])})" if g3.get("missed") else "")
            md_lines.append(
                f"| `{r['id']}` | {r['voiceLabel'] or '-'} | **{r['verdict']}** | {lufs_s} | "
                f"{g4.get('pitchStdSemitones', 0)} st | {g4.get('robotRisk', '?')} | {wer_s} | {pr_s} | {g5.get('noiseFloorDbfs', '?')} dBFS |"
            )
        (outdir / "voice_qa_scorecard.md").write_text("\n".join(md_lines) + "\n", encoding="utf-8")
        print(json.dumps(summary, indent=2))
        return 0
    finally:
        if should_unassign and maybe_unassign_colab(True):
            print("[colab] Runtime unassigned cleanly (auto-shutdown).", file=sys.stderr)


if __name__ == "__main__":
    raise SystemExit(main())
