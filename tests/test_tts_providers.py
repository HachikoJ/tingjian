"""Qwen TTS response parsing and provider failover."""
import base64
import importlib.util
import json
import os
from pathlib import Path
import sys
import tempfile
import types
import unittest
from unittest.mock import AsyncMock, patch


ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("radio_tts", ROOT / "backend" / "app.py")
radio = importlib.util.module_from_spec(spec)
with patch.dict(os.environ, {"DATA_DIR": tempfile.mkdtemp(prefix="tingjian-tts-")}):
    spec.loader.exec_module(radio)


class QwenSynthesis(unittest.IsolatedAsyncioTestCase):
    def test_announcement_text_change_invalidates_cached_audio(self):
        before = radio._announcement_path("limited")
        with patch.dict(radio.ANNOUNCEMENT_LINES, {"limited": "新的短提醒。"}):
            self.assertNotEqual(before, radio._announcement_path("limited"))

    async def test_inline_base64_audio_is_normalized_and_written(self):
        response = {"output": {"audio": {"data": base64.b64encode(b"WAV").decode()}}}
        with tempfile.TemporaryDirectory() as directory, \
                patch.object(radio, "post_provider", new=AsyncMock(return_value=json.dumps(response).encode())) as post, \
                patch.object(radio, "_download_audio", new=AsyncMock()) as download, \
                patch.object(radio, "normalize_speech", return_value=b"MP3") as normalize:
            target = Path(directory) / "voice.mp3"
            ok = await radio.qwen_synth("欢迎收听", target)
            self.assertTrue(ok)
            self.assertEqual(target.read_bytes(), b"MP3")
            request = post.await_args.args[0]
        download.assert_not_awaited()
        normalize.assert_called_once_with(b"WAV")
        body = json.loads(request.data.decode())
        self.assertTrue(request.full_url.endswith(
            "/services/aigc/multimodal-generation/generation"))
        self.assertEqual(body["model"], "qwen3-tts-flash")
        self.assertEqual(body["input"]["voice"], "Maia")
        self.assertEqual(body["input"]["language_type"], "Chinese")
        self.assertIn("Authorization", request.headers)
        self.assertNotIn("instructions", body["input"])

    async def test_instruct_model_keeps_style_instructions(self):
        response = {"output": {"audio": {"data": base64.b64encode(b"WAV").decode()}}}
        with tempfile.TemporaryDirectory() as directory, \
                patch.object(radio, "QWEN_TTS_MODEL", "qwen3-tts-instruct-flash"), \
                patch.object(radio, "post_provider", new=AsyncMock(return_value=json.dumps(response).encode())) as post, \
                patch.object(radio, "normalize_speech", return_value=b"MP3"):
            self.assertTrue(await radio.qwen_synth("欢迎收听", Path(directory) / "voice.mp3"))
        body = json.loads(post.await_args.args[0].data)
        self.assertEqual(body["input"]["instructions"], radio.QWEN_TTS_INSTRUCTIONS)

    async def test_audio_url_is_downloaded_without_provider_auth(self):
        response = {"output": {"audio": {"url": "https://example.test/audio.wav"}}}
        with tempfile.TemporaryDirectory() as directory, \
                patch.object(radio, "post_provider", new=AsyncMock(return_value=json.dumps(response).encode())), \
                patch.object(radio, "_download_audio", new=AsyncMock(return_value=b"WAV")) as download, \
                patch.object(radio, "normalize_speech", return_value=b"MP3"):
            target = Path(directory) / "voice.mp3"
            ok = await radio.qwen_synth("欢迎收听", target)
            self.assertTrue(ok)
            self.assertEqual(target.read_bytes(), b"MP3")
        download.assert_awaited_once_with("https://example.test/audio.wav")

    async def test_qwen_oss_http_url_is_upgraded_to_https(self):
        response = {"output": {"audio": {
            "url": "http://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/audio.wav?signature=test"
        }}}
        with tempfile.TemporaryDirectory() as directory, \
                patch.object(radio, "post_provider", new=AsyncMock(return_value=json.dumps(response).encode())), \
                patch.object(radio, "_download_audio", new=AsyncMock(return_value=b"WAV")) as download, \
                patch.object(radio, "normalize_speech", return_value=b"MP3"):
            self.assertTrue(await radio.qwen_synth("欢迎收听", Path(directory) / "voice.mp3"))
        download.assert_awaited_once_with(
            "https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/audio.wav?signature=test")

    async def test_other_http_audio_url_still_fails_validation(self):
        response = {"output": {"audio": {"url": "http://example.test/audio.wav"}}}
        with tempfile.TemporaryDirectory() as directory, \
                patch.object(radio, "post_provider", new=AsyncMock(return_value=json.dumps(response).encode())):
            target = Path(directory) / "voice.mp3"
            with self.assertRaises(radio.TTSProviderFailure):
                await radio.qwen_synth("欢迎收听", target)
            self.assertFalse(target.exists())


class TTSRouting(unittest.IsolatedAsyncioTestCase):
    async def test_non_retryable_provider_failure_skips_duplicate_calls(self):
        failure = radio.TTSProviderFailure("unauthorized", retryable=False)
        with patch.object(radio, "DASHSCOPE_API_KEY", "qwen-key"), \
                patch.object(radio, "MINIMAX_KEY", ""), \
                patch.object(radio, "qwen_synth", new=AsyncMock(side_effect=failure)) as qwen:
            ok = await radio.tts_to_mp3("欢迎收听", "/tmp/voice.mp3")
        self.assertFalse(ok)
        self.assertEqual(qwen.await_count, 1)

    async def test_retryable_provider_failure_is_bounded_to_three_attempts(self):
        failure = radio.TTSProviderFailure("temporary", retryable=True)
        with patch.object(radio, "DASHSCOPE_API_KEY", "qwen-key"), \
                patch.object(radio, "MINIMAX_KEY", ""), \
                patch.object(radio, "qwen_synth", new=AsyncMock(side_effect=failure)) as qwen, \
                patch.object(radio.asyncio, "sleep", new=AsyncMock()):
            ok = await radio.tts_to_mp3("欢迎收听", "/tmp/voice.mp3")
        self.assertFalse(ok)
        self.assertEqual(qwen.await_count, 3)

    async def test_local_tts_precedes_cloud_providers(self):
        with patch.object(radio, "LOCAL_TTS_URL", "http://127.0.0.1:8101"), \
                patch.object(radio, "local_synth", new=AsyncMock(return_value=True)) as local, \
                patch.object(radio, "qwen_synth", new=AsyncMock(return_value=True)) as qwen:
            ok = await radio.tts_to_mp3("欢迎收听", "/tmp/voice.mp3")
        self.assertTrue(ok)
        local.assert_awaited_once()
        qwen.assert_not_awaited()

    async def test_local_tts_failure_falls_back_to_qwen(self):
        with patch.object(radio, "LOCAL_TTS_URL", "http://127.0.0.1:8101"), \
                patch.object(radio, "DASHSCOPE_API_KEY", "qwen-key"), \
                patch.object(radio, "local_synth", new=AsyncMock(return_value=False)), \
                patch.object(radio, "qwen_synth", new=AsyncMock(return_value=True)) as qwen:
            ok = await radio.tts_to_mp3("欢迎收听", "/tmp/voice.mp3")
        self.assertTrue(ok)
        qwen.assert_awaited_once()

    async def test_qwen_failure_falls_back_to_minimax(self):
        with patch.object(radio, "DASHSCOPE_API_KEY", "qwen-key"), \
                patch.object(radio, "MINIMAX_KEY", "minimax-key"), \
                patch.object(radio, "qwen_synth", new=AsyncMock(return_value=False)) as qwen, \
                patch.object(radio, "minimax_synth", new=AsyncMock(return_value=True)) as minimax, \
                patch.object(radio.asyncio, "sleep", new=AsyncMock()):
            ok = await radio.tts_to_mp3("欢迎收听", "/tmp/voice.mp3")
        self.assertTrue(ok)
        self.assertEqual(qwen.await_count, 3)
        minimax.assert_awaited_once()

    async def test_edge_tts_is_last_resort_when_cloud_providers_fail(self):
        async def save(path):
            Path(path).write_bytes(b"WAV")
        communicate = types.SimpleNamespace(save=save)
        edge_tts = types.SimpleNamespace(Communicate=lambda text, voice: communicate)
        with tempfile.TemporaryDirectory() as directory, \
                patch.object(radio, "DASHSCOPE_API_KEY", "qwen-key"), \
                patch.object(radio, "MINIMAX_KEY", ""), \
                patch.object(radio, "qwen_synth", new=AsyncMock(return_value=False)), \
                patch.object(radio.asyncio, "sleep", new=AsyncMock()), \
                patch.dict(sys.modules, {"edge_tts": edge_tts}), \
                patch.object(radio, "normalize_speech", return_value=b"MP3"):
            target = Path(directory) / "voice.mp3"
            target.write_bytes(b"WAV")
            ok = await radio.tts_to_mp3("欢迎收听", target)
            self.assertTrue(target.exists())
        self.assertTrue(ok)

    def test_cooldown_revision_tracks_qwen_voice(self):
        self.assertNotEqual(radio.COOLDOWN_CONTENT_VERSION,
                            radio._cooldown_revision(qwen_voice="Serena"))

    def test_cooldown_revision_tracks_local_tts_model(self):
        self.assertNotEqual(radio.COOLDOWN_CONTENT_VERSION,
                            radio._cooldown_revision(local_url="http://127.0.0.1:8101",
                                                     local_cache_id="sherpa-melo-zh-en-v2"))

    def test_cached_announcements_and_fallback_lines_are_voice_versioned(self):
        notice = radio._announcement_path("limited").name
        fallback = radio._fallback_path(0).name
        self.assertIn(radio.COOLDOWN_CONTENT_VERSION, notice)
        self.assertIn(radio.COOLDOWN_CONTENT_VERSION, fallback)
        self.assertNotEqual(notice, "notice_v1_limited.mp3")
        self.assertNotEqual(fallback, "fb_0.mp3")


if __name__ == "__main__":
    unittest.main()
