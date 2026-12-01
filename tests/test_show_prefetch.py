"""Background episodes yield quota and generation capacity to current playback."""
import asyncio
from concurrent.futures import Future
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import AsyncMock, patch

from aiohttp import web

from backend import music_sources
from test_frontend_contract import radio, request
from test_music_resolver import proxy


class ProgrammeFill(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.new = [{"title": f"New artist {i} - New song {i}", "artist": f"New artist {i}",
                     "rel": f"s/joox/new{i}.mp3", "discovery": True,
                     "themes": ["午后咖啡"]} for i in range(8)]
        self.cached = [{"title": f"Cached artist {i} - Cached song {i}",
                        "artist": f"Cached artist {i}", "rel": f"s/joox/cache{i}.mp3",
                        "_cached": True} for i in range(8)]
        self.theme = {"name": "午后咖啡", "slogan": "放松一下", "brief": "轻松"}

    async def make(self, exclude=(), recommendation=None):
        with patch.object(radio, "cached_songs", new=AsyncMock(return_value={"songs": self.cached, "status": "ready"})), \
                patch.object(radio, "verify_song", new=AsyncMock(return_value={"status": "limited", "retry_after": 60})) as verify, \
                patch.object(radio, "llm_json_async", new=AsyncMock(side_effect=RuntimeError("template"))), \
                patch.object(radio, "tts_to_mp3", new=AsyncMock(return_value=False)), \
                patch.object(radio, "ensure_fallback_voice", new=AsyncMock(return_value=False)):
            result = await radio.make_show(self.new, self.theme, "下午", "轻松", exclude, recommendation)
        return result, verify

    async def test_limited_new_candidates_are_filled_to_eight_from_verified_cache(self):
        result, verify = await self.make()
        songs = [item for item in result["items"] if item["kind"] == "song"]
        self.assertEqual(len(songs), 8)
        self.assertEqual(len({item["title"] for item in songs}), 8)
        self.assertTrue(all(item["title"].startswith("Cached artist") for item in songs))
        self.assertLessEqual(verify.await_count, 2)
        meta = result["meta"]["recommendation"]
        self.assertEqual(meta["cached_count"], 8)
        self.assertEqual(meta["shortfall"], 0)
        self.assertFalse(meta["partial"])

    async def test_cached_fill_keeps_recent_and_disliked_songs_out(self):
        exclude = [self.cached[0]["title"], self.cached[1]["title"]]
        result, _ = await self.make(exclude, {"personalize": True, "disliked": [self.cached[2]["title"]]})
        titles = {item["title"] for item in result["items"] if item["kind"] == "song"}
        self.assertEqual(len(titles), 5)
        self.assertFalse(titles & set(exclude + [self.cached[2]["title"]]))
        meta = result["meta"]["recommendation"]
        self.assertEqual(meta["count"], 5)
        self.assertEqual(meta["target_count"], 8)
        self.assertEqual(meta["shortfall"], 3)
        self.assertTrue(meta["partial"])

    async def test_cached_candidates_skip_online_resolution(self):
        with patch.object(radio, "verify_song", new=AsyncMock()) as verify:
            songs, checks = await radio.verify_recommendations(
                self.cached, self.cached, self.theme, [], None)
        verify.assert_not_awaited()
        self.assertEqual([song["title"] for song in songs], [song["title"] for song in self.cached])
        self.assertTrue(all(song["_verified"] for song in songs))
        self.assertEqual(checks, ["available"] * 8)

    async def test_foreground_verification_has_two_concurrent_candidates(self):
        active = peak = 0

        async def verify(song):
            nonlocal active, peak
            active += 1
            peak = max(peak, active)
            await asyncio.sleep(0)
            active -= 1
            return {"status": "available", "song": song}

        with patch.object(radio, "verify_song", side_effect=verify):
            songs, _ = await radio.verify_recommendations(self.new, self.new, self.theme, [], None)
        self.assertEqual(len(songs), 8)
        self.assertEqual(peak, 2)

    async def test_refill_does_not_reintroduce_recent_tracks(self):
        recent = [song["title"] for song in self.new[2:]]
        with patch.object(radio, "verify_song", new=AsyncMock(return_value={"status": "unavailable"})) as verify:
            songs, _ = await radio.verify_recommendations(self.new, self.new[:2], self.theme, recent, None)
        self.assertEqual(songs, [])
        self.assertEqual(verify.await_count, 2)

    async def test_failed_search_is_bounded_to_twenty_four_distinct_candidates(self):
        library = [{"title": f"Artist {i} - Song {i}", "rel": f"s/joox/{i}.mp3"} for i in range(100)]
        with patch.object(radio, "verify_song", new=AsyncMock(return_value={"status": "unavailable"})) as verify:
            songs, _ = await radio.verify_recommendations(library, library[:8], self.theme, [], None)
        self.assertEqual(songs, [])
        self.assertEqual(verify.await_count, 24)
        self.assertEqual(len({call.args[0]["rel"] for call in verify.await_args_list}), 24)


class BackgroundShows(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        patcher = patch.object(radio, "_show_prefetch_concurrency", asyncio.Semaphore(1))
        patcher.start()
        self.addCleanup(patcher.stop)
        self.catalog = [{"title": f"Artist - Song {i}", "rel": f"s/netease/{i}.mp3"}
                        for i in range(6)]

    async def test_background_narration_leaves_tts_slots_for_foreground(self):
        active = peak = 0

        async def synth(*args):
            nonlocal active, peak
            active += 1
            peak = max(peak, active)
            await asyncio.sleep(0)
            active -= 1
            return False

        token = radio._show_request_context.set({"prefetch": True, "retry_after": 0})
        try:
            with patch.object(radio, "_show_prefetch_tts_concurrency", asyncio.Semaphore(1)), \
                    patch.object(radio, "tts_to_mp3", side_effect=synth), \
                    patch.object(radio, "ensure_fallback_voice", new=AsyncMock(return_value=False)):
                await radio.segments_to_items([], [{"type": "talk", "text": "准备口播"}] * 4,
                                              "prefetch-test", add_song_fallback=False)
        finally:
            radio._show_request_context.reset(token)
        self.assertEqual(peak, 1)

    async def test_background_verification_batches_two_without_losing_order(self):
        active = peak = 0

        async def verify(song):
            nonlocal active, peak
            active += 1
            peak = max(peak, active)
            await asyncio.sleep(0)
            active -= 1
            return {"status": "available", "song": song}

        token = radio._show_request_context.set({"prefetch": True, "retry_after": 0})
        try:
            with patch.object(radio, "verify_song", side_effect=verify):
                songs, checks = await radio.verify_recommendations(
                    self.catalog, self.catalog, {}, [], {})
        finally:
            radio._show_request_context.reset(token)
        self.assertEqual(peak, 2)
        self.assertEqual(songs, self.catalog)
        self.assertEqual(checks, ["available"] * len(self.catalog))

    async def test_busy_background_returns_retry_and_foreground_keeps_working(self):
        started = asyncio.Event()

        async def show(*args):
            if radio._show_request_context.get()["prefetch"]:
                started.set()
                await asyncio.Event().wait()
            return {"meta": {"recommendation": {}}, "items": []}

        with patch.object(radio, "fetch_library", return_value=self.catalog), \
                patch.object(radio, "make_show", side_effect=show):
            task = asyncio.create_task(radio.api_show(radio.ShowReq(prefetch=True)))
            try:
                await asyncio.wait_for(started.wait(), 2)
                with self.assertRaises(radio.HTTPException) as error:
                    await radio.api_show(radio.ShowReq(prefetch=True))
                self.assertEqual(error.exception.status_code, 503)
                self.assertEqual(error.exception.detail, {"status": "temporary", "retry_after": 15})
                self.assertEqual((await radio.api_show(radio.ShowReq()))["items"], [])
            finally:
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
        self.assertFalse(radio._show_prefetch_concurrency.locked())
        self.assertIsNone(radio._show_request_context.get())

    async def test_background_exception_releases_slot_and_context(self):
        with patch.object(radio, "fetch_library", side_effect=RuntimeError("failed")):
            with self.assertRaises(RuntimeError):
                await radio.api_show(radio.ShowReq(prefetch=True))
        self.assertFalse(radio._show_prefetch_concurrency.locked())
        self.assertIsNone(radio._show_request_context.get())

    async def test_exact_resolver_cooldown_reaches_show_response(self):
        with patch.object(radio, "fetch_library", return_value=self.catalog[:1]), \
                patch.object(radio, "verify_song", new=AsyncMock(return_value={"status": "limited", "retry_after": 247})), \
                patch.object(radio, "playback_availability", new=AsyncMock(return_value={"status": "ready", "retry_after": 0})), \
                patch.object(radio, "llm_json_async") as narrator:
            status, body = await request("/api/show", {"prefetch": True})
        self.assertEqual(status, 429)
        self.assertEqual(json.loads(body)["detail"]["retry_after"], 247)
        narrator.assert_not_called()

    async def test_background_missing_tracks_remain_retryable(self):
        with patch.object(radio, "fetch_library", return_value=self.catalog[:1]), \
                patch.object(radio, "verify_song", new=AsyncMock(return_value={"status": "unavailable"})):
            status, body = await request("/api/show", {"prefetch": True})
        self.assertEqual(status, 503)
        self.assertEqual(json.loads(body)["detail"]["status"], "temporary")

    async def test_prefetch_flag_only_applies_inside_background_show(self):
        with patch.object(radio, "resolve_song_async", new=AsyncMock(return_value={"status": "temporary"})) as resolve:
            await radio.verify_song(self.catalog[0])
            self.assertNotIn("prefetch", resolve.call_args.kwargs)
            token = radio._show_request_context.set({"prefetch": True, "retry_after": 0})
            try:
                await radio.verify_song(self.catalog[0])
                self.assertTrue(resolve.call_args.kwargs["prefetch"])
            finally:
                radio._show_request_context.reset(token)

    async def test_client_transmits_prefetch_and_preserves_cooldown(self):
        received = []

        async def resolve(incoming):
            received.append(await incoming.json())
            return web.json_response({"status": "limited", "retry_after": 234})

        app = web.Application()
        app.router.add_post("/resolve", resolve)
        runner = web.AppRunner(app)
        await runner.setup()
        site = web.TCPSite(runner, "127.0.0.1", 0)
        await site.start()
        try:
            port = site._server.sockets[0].getsockname()[1]
            result = await music_sources.resolve_song_async(
                f"http://127.0.0.1:{port}/songs.txt", self.catalog[0], prefetch=True)
            await music_sources.resolve_song_async(f"http://127.0.0.1:{port}/songs.txt", self.catalog[0])
        finally:
            await runner.cleanup()
        self.assertTrue(received[0]["prefetch"])
        self.assertNotIn("prefetch", received[1])
        self.assertEqual(result["retry_after"], 234)


class BackgroundQuota(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        quota = patch.object(proxy, "_quota", proxy.RollingQuota(Path(directory.name) / "quota.sqlite3"))
        quota.start()
        self.addCleanup(quota.stop)
        proxy._api_cache.clear()
        proxy._play_cache.clear()
        proxy._recording_cache.clear()
        proxy._unsupported.clear()
        proxy._emergency_cooldown_until = 0

    def test_programme_candidate_spends_at_most_two_upstream_calls(self):
        def empty(*args, **kwargs):
            response = io.BytesIO(b"[]")
            response.status = 200
            return response

        with patch.object(proxy.urllib.request, "urlopen", side_effect=empty) as fetch:
            result = proxy.resolve(proxy.ResolveRequest(title="Missing", recommendation=True, discovery=True))
        self.assertEqual(result["status"], "temporary")
        self.assertEqual(fetch.call_count, 2)
        self.assertEqual(proxy._quota.inspect()["remaining"], 43)
        self.assertEqual(proxy._request_candidate_limit.get(), proxy.PREFETCH_RESOLVE_CALL_LIMIT)

    def test_per_candidate_budget_is_temporary_and_resets_for_the_next_song(self):
        def empty(*args, **kwargs):
            response = io.BytesIO(b"[]")
            response.status = 200
            return response

        with patch.object(proxy.urllib.request, "urlopen", side_effect=empty) as fetch:
            for title in ("Missing first", "Missing second"):
                before = fetch.call_count
                result = proxy.resolve(proxy.ResolveRequest(title=title, artist="Artist", prefetch=True))
                self.assertEqual(result["status"], "temporary")
                self.assertEqual(fetch.call_count - before, 6)
            self.assertIsNone(proxy._request_prefetch_calls.get())
            self.assertEqual(proxy._quota.inspect()["remaining"], 33)
            before = fetch.call_count
            result = proxy.resolve(proxy.ResolveRequest(title="Foreground song", artist="Artist"))
            self.assertEqual(result["status"], "unavailable")
            self.assertGreater(fetch.call_count - before, 6)

    def test_cached_and_coalesced_results_do_not_spend_candidate_budget(self):
        cached_url = proxy.API + "?types=search&name=cached"
        pending_url = proxy.API + "?types=search&name=pending"
        proxy._api_cache[cached_url] = (proxy.time.monotonic() + 300, (200, b"[]"))
        pending = Future()
        pending.set_result((200, b"[]"))
        proxy._api_pending[pending_url] = pending
        token = proxy._request_prefetch_calls.set(6)
        try:
            with patch.object(proxy.urllib.request, "urlopen") as fetch:
                self.assertEqual(proxy.http_get(cached_url), (200, b"[]"))
                self.assertEqual(proxy.http_get(pending_url), (200, b"[]"))
                with self.assertRaises(proxy.ResolveFailure) as error:
                    proxy.http_get(proxy.API + "?types=search&name=uncached")
            self.assertEqual(error.exception.status, "temporary")
            self.assertEqual(proxy._request_prefetch_calls.get(), 6)
            self.assertEqual(proxy._quota.inspect()["remaining"], 45)
            fetch.assert_not_called()
        finally:
            proxy._request_prefetch_calls.reset(token)
            proxy._api_pending.pop(pending_url, None)

    def test_background_leaves_twelve_calls_in_the_same_persistent_quota(self):
        with patch("musiclib.quota.time.time", return_value=1000):
            for _ in range(33):
                proxy._quota.inspect(reserve=True)
            with patch.object(proxy.urllib.request, "urlopen") as fetch:
                result = proxy.resolve(proxy.ResolveRequest(title="Song", artist="Artist", prefetch=True))
            fetch.assert_not_called()
            self.assertEqual(result["status"], "limited")
            self.assertEqual(result["retry_after"], 300)
            self.assertEqual(proxy.RollingQuota(proxy._quota.path).inspect()["remaining"], 12)
            self.assertFalse(proxy._request_prefetch.get())
            response = io.BytesIO(b"{}")
            response.status = 200
            with patch.object(proxy.urllib.request, "urlopen", return_value=response):
                self.assertEqual(proxy.http_get(proxy.API + "?types=url&id=current")[0], 200)
            self.assertEqual(proxy._quota.inspect()["remaining"], 11)

    def test_retry_waits_until_enough_entries_expire_for_background(self):
        with patch("musiclib.quota.time.time", return_value=1000):
            for _ in range(7):
                proxy._quota.inspect(reserve=True)
        with patch("musiclib.quota.time.time", return_value=1100):
            for _ in range(33):
                proxy._quota.inspect(reserve=True)
        with patch("musiclib.quota.time.time", return_value=1150):
            state = proxy._quota.inspect(reserve_limit=12)
            self.assertEqual(state["retry_after"], 250)
            self.assertEqual(proxy._quota.inspect(reserve_limit=3)["status"], "ready")
        with patch("musiclib.quota.time.time", return_value=1300):
            self.assertEqual(proxy._quota.inspect(reserve_limit=12)["retry_after"], 100)
        with patch("musiclib.quota.time.time", return_value=1400):
            self.assertEqual(proxy._quota.inspect(reserve_limit=12)["status"], "ready")


if __name__ == "__main__":
    unittest.main()
