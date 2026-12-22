"""
Tests for the parts of the Colab scripts that need no GPU, ffmpeg or extra packages.
Run: python -m unittest discover -s scripts/colab
"""

import json
import re
import struct
import sys
import tempfile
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


if __name__ == "__main__":
    unittest.main()
