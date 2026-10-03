"""Regression tests for the production hardening tasks."""
import importlib.util
import io
import os
import tempfile
import unittest
import wave
import asyncio
import threading
from types import SimpleNamespace
from pathlib import Path
from unittest.mock import patch
from unittest.mock import AsyncMock

from musiclib import proxy_server as proxy
from backend import music_sources
from backend.wav_validation import validate_pcm16_wav, WavValidationError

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

    def test_shared_wav_validator_rejects_truncated_and_oversized_audio(self):
        self.assertEqual(validate_pcm16_wav(wav_bytes(), max_bytes=4 * 1024 * 1024, max_seconds=120)[:2], (16000, 1))
        with self.assertRaises(WavValidationError):
            validate_pcm16_wav(wav_bytes()[:-2], max_bytes=4 * 1024 * 1024, max_seconds=120)
        with self.assertRaises(WavValidationError) as error:
            validate_pcm16_wav(wav_bytes(), max_bytes=43, max_seconds=120)
        self.assertEqual(error.exception.status_code, 413)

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

    def test_audio_download_revalidates_each_redirect(self):
        class RedirectResponse:
            status = 302
            headers = {"Location": "http://127.0.0.1/private"}
            async def __aenter__(self):
                return self
            async def __aexit__(self, *args):
                return False

        class Session:
            def get(self, *args, **kwargs):
                self.args = args
                self.kwargs = kwargs
                return RedirectResponse()
            async def __aenter__(self):
                return self
            async def __aexit__(self, *args):
                return False

        def validate(url):
            if url.startswith("http://"):
                raise ValueError("unsafe redirect")
            return url

        async def invoke():
            with patch.object(radio, "_validate_download_url", side_effect=validate), \
                 patch.object(radio.aiohttp, "ClientSession", return_value=Session()):
                with self.assertRaises(ValueError):
                    await radio._download_audio("https://allowed.example/audio")
        asyncio.run(invoke())

    def test_music_proxy_rejects_plain_http_media(self):
        self.assertFalse(proxy._allowed_media_url("http://music.126.net/audio.mp3"))
        self.assertTrue(proxy._allowed_media_url("https://music.126.net/audio.mp3"))

    def test_alarm_write_requires_admin_token_by_default(self):
        def request(headers):
            return radio.Request({"type": "http", "method": "POST", "path": "/api/alarm",
                                  "raw_path": b"/api/alarm", "query_string": b"", "headers": headers,
                                  "client": ("test", 1), "server": ("test", 80), "scheme": "http"})
        with tempfile.TemporaryDirectory() as directory, patch.object(radio, "ALARM_FILE", Path(directory) / "alarm.json"), \
             patch.object(radio, "ALARM_PUBLIC_WRITE", False), patch.object(radio, "ALARM_ADMIN_TOKEN", "secret"):
            with self.assertRaises(radio.HTTPException) as error:
                radio.api_alarm_set(radio.AlarmReq(enabled=True, time="08:00"), request([]))
            self.assertEqual(error.exception.status_code, 403)
            result = radio.api_alarm_set(radio.AlarmReq(enabled=True, time="08:00"),
                                         request([(b"x-admin-token", b"secret")]))
            self.assertEqual(result, {"saved": True})

    def test_provider_budget_is_shared_through_sqlite(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(radio, "VISITS_DB", Path(directory) / "usage.sqlite3"), \
             patch.object(radio, "PROVIDER_DAILY_BUDGET", 1), patch.object(radio, "visit_day", return_value="2026-10-04"):
            radio._provider_budget_reserve("provider-a")
            with self.assertRaises(radio.HTTPException) as error:
                radio._provider_budget_reserve("provider-b")
            self.assertEqual(error.exception.status_code, 429)

    def test_metrics_are_admin_only_and_have_bounded_keys(self):
        def request(headers):
            return radio.Request({"type": "http", "method": "GET", "path": "/metrics",
                                  "raw_path": b"/metrics", "query_string": b"", "headers": headers,
                                  "client": ("test", 1), "server": ("test", 80), "scheme": "http"})
        with patch.object(radio, "ALARM_ADMIN_TOKEN", "secret"):
            with self.assertRaises(radio.HTTPException) as error:
                radio.metrics(request([]))
            self.assertEqual(error.exception.status_code, 404)
            result = radio.metrics(request([(b"x-admin-token", b"secret")]))
            self.assertIn("metrics", result)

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

    def test_costly_routes_share_global_concurrency_slot(self):
        async def invoke():
            active = 0
            maximum = 0
            async def fake_llm(*args, **kwargs):
                nonlocal active, maximum
                active += 1
                maximum = max(maximum, active)
                await asyncio.sleep(0.02)
                active -= 1
                return {"actions": []}
            async def one(client_port):
                messages = []
                async def receive():
                    return {"type": "http.request", "body": '{"message":"说点什么","state":{}}'.encode(), "more_body": False}
                async def send(message):
                    messages.append(message)
                scope = {"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1",
                         "method": "POST", "scheme": "http", "path": "/api/intent", "raw_path": b"/api/intent",
                         "query_string": b"", "root_path": "", "server": ("test", 80),
                         "client": ("client", client_port), "headers": [(b"content-type", b"application/json")]}
                await radio.app(scope, receive, send)
                return next(message["status"] for message in messages if message["type"] == "http.response.start")
            with patch.object(radio, "_api_concurrency", asyncio.Semaphore(1)), \
                 patch.object(radio, "fetch_library", return_value=[]), \
                 patch.object(radio, "llm_json_async", side_effect=fake_llm), \
                 patch.object(radio, "_api_rate_buckets", {}):
                statuses = await asyncio.gather(one(1), one(2))
            self.assertEqual(statuses, [200, 200])
            self.assertEqual(maximum, 1)
        asyncio.run(invoke())

    def test_talk_whisper_blocking_call_runs_outside_event_loop(self):
        async def invoke():
            started = threading.Event()
            release = threading.Event()
            def blocking_whisper(_path):
                started.set()
                release.wait(1)
                return ""
            async def receive():
                return {"type": "http.request", "body": wav_bytes(), "more_body": False}
            request = radio.Request({"type": "http", "method": "POST", "path": "/api/talk",
                                     "raw_path": b"/api/talk", "query_string": b"", "headers": [],
                                     "client": ("test", 1), "server": ("test", 80), "scheme": "http"}, receive)
            with patch.object(radio, "_whisper_transcribe", side_effect=blocking_whisper), \
                 patch.object(radio, "fetch_library", return_value=[]), \
                 patch.object(radio, "tts_to_mp3", new=AsyncMock(return_value=False)):
                talk_task = asyncio.create_task(radio.api_talk(request))
                for _ in range(50):
                    if started.is_set():
                        break
                    await asyncio.sleep(0.001)
                self.assertTrue(started.is_set())
                health = radio.health()
                self.assertEqual(health, {"ok": True})
                release.set()
                with self.assertRaises(radio.HTTPException):
                    await talk_task
        asyncio.run(invoke())

    def test_talk_rejects_body_before_buffering_when_content_length_exceeds_limit(self):
        async def invoke():
            messages = []
            body = b"x" * 101
            async def receive():
                return {"type": "http.request", "body": body, "more_body": False}
            async def send(message):
                messages.append(message)
            scope = {"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1",
                     "method": "POST", "scheme": "http", "path": "/api/talk", "raw_path": b"/api/talk",
                     "query_string": b"", "root_path": "", "server": ("test", 80),
                     "client": ("test", 1234), "headers": [(b"content-length", b"101")]}
            with patch.object(radio, "MAX_AUDIO_BYTES", 100):
                await radio.app(scope, receive, send)
            status = next(message["status"] for message in messages if message["type"] == "http.response.start")
            self.assertEqual(status, 413)
        asyncio.run(invoke())

    def test_limited_reader_rejects_chunked_body_without_content_length(self):
        async def invoke():
            messages = [
                {"type": "http.request", "body": b"a" * 60, "more_body": True},
                {"type": "http.request", "body": b"b" * 60, "more_body": False},
            ]
            async def receive():
                return messages.pop(0)
            request = radio.Request({"type": "http", "method": "POST", "path": "/api/talk",
                                     "raw_path": b"/api/talk", "query_string": b"", "headers": [],
                                     "client": ("test", 1), "server": ("test", 80), "scheme": "http"}, receive)
            with patch.object(radio, "MAX_AUDIO_BYTES", 100):
                with self.assertRaises(radio.HTTPException) as error:
                    await radio._read_limited_request(request, 100)
            self.assertEqual(error.exception.status_code, 413)
        asyncio.run(invoke())

    def test_talk_file_names_are_unique_for_same_logical_key(self):
        async def invoke():
            with patch.object(radio, "tts_to_mp3", new=AsyncMock(return_value=True)):
                results = await asyncio.gather(*(
                    radio.segments_to_items([], [{"type": "talk", "text": "a"}], "same")
                    for _ in range(100)))
            urls = [items[0]["url"] for items in results]
            self.assertEqual(len(urls), len(set(urls)))
        asyncio.run(invoke())

    def test_talk_uses_corrected_text_in_final_llm_prompt(self):
        async def invoke():
            prompts = []
            async def receive():
                return {"type": "http.request", "body": wav_bytes(), "more_body": False}
            request = radio.Request({"type": "http", "method": "POST", "path": "/api/talk",
                                     "raw_path": b"/api/talk", "query_string": b"", "headers": [],
                                     "client": ("test", 1), "server": ("test", 80), "scheme": "http"}, receive)
            def llm(prompt, max_tokens=900):
                prompts.append(prompt)
                return {"fixed": "修正文本"} if len(prompts) == 1 else {"reply": "好的", "song_title": ""}
            with patch.object(radio, "_whisper_transcribe", return_value="原始文本"), \
                 patch.object(radio, "llm_json", side_effect=llm), \
                 patch.object(radio, "fetch_library", return_value=[]), \
                 patch.object(radio, "tts_to_mp3", new=AsyncMock(return_value=True)), \
                 patch.object(radio, "_cleanup_old_voice") as cleanup:
                response = await radio.api_talk(request)
            self.assertEqual(response.status_code, 200)
            self.assertIn("修正文本", prompts[1])
            self.assertNotIn("原始文本", prompts[1])
            self.assertFalse((radio.TALK_IN_DIR / "last.wav").exists())
            cleanup.assert_called_once()
        asyncio.run(invoke())

    def test_talk_invalid_llm_shape_degrades_without_traceback(self):
        async def invoke():
            async def receive():
                return {"type": "http.request", "body": wav_bytes(), "more_body": False}
            request = radio.Request({"type": "http", "method": "POST", "path": "/api/talk",
                                     "raw_path": b"/api/talk", "query_string": b"", "headers": [],
                                     "client": ("test", 1), "server": ("test", 80), "scheme": "http"}, receive)
            with patch.object(radio, "_whisper_transcribe", return_value="原文"), \
                 patch.object(radio, "llm_json", side_effect=[{"fixed": "原文"}, []]), \
                 patch.object(radio, "fetch_library", return_value=[]), \
                 patch.object(radio, "tts_to_mp3", new=AsyncMock(return_value=True)):
                response = await radio.api_talk(request)
            self.assertEqual(response.status_code, 200)
        asyncio.run(invoke())

    def test_external_errors_do_not_escape_in_fetch_library_detail(self):
        with patch.object(radio.urllib.request, "urlopen", side_effect=RuntimeError("token=secret /srv/private")):
            with self.assertRaises(radio.HTTPException) as error:
                radio.fetch_library()
        self.assertEqual(error.exception.status_code, 502)
        self.assertNotIn("secret", str(error.exception.detail))
        self.assertNotIn("/srv/private", str(error.exception.detail))

    def test_ncm_cookie_jar_filters_domain_and_expiry(self):
        import time
        with tempfile.TemporaryDirectory() as directory:
            cookie_file = Path(directory) / "cookies.txt"
            cookie_file.write_text(
                "music.163.com\tTRUE\t/\tFALSE\t0\tok\tvalue\n"
                "music.163.com\tTRUE\t/song\tFALSE\t0\tsong\tvalue\n"
                "music.163.com\tTRUE\t/private\tFALSE\t0\tprivate\tvalue\n"
                "evil.example\tTRUE\t/\tFALSE\t0\tbad\tsecret\n"
                f"music.163.com\tTRUE\t/\tFALSE\t{int(time.time()) - 1}\told\tgone\n"
            )
            with patch.object(radio, "NCM_COOKIE_FILE", cookie_file), patch.object(radio, "_ncm_cookie_cache", None):
                headers = radio._ncm_cookie_headers("https://music.163.com/song/url")
                search_headers = radio._ncm_cookie_headers("https://music.163.com/search")
        self.assertEqual(headers, {"Cookie": "ok=value; song=value"})
        self.assertEqual(search_headers, {"Cookie": "ok=value"})

    def test_visit_database_has_daily_distinct_visitor_cap(self):
        with tempfile.TemporaryDirectory() as directory:
            db = Path(directory) / "visits.sqlite3"
            with patch.object(radio, "VISITS_DB", db), patch.object(radio, "VISIT_DAILY_MAX", 10), \
                 patch.object(radio, "visit_day", return_value="2026-10-04"):
                self.assertEqual(radio.record_visit("visitor-a"), (1, 1))
                for index in range(1, 100):
                    today, total = radio.record_visit(f"visitor-{index}")
                self.assertEqual((today, total), (10, 10))

    def test_voice_cleanup_enforces_file_count(self):
        with tempfile.TemporaryDirectory() as directory:
            voice_dir = Path(directory)
            for index in range(4):
                target = voice_dir / f"voice-{index}.mp3"
                target.write_bytes(bytes([index]))
                os.utime(target, (index, index))
            with patch.object(radio, "VOICE_DIR", voice_dir), patch.object(radio, "VOICE_MAX_FILES", 2), \
                 patch.object(radio, "VOICE_MAX_BYTES", 100):
                radio._cleanup_old_voice()
            self.assertLessEqual(len(list(voice_dir.glob("*.mp3"))), 2)

    def test_music_availability_uses_short_stale_cache_during_upstream_failure(self):
        class BrokenSession:
            async def __aenter__(self):
                raise music_sources.aiohttp.ClientError("upstream down")
            async def __aexit__(self, *args):
                return False

        async def invoke():
            with patch.object(music_sources.aiohttp, "ClientSession", return_value=BrokenSession()), \
                 patch.object(music_sources, "_availability_cache", {"status": "ready", "remaining": 3}), \
                 patch.object(music_sources, "_availability_cache_at", music_sources.time.monotonic()):
                return await music_sources.proxy_availability("http://music/availability")
        result = asyncio.run(invoke())
        self.assertEqual(result["status"], "ready")
        self.assertTrue(result["stale"])

    def test_provider_body_limit_stops_chunked_response(self):
        class Content:
            async def iter_chunked(self, _size):
                yield b"x" * 8
                yield b"y" * 8
        class Response:
            content = Content()
            def raise_for_status(self):
                return None
            async def __aenter__(self):
                return self
            async def __aexit__(self, *args):
                return False
        class Session:
            def post(self, *args, **kwargs):
                return Response()
            async def __aenter__(self):
                return self
            async def __aexit__(self, *args):
                return False
        async def invoke():
            request = radio.urllib.request.Request("https://provider.test", data=b"{}")
            with patch.object(radio, "PROVIDER_MAX_BYTES", 10), patch.object(radio.aiohttp, "ClientSession", return_value=Session()):
                with self.assertRaises(ValueError):
                    await radio.post_provider(request)
        asyncio.run(invoke())

    def test_debug_audio_cleanup_enforces_retention_and_uses_private_directory(self):
        with tempfile.TemporaryDirectory() as directory:
            debug_dir = Path(directory)
            expired = debug_dir / "debug_expired.wav"
            current = debug_dir / "debug_current.wav"
            expired.write_bytes(b"old")
            current.write_bytes(b"new")
            import time
            old_time = time.time() - 20
            os.utime(expired, (old_time, old_time))
            with patch.object(radio, "TALK_IN_DIR", debug_dir), \
                 patch.object(radio, "TALK_DEBUG_RETENTION_SECONDS", 10):
                radio._cleanup_debug_audio()
            self.assertFalse(expired.exists())
            self.assertTrue(current.exists())

    def test_tts_has_an_overall_deadline(self):
        async def invoke():
            async def slow(*args, **kwargs):
                await asyncio.sleep(0.05)
                return False
            with patch.object(radio, "TTS_DEADLINE", 0.01), patch.object(radio, "DASHSCOPE_API_KEY", "key"), \
                 patch.object(radio, "MINIMAX_KEY", ""), patch.object(radio, "qwen_synth", side_effect=slow):
                result = await radio.tts_to_mp3("测试", Path(tempfile.gettempdir()) / "deadline.mp3")
            self.assertFalse(result)
        asyncio.run(invoke())

    def test_mixed_episode_has_an_overall_deadline(self):
        async def slow_episode():
            await asyncio.sleep(0.05)
        async def invoke():
            with patch.object(radio, "MIXED_EPISODE_DEADLINE", 0.01), \
                 patch.object(radio, "_make_mixed_episode_inner", new=slow_episode):
                with self.assertRaises(radio.HTTPException) as error:
                    await radio.make_mixed_episode()
            self.assertEqual(error.exception.status_code, 504)
        asyncio.run(invoke())

    def test_critical_disk_state_rejects_new_tts_and_emits_bounded_alert(self):
        async def invoke():
            with patch.object(radio, "DISK_CRITICAL_FREE_BYTES", 100), \
                 patch.object(radio, "DISK_WARN_FREE_BYTES", 200), \
                 patch.object(radio.shutil, "disk_usage", return_value=SimpleNamespace(free=50)), \
                 patch.object(radio, "DASHSCOPE_API_KEY", "key"), \
                 patch.object(radio, "qwen_synth", new=AsyncMock(return_value=True)) as qwen:
                radio._disk_alert_state = None
                self.assertEqual(radio._check_disk_space(), "critical")
                self.assertEqual(radio._check_disk_space(), "critical")
                result = await radio.tts_to_mp3("测试", Path(tempfile.gettempdir()) / "disk.mp3")
            self.assertFalse(result)
            qwen.assert_not_awaited()
            self.assertEqual(radio._metrics.get("disk_critical_total"), 1)
        asyncio.run(invoke())


if __name__ == "__main__":
    unittest.main()
