"""Offline protocol and confidence checks. Does not open a microphone."""
import io
from pathlib import Path
import runpy
import struct
import subprocess
import sys
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
HOST = ROOT / "browsermate-firefox/native/voice.py"
voice = runpy.run_path(str(HOST))


class VoiceTest(unittest.TestCase):
    def test_builds_match(self):
        for name in ("native/install_voice.py", "native/voice.py", "voice/stream.js", "voice/transcribe.js"):
            self.assertEqual((ROOT / "browsermate-firefox" / name).read_bytes(),
                             (ROOT / "browsermate-chrome" / name).read_bytes())

    def test_changes_require_review(self):
        changed = voice["unstable"]
        self.assertFalse(changed("Open YouTube", "Open YouTube."))
        self.assertTrue(changed("", "Click it"))
        self.assertTrue(changed("Do not send it", "Do send it"))
        self.assertTrue(changed("Search for 13", "Search for 30"))

    def test_reject_unrelated_extension(self):
        for args in (["chrome-extension://another/"], ["manifest.json", "another@example.org"]):
            result = subprocess.run([sys.executable, "-I", str(HOST), *args], input=b"", capture_output=True)
            self.assertEqual(result.returncode, 1)
            self.assertEqual(result.stdout, b"")

    def test_reject_oversized_message_before_payload(self):
        with patch("sys.stdin") as stream:
            stream.buffer = io.BytesIO(struct.pack("=I", 65537))
            with self.assertRaises(ValueError):
                voice["receive"]()

    def test_validate_download_before_install(self):
        install = runpy.run_path(str(HOST.with_name("install_voice.py")))
        func = install["install_model"]
        with patch.dict(func.__globals__, BASE=ROOT / "nonexistent"):
            with self.assertRaisesRegex(SystemExit, "integrity"):
                func("ggml-tiny-q5_1.bin", "invalid", None)


if __name__ == "__main__":
    unittest.main()
