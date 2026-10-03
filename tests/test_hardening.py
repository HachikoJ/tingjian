"""Regression tests for the production hardening tasks."""
import importlib.util
import io
import os
import tempfile
import unittest
import wave
import asyncio
from pathlib import Path
from unittest.mock import patch

from musiclib import proxy_server as proxy

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("radio_hardening", ROOT / "backend" / "app.py")
radio = importlib.util.module_from_spec(spec)
with patch.dict(os.environ, {"DATA_DIR": tempfile.mkdtemp(prefix="tingjian-hardening-")}):
    spec.loader.exec_module(radio)


def wav_bytes(seconds=1, channels=1, sample_width=2, rate=16000):
    stream = io.BytesIO()
    with wave.open(stream, "wb") as wav:
        wav.setnchannels(channels)
        wav.setsampwidth(sample_width)
        wav.setframerate(rate)
        wav.writeframes(b"\0" * int(rate * seconds * channels * sample_width))
    return stream.getvalue()


class InputAndStorageHardening(unittest.TestCase):
    def test_wav_info_requires_pcm16_mono_16khz_and_complete_data(self):
        rate, channels, size = radio._wav_info(wav_bytes())
        self.assertEqual((rate, channels), (16000, 1))
        self.assertGreater(size, 0)
        with self.assertRaises(radio.HTTPException):
            radio._wav_info(wav_bytes(channels=2))
        with self.assertRaises(radio.HTTPException):
            radio._wav_info(wav_bytes(sample_width=1))
        with self.assertRaises(radio.HTTPException):
            radio._wav_info(wav_bytes(rate=8000))

    def test_atomic_write_never_leaves_target_without_complete_content(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "state.json"
            radio._atomic_write_text(path, "完整内容")
            self.assertEqual(path.read_text(), "完整内容")
            self.assertFalse(any(path.parent.glob(".*.state.json.*")))

    def test_provider_url_rejects_insecure_and_private_hosts(self):
        for value in ("http://example.test/a", "https://127.0.0.1/a", "file:///tmp/a"):
            with self.subTest(value=value):
                with self.assertRaises(ValueError):
                    radio._validate_download_url(value)

    def test_production_docs_are_disabled(self):
        self.assertIsNone(radio.app.openapi_url)
        self.assertIsNone(radio.app.docs_url)

    def test_talk_schema_rejects_non_object_and_limits_text(self):
        self.assertEqual(radio.TalkLLMResponse.model_validate({}).reply, "")
        with self.assertRaises(Exception):
            radio.TalkLLMResponse.model_validate([])
        with self.assertRaises(Exception):
            radio.TalkLLMResponse.model_validate({"reply": "x" * 1001})

    def test_lyrics_can_be_disabled_by_source_policy(self):
        async def run():
            request = proxy.Request({"type": "http", "method": "GET", "path": "/lyrics/netease/1",
                                     "headers": [], "query_string": b"", "client": ("127.0.0.1", 1),
                                     "server": ("test", 80), "scheme": "http"})
            with patch.object(proxy, "ALLOW_FULL_LYRICS", False):
                response = await proxy.lyrics_route("netease", "1", request)
            self.assertEqual(response.status_code, 451)
        asyncio.run(run())

    def test_costly_route_returns_429_after_configured_limit(self):
        async def invoke():
            messages = []
            body = '{"message":"暂停","state":{}}'.encode()
            async def receive():
                return {"type": "http.request", "body": body, "more_body": False}

            async def send(message):
                messages.append(message)

            scope = {"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1",
                     "method": "POST", "scheme": "http", "path": "/api/intent",
                     "raw_path": b"/api/intent", "query_string": b"", "root_path": "",
                     "server": ("test", 80), "client": ("rate-test", 1234),
                     "headers": [(b"content-type", b"application/json")]}
            with patch.object(radio, "API_RATE_LIMIT", 1), patch.object(radio, "fetch_library", return_value=[]), \
                 patch.object(radio, "llm_json_async", return_value={"actions": []}), \
                 patch.object(radio, "_api_rate_buckets", {}):
                await radio.app(scope, receive, send)
                first = next(message["status"] for message in messages if message["type"] == "http.response.start")
                messages.clear()
                await radio.app(scope, receive, send)
                second = next(message["status"] for message in messages if message["type"] == "http.response.start")
            self.assertEqual(first, 200)
            self.assertEqual(second, 429)
        asyncio.run(invoke())


if __name__ == "__main__":
    unittest.main()
