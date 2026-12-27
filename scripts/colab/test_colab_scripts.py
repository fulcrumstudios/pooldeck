"""
Tests for the parts of the Colab scripts that need no GPU, ffmpeg or extra packages.
Run: python -m unittest discover -s scripts/colab
"""

import contextlib
import io
import json
import re
import struct
import sys
import tempfile
import types
import unittest
import wave
from pathlib import Path
from unittest import mock

import l4_demo_video_factory as video
import voice_5gate_qa as voice


def region(start: float, x: int = 10, y: int = 10, w: int = 200, h: int = 56) -> video.BlurRegion:
    return video.BlurRegion(start, start + 0.5, x, y, w, h, "openai_key", "sk-a...")


class HidingSecrets(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.outdir = Path(tmp.name)

    def scan(self, frames: list[tuple[float, str, float]]) -> list[video.BlurRegion]:
        """Scan a fake recording. Each frame is (time in ms, text on screen, how sure the reader is)."""
        current = iter(frames)
        frame: list = []
        cv2 = mock.MagicMock(CAP_PROP_FPS="fps", CAP_PROP_POS_MSEC="ms")

        def read():
            frame[:] = next(current, [])
            return bool(frame), mock.MagicMock(shape=(1080, 1920, 3))

        cv2.VideoCapture.return_value.read.side_effect = read
        cv2.VideoCapture.return_value.get.side_effect = lambda prop: 30.0 if prop == "fps" else frame[0]
        easyocr = mock.MagicMock()
        box = [(10, 10), (200, 10), (200, 30), (10, 30)]
        easyocr.Reader.return_value.readtext.side_effect = lambda _frame: [(box, frame[1], frame[2])]
        with mock.patch.dict(sys.modules, {"cv2": cv2, "easyocr": easyocr, "numpy": mock.MagicMock()}):
            return video.stage_ocr_autoblur(Path("in.mp4"), self.outdir, 3.0, [], "CPU")[0]

    def test_covers_a_secret_until_the_next_look_at_the_screen(self) -> None:
        key = "AIzaSyA1234567890abcdef"
        [found] = self.scan([(0, key, 0.2), (10_000, key, 0.9), (20_000, "nothing here", 0.9)])
        self.assertEqual(found.t_start, 0.0)
        self.assertGreaterEqual(found.t_end, 20.0)

    def test_covers_a_secret_in_the_last_frames(self) -> None:
        [found] = self.scan([(0, "hello", 0.9), (1000, "sk-ant-abcdefghijklmnop", 0.9), (1100, "", 0.9), (1300, "", 0.9)])
        self.assertLess(found.t_start, 1.0)
        self.assertGreaterEqual(found.t_end, 1.3)

    def render(self, regions: list[video.BlurRegion], audio: Path | None = Path("a.wav")) -> list[str]:
        commands: list[list[str]] = []
        meta = {"width": 1920, "height": 1080}
        with mock.patch.object(video, "run_cmd", commands.append), mock.patch.object(video, "has_nvenc", return_value=False):
            video.stage_render_master_and_preview(Path("in.mp4"), audio, regions, self.outdir, "CPU", True, meta)
        return commands[0]

    def test_blurs_every_region_however_many_there_are(self) -> None:
        cmd = self.render([region(i, y=i * 10) for i in range(60)])
        graph = cmd[cmd.index("-filter_complex") + 1]
        self.assertEqual(graph.count("overlay="), 60)
        self.assertTrue(graph.endswith("[v59]scale=3840:2160:flags=lanczos[vout]"))
        self.assertEqual(cmd[cmd.index("-map") + 1], "[vout]")

    def test_blur_fits_areas_of_any_size(self) -> None:
        for w, h in [(200, 33), (200, 56), (57, 63), (400, 90), (4000, 2000)]:
            graph, _ = video.build_blur_graph([region(0, w=w, h=h)], 1920, 1080)
            crop_w, crop_h, radius, colour_radius = map(int, re.search(r"crop=(\d+):(\d+).*boxblur=(\d+):5:(\d+):5", graph).groups())
            self.assertLessEqual((crop_w, crop_h), (1920, 1080))
            # ffmpeg rounds the crop down to even numbers, and colour planes are half that size, rounded up.
            smallest = min(crop_w, crop_h) // 2 * 2
            self.assertLessEqual(2 * radius, smallest)
            self.assertLessEqual(2 * colour_radius, (smallest + 1) // 2)
            self.assertGreaterEqual(radius, 16)

    def test_renders_recordings_without_sound(self) -> None:
        self.assertNotIn("1:a", self.render([region(0)], audio=None))
        self.assertIn("1:a", self.render([]))


class Captions(unittest.TestCase):
    def test_times_never_show_a_full_second_as_a_fraction(self) -> None:
        self.assertEqual(video.format_srt_ts(1.9996), "00:00:02,000")
        self.assertEqual(video.format_ass_ts(59.996), "0:01:00.00")
        self.assertEqual(video.format_srt_ts(3661.25), "01:01:01,250")
        self.assertEqual(video.format_ass_ts(-1), "0:00:00.00")

    def test_of_a_short_start_where_it_was_cut(self) -> None:
        commands: list[list[str]] = []
        with tempfile.TemporaryDirectory() as tmp:
            captions = Path(tmp) / "captions.ass"
            captions.touch()
            with mock.patch.object(video, "run_cmd", commands.append), mock.patch.object(video, "pick_highlight_windows", return_value=[(42.5, 70.0)]):
                video.stage_vertical_shorts(Path("master.mp4"), [], captions, Path(tmp), 1, 100.0, "CPU")
        filters = commands[0][commands[0].index("-vf") + 1]
        self.assertRegex(filters, r"setpts=PTS\+42\.50/TB,ass='.+',setpts=PTS-42\.50/TB$")


class VoiceChecks(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)

    def write_wav(self, path: Path, width: int = 2) -> None:
        with wave.open(str(path), "wb") as wav:
            wav.setnchannels(1)
            wav.setsampwidth(width)
            wav.setframerate(16000)
            wav.writeframes(struct.pack("<h", 8000).rjust(width, b"\0") * 16000)

    def test_reads_plain_lists_and_audition_manifests(self) -> None:
        clip = {"path": "a.wav", "text": "aloha"}
        for content in ([clip], {"clips": [clip]}, {"results": [{"id": "x", "files": {"master": "a.wav"}, "spokenText": "aloha"}]}):
            manifest = self.dir / "clips.json"
            manifest.write_text(json.dumps(content), encoding="utf-8")
            [found] = voice.load_clips_from_args(manifest, None, "master")
            self.assertEqual((found["audioPath"], found["text"]), (self.dir / "a.wav", "aloha"))

    def test_converts_formats_it_cannot_read_itself(self) -> None:
        (self.dir / "clip.mp3").write_bytes(b"ID3")
        self.write_wav(self.dir / "deep.wav", width=3)
        convert = mock.patch.object(voice.subprocess, "run", side_effect=lambda cmd, **_: self.write_wav(Path(cmd[-1])))
        with convert as run:
            for name in ("clip.mp3", "deep.wav"):
                samples, rate = voice.load_mono_pcm16(self.dir / name)
                self.assertEqual((len(samples), rate), (16000, 16000))
        self.assertEqual(run.call_count, 2)

    def test_one_broken_clip_does_not_cost_the_whole_report(self) -> None:
        clips = self.dir / "clips"
        clips.mkdir()
        (clips / "broken.mp3").write_bytes(b"not audio")
        self.write_wav(clips / "fine.wav")
        out = self.dir / "out"
        failing = mock.patch.object(voice.subprocess, "run", side_effect=OSError("no ffmpeg"))
        with failing, mock.patch.object(voice, "print", create=True):
            self.assertEqual(voice.main(["--audio-dir", str(clips), "--outdir", str(out), "--no-whisper"]), 0)
        broken, fine = json.loads((out / "voice_qa_report.json").read_text(encoding="utf-8"))["clips"]
        self.assertIn("Could not check broken.mp3", broken["error"])
        self.assertIn("gates", fine)
        self.assertIn("Could not check broken.mp3", (out / "voice_qa_scorecard.md").read_text(encoding="utf-8"))


class ColabAutoUnassign(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)

    def fake_colab(self, side_effect=None) -> tuple[dict[str, types.ModuleType], mock.MagicMock]:
        unassign = mock.MagicMock(side_effect=side_effect)
        google_mod = types.ModuleType("google")
        colab_mod = types.ModuleType("google.colab")
        runtime_mod = types.ModuleType("google.colab.runtime")
        runtime_mod.unassign = unassign
        colab_mod.runtime = runtime_mod
        google_mod.colab = colab_mod
        return {
            "google": google_mod,
            "google.colab": colab_mod,
            "google.colab.runtime": runtime_mod,
        }, unassign

    def test_voice_unassigns_on_invalid_manifest_json(self) -> None:
        manifest = self.dir / "bad.json"
        manifest.write_text("{not valid json", encoding="utf-8")
        modules, unassign = self.fake_colab()
        with mock.patch.dict(sys.modules, modules), contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaises(json.JSONDecodeError):
                voice.main(["--manifest", str(manifest), "--outdir", str(self.dir / "out"), "--no-whisper", "--auto-unassign"])
        unassign.assert_called_once_with()

    def test_voice_unassigns_on_empty_clip_list(self) -> None:
        manifest = self.dir / "empty.json"
        manifest.write_text("[]", encoding="utf-8")
        modules, unassign = self.fake_colab()
        with mock.patch.dict(sys.modules, modules), contextlib.redirect_stderr(io.StringIO()):
            rc = voice.main(["--manifest", str(manifest), "--outdir", str(self.dir / "out"), "--no-whisper", "--auto-unassign"])
        self.assertEqual(rc, 2)
        unassign.assert_called_once_with()

    def test_voice_unassigns_on_whisper_init_error(self) -> None:
        manifest = self.dir / "clips.json"
        manifest.write_text(json.dumps([{"path": "a.wav", "text": "aloha"}]), encoding="utf-8")
        modules, unassign = self.fake_colab()
        fw_mod = types.ModuleType("faster_whisper")
        fw_mod.WhisperModel = mock.MagicMock(side_effect=RuntimeError("CUDA out of memory"))
        modules["faster_whisper"] = fw_mod
        with mock.patch.dict(sys.modules, modules), contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaisesRegex(RuntimeError, "CUDA out of memory"):
                voice.main(["--manifest", str(manifest), "--outdir", str(self.dir / "out"), "--auto-unassign"])
        unassign.assert_called_once_with()

    def test_voice_unassigns_on_outdir_mkdir_error(self) -> None:
        blocker = self.dir / "not_a_dir"
        blocker.write_text("file", encoding="utf-8")
        manifest = self.dir / "empty.json"
        manifest.write_text("[]", encoding="utf-8")
        modules, unassign = self.fake_colab()
        with mock.patch.dict(sys.modules, modules), contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaises(OSError):
                voice.main(["--manifest", str(manifest), "--outdir", str(blocker), "--no-whisper", "--auto-unassign"])
        unassign.assert_called_once_with()

    def test_video_unassigns_on_outdir_mkdir_error_and_missing_input(self) -> None:
        blocker = self.dir / "not_a_dir"
        blocker.write_text("file", encoding="utf-8")
        modules, unassign = self.fake_colab()
        with mock.patch.dict(sys.modules, modules), contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaises(OSError):
                video.main(["--input", str(self.dir / "missing.mp4"), "--outdir", str(blocker), "--auto-unassign"])
        unassign.assert_called_once_with()

        modules2, unassign2 = self.fake_colab()
        with mock.patch.dict(sys.modules, modules2), contextlib.redirect_stderr(io.StringIO()):
            rc = video.main(["--input", str(self.dir / "missing.mp4"), "--outdir", str(self.dir / "out"), "--auto-unassign"])
        self.assertEqual(rc, 2)
        unassign2.assert_called_once_with()

    def test_opt_in_stays_off_without_auto_unassign_flag(self) -> None:
        manifest = self.dir / "empty.json"
        manifest.write_text("[]", encoding="utf-8")
        modules, unassign = self.fake_colab()
        with mock.patch.dict(sys.modules, modules), contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(voice.main(["--manifest", str(manifest), "--outdir", str(self.dir / "vout"), "--no-whisper"]), 2)
            self.assertEqual(video.main(["--input", str(self.dir / "missing.mp4"), "--outdir", str(self.dir / "vidout")]), 2)
        unassign.assert_not_called()

    def test_warns_on_non_import_error_and_stays_silent_on_import_error(self) -> None:
        for mod in (voice, video):
            modules, _ = self.fake_colab(side_effect=RuntimeError("Colab runtime RPC timeout"))
            err_buf = io.StringIO()
            with mock.patch.dict(sys.modules, modules), contextlib.redirect_stderr(err_buf):
                self.assertFalse(mod.maybe_unassign_colab(True))
            self.assertIn("WARN:", err_buf.getvalue())
            self.assertIn("Colab runtime RPC timeout", err_buf.getvalue())

            silent_buf = io.StringIO()
            with (
                mock.patch.dict(sys.modules, {"google": None, "google.colab": None, "google.colab.runtime": None}),
                contextlib.redirect_stderr(silent_buf),
            ):
                self.assertFalse(mod.maybe_unassign_colab(True))
            self.assertEqual(silent_buf.getvalue(), "")

    def test_unassign_failure_warning_does_not_mask_original_init_error(self) -> None:
        manifest = self.dir / "bad.json"
        manifest.write_text("{broken", encoding="utf-8")
        modules, unassign = self.fake_colab(side_effect=RuntimeError("RPC 503"))
        err_buf = io.StringIO()
        with mock.patch.dict(sys.modules, modules), contextlib.redirect_stderr(err_buf):
            with self.assertRaises(json.JSONDecodeError):
                voice.main(["--manifest", str(manifest), "--outdir", str(self.dir / "out"), "--no-whisper", "--auto-unassign"])
        unassign.assert_called_once_with()
        self.assertIn("RPC 503", err_buf.getvalue())

    def test_video_unassigns_on_arg_validation_errors(self) -> None:
        cases = [
            ("invalid_choice", ["--input", "a.mp4", "--outdir", "out", "--mode", "bogus", "--auto-unassign"]),
            ("invalid_choice_flag_first", ["--auto-unassign", "--input", "a.mp4", "--outdir", "out", "--mode", "bogus"]),
            ("missing_all_required", ["--auto-unassign"]),
            ("missing_outdir", ["--input", "a.mp4", "--auto-unassign"]),
            ("bad_int_shorts", ["--input", "a.mp4", "--outdir", "out", "--shorts", "abc", "--auto-unassign"]),
            ("bad_float_lufs", ["--input", "a.mp4", "--outdir", "out", "--target-lufs", "nope", "--auto-unassign"]),
            ("bad_float_scan_fps", ["--input", "a.mp4", "--outdir", "out", "--scan-fps", "nope", "--auto-unassign"]),
            ("unknown_flag", ["--input", "a.mp4", "--outdir", "out", "--unknown-flag", "--auto-unassign"]),
            ("trailing_missing_opt_value", ["--input", "a.mp4", "--outdir", "out", "--auto-unassign", "--redact-terms"]),
            ("unambiguous_prefix", ["--input", "a.mp4", "--outdir", "out", "--mode", "bogus", "--auto"]),
            ("flag_before_double_dash", ["--input", "a.mp4", "--outdir", "out", "--auto-unassign", "--", "--extra"]),
            ("value_then_real_flag", ["--input", "a.mp4", "--outdir", "out", "--redact-terms", "--auto-unassign", "--auto-unassign"]),
        ]
        for label, argv in cases:
            with self.subTest(label=label):
                modules, unassign = self.fake_colab()
                with (
                    mock.patch.dict(sys.modules, modules),
                    contextlib.redirect_stdout(io.StringIO()),
                    contextlib.redirect_stderr(io.StringIO()),
                ):
                    with self.assertRaises(SystemExit) as ctx:
                        video.main(argv)
                self.assertEqual(ctx.exception.code, 2)
                unassign.assert_called_once_with()

        # Also verify default argv=None reads sys.argv[1:]
        modules, unassign = self.fake_colab()
        with (
            mock.patch.dict(sys.modules, modules),
            mock.patch.object(sys, "argv", ["l4_demo_video_factory.py", "--mode", "bogus", "--auto-unassign"]),
            contextlib.redirect_stderr(io.StringIO()),
        ):
            with self.assertRaises(SystemExit) as ctx:
                video.main()
        self.assertEqual(ctx.exception.code, 2)
        unassign.assert_called_once_with()

    def test_voice_unassigns_on_arg_validation_errors(self) -> None:
        cases = [
            ("invalid_variant", ["--outdir", "out", "--variant", "bogus", "--auto-unassign"]),
            ("invalid_variant_flag_first", ["--auto-unassign", "--outdir", "out", "--variant", "bogus"]),
            ("missing_outdir", ["--auto-unassign"]),
            ("missing_outdir_with_manifest", ["--manifest", "m.json", "--auto-unassign"]),
            ("bad_int_limit", ["--outdir", "out", "--limit", "abc", "--auto-unassign"]),
            ("bad_float_lufs", ["--outdir", "out", "--target-lufs", "nope", "--auto-unassign"]),
            ("bad_float_max_tp", ["--outdir", "out", "--max-tp", "nope", "--auto-unassign"]),
            ("unknown_flag", ["--outdir", "out", "--unknown-flag", "--auto-unassign"]),
            ("trailing_missing_opt_value", ["--outdir", "out", "--auto-unassign", "--manifest"]),
            ("unambiguous_prefix", ["--outdir", "out", "--variant", "bogus", "--auto"]),
            ("flag_before_double_dash", ["--outdir", "out", "--auto-unassign", "--", "--extra"]),
        ]
        for label, argv in cases:
            with self.subTest(label=label):
                modules, unassign = self.fake_colab()
                with (
                    mock.patch.dict(sys.modules, modules),
                    contextlib.redirect_stdout(io.StringIO()),
                    contextlib.redirect_stderr(io.StringIO()),
                ):
                    with self.assertRaises(SystemExit) as ctx:
                        voice.main(argv)
                self.assertEqual(ctx.exception.code, 2)
                unassign.assert_called_once_with()

        # Also verify default argv=None reads sys.argv[1:]
        modules, unassign = self.fake_colab()
        with (
            mock.patch.dict(sys.modules, modules),
            mock.patch.object(sys, "argv", ["voice_5gate_qa.py", "--variant", "bogus", "--auto-unassign"]),
            contextlib.redirect_stderr(io.StringIO()),
        ):
            with self.assertRaises(SystemExit) as ctx:
                voice.main()
        self.assertEqual(ctx.exception.code, 2)
        unassign.assert_called_once_with()

    def test_help_with_auto_unassign_does_not_unassign(self) -> None:
        help_cases = [
            ["--help", "--auto-unassign"],
            ["--auto-unassign", "--help"],
            ["-h", "--auto-unassign"],
            ["--auto-unassign", "-h"],
        ]
        for mod_name, mod in (("video", video), ("voice", voice)):
            for argv in help_cases:
                with self.subTest(script=mod_name, argv=argv):
                    modules, unassign = self.fake_colab()
                    with (
                        mock.patch.dict(sys.modules, modules),
                        mock.patch.object(mod, "maybe_unassign_colab", wraps=mod.maybe_unassign_colab) as spy,
                        contextlib.redirect_stdout(io.StringIO()),
                        contextlib.redirect_stderr(io.StringIO()),
                    ):
                        with self.assertRaises(SystemExit) as ctx:
                            mod.main(argv)
                    self.assertEqual(ctx.exception.code, 0)
                    spy.assert_not_called()
                    unassign.assert_not_called()

    def test_option_values_and_post_separator_do_not_trigger_unassign(self) -> None:
        video_non_flag_cases = [
            ("redact_terms_space_value", ["--input", "a.mp4", "--outdir", "out", "--redact-terms", "--auto-unassign"]),
            ("redact_terms_equals_value", ["--input", "a.mp4", "--outdir", "out", "--redact-terms=--auto-unassign", "--mode", "bogus"]),
            ("input_space_value", ["--input", "--auto-unassign", "--outdir", "out"]),
            ("outdir_space_value", ["--input", "a.mp4", "--outdir", "--auto-unassign"]),
            ("chained_missing_then_redact_value", ["--input", "--redact-terms", "--auto-unassign"]),
            ("missing_value_before_double_dash", ["--redact-terms", "--", "--auto-unassign"]),
            ("post_double_dash_positional", ["--input", "a.mp4", "--outdir", "out", "--", "--auto-unassign"]),
            ("abbreviated_redact_terms_value", ["--input", "a.mp4", "--outdir", "out", "--red", "--auto-unassign"]),
            ("explicit_equals_on_bool_flag", ["--input", "a.mp4", "--outdir", "out", "--mode", "bogus", "--auto-unassign=false"]),
        ]
        for label, argv in video_non_flag_cases:
            with self.subTest(script="video", label=label):
                modules, unassign = self.fake_colab()
                with (
                    mock.patch.dict(sys.modules, modules),
                    mock.patch.object(video, "maybe_unassign_colab", wraps=video.maybe_unassign_colab) as spy,
                    contextlib.redirect_stderr(io.StringIO()),
                ):
                    with self.assertRaises(SystemExit) as ctx:
                        video.main(argv)
                self.assertEqual(ctx.exception.code, 2)
                spy.assert_not_called()
                unassign.assert_not_called()

        voice_non_flag_cases = [
            ("manifest_space_value", ["--manifest", "--auto-unassign", "--outdir", "out"]),
            ("audio_dir_space_value", ["--audio-dir", "--auto-unassign", "--outdir", "out"]),
            ("outdir_space_value", ["--outdir", "--auto-unassign"]),
            ("whisper_model_equals_value", ["--whisper-model=--auto-unassign", "--outdir", "out", "--variant", "bogus"]),
            ("post_double_dash_positional", ["--outdir", "out", "--", "--auto-unassign"]),
            ("abbreviated_audio_dir_value", ["--outdir", "out", "--aud", "--auto-unassign"]),
            ("ambiguous_au_prefix", ["--outdir", "out", "--au"]),
            ("explicit_equals_on_bool_flag", ["--outdir", "out", "--variant", "bogus", "--auto-unassign=false"]),
        ]
        for label, argv in voice_non_flag_cases:
            with self.subTest(script="voice", label=label):
                modules, unassign = self.fake_colab()
                with (
                    mock.patch.dict(sys.modules, modules),
                    mock.patch.object(voice, "maybe_unassign_colab", wraps=voice.maybe_unassign_colab) as spy,
                    contextlib.redirect_stderr(io.StringIO()),
                ):
                    with self.assertRaises(SystemExit) as ctx:
                        voice.main(argv)
                self.assertEqual(ctx.exception.code, 2)
                spy.assert_not_called()
                unassign.assert_not_called()

    def test_omitted_or_negated_flag_does_not_unassign_on_arg_errors(self) -> None:
        cases = [
            ("video_omitted_invalid_choice", video, ["--input", "a.mp4", "--outdir", "out", "--mode", "bogus"]),
            ("video_omitted_missing_req", video, ["--input", "a.mp4"]),
            ("video_negated_flag", video, ["--input", "a.mp4", "--outdir", "out", "--no-auto-unassign"]),
            ("voice_omitted_invalid_variant", voice, ["--outdir", "out", "--variant", "bogus"]),
            ("voice_omitted_missing_req", voice, ["--manifest", "m.json"]),
            ("voice_negated_flag", voice, ["--outdir", "out", "--no-auto-unassign"]),
        ]
        for label, mod, argv in cases:
            with self.subTest(label=label):
                modules, unassign = self.fake_colab()
                with (
                    mock.patch.dict(sys.modules, modules),
                    mock.patch.object(mod, "maybe_unassign_colab", wraps=mod.maybe_unassign_colab) as spy,
                    contextlib.redirect_stderr(io.StringIO()),
                ):
                    with self.assertRaises(SystemExit) as ctx:
                        mod.main(argv)
                self.assertEqual(ctx.exception.code, 2)
                spy.assert_not_called()
                unassign.assert_not_called()

    def test_unassign_failure_warning_does_not_mask_arg_validation_exit(self) -> None:
        cases = [
            ("video", video, ["--input", "a.mp4", "--outdir", "out", "--mode", "bogus", "--auto-unassign"]),
            ("voice", voice, ["--outdir", "out", "--variant", "bogus", "--auto-unassign"]),
        ]
        for label, mod, argv in cases:
            with self.subTest(label=label):
                modules, unassign = self.fake_colab(side_effect=RuntimeError("RPC 503"))
                err_buf = io.StringIO()
                with mock.patch.dict(sys.modules, modules), contextlib.redirect_stderr(err_buf):
                    with self.assertRaises(SystemExit) as ctx:
                        mod.main(argv)
                self.assertEqual(ctx.exception.code, 2)
                unassign.assert_called_once_with()
                stderr_text = err_buf.getvalue()
                self.assertIn("WARN:", stderr_text)
                self.assertIn("RPC 503", stderr_text)
                self.assertEqual(stderr_text.count("usage:"), 1)


if __name__ == "__main__":
    unittest.main()
