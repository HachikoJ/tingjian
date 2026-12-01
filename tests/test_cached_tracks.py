"""Cached music remains available during GD cooldown without new API calls."""
from collections import OrderedDict
import json
import time
import unittest
from unittest.mock import AsyncMock, patch

from test_music_resolver import proxy
from test_frontend_contract import radio, request


class CachedTracks(unittest.TestCase):
    def setUp(self):
        now = time.monotonic()
        cache = OrderedDict()
        recordings = OrderedDict()
        for index in range(8):
            key = ("netease", str(index))
            cache[key] = (now + 45, f"https://music.126.net/{index}.mp3", now + 3600)
            recordings[key] = (now + 3600, {"name": f"Song {index}", "artist": f"Artist {index}"})
        for name, value in [("_play_cache", cache), ("_recording_cache", recordings)]:
            patcher = patch.object(proxy, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def test_eight_cached_songs_do_not_call_gd_during_limit(self):
        with patch.object(proxy, "_api_data") as gd, patch.object(proxy, "_media_available") as probe:
            data = proxy.cached_tracks(proxy.CachedRequest())
        self.assertEqual(len(data["songs"]), 8)
        self.assertTrue(all(song["_cached"] and song["_verified"] for song in data["songs"]))
        gd.assert_not_called()
        probe.assert_not_called()

    def test_stale_verification_probes_existing_cdn_address_only(self):
        proxy._play_cache[("netease", "0")] = (
            time.monotonic() - 1, "https://music.126.net/0.mp3", time.monotonic() + 3600)
        with patch.object(proxy, "_api_data") as gd, \
                patch.object(proxy, "_media_available", return_value=True) as probe:
            data = proxy.cached_tracks(proxy.CachedRequest(limit=1))
        self.assertEqual(len(data["songs"]), 1)
        probe.assert_called_once()
        gd.assert_not_called()

    def test_excludes_and_expired_addresses_are_not_reused(self):
        proxy._play_cache[("netease", "1")] = (0, "https://music.126.net/1.mp3", 0)
        data = proxy.cached_tracks(proxy.CachedRequest(exclude=["Artist 0 - Song 0"]))
        self.assertEqual(len(data["songs"]), 6)
        self.assertFalse({"0", "1"} & {song["id"] for song in data["songs"]})

    def test_candidate_budget_does_not_restrict_explicit_requests(self):
        observed = []

        def resolve(payload):
            observed.append((proxy._request_prefetch_calls.get(), proxy._request_candidate_limit.get()))
            return {"status": "temporary"}

        with patch.object(proxy, "_resolve_recording", side_effect=resolve):
            proxy.resolve(proxy.ResolveRequest(title="Song", recommendation=True, discovery=True))
            proxy.resolve(proxy.ResolveRequest(title="Song"))
        self.assertEqual(observed, [(0, 2), (None, proxy.PREFETCH_RESOLVE_CALL_LIMIT)])
        self.assertIsNone(proxy._request_prefetch_calls.get())


class CachedPlaybackAPI(unittest.IsolatedAsyncioTestCase):
    async def test_quota_short_programme_is_filled_with_explicit_older_cache(self):
        library = [{"title": f"New artist {i} - New {i}", "artist": f"New artist {i}",
                    "rel": f"s/netease/new{i}.mp3"} for i in range(8)]
        older = [{"title": f"Old artist {i} - Old {i}", "artist": f"Old artist {i}",
                  "rel": f"s/netease/old{i}.mp3", "_cached": True} for i in range(6)]
        exclude = [song["title"] for song in older] + [f"Recent artist - Recent {i}" for i in range(16)]
        from test_frontend_contract import verified

        calls = 0

        async def limited(song, exclude=()):
            nonlocal calls
            calls += 1
            return await verified(song) if calls <= 2 else {"status": "limited", "retry_after": 60}

        with patch.object(radio, "cached_songs", new=AsyncMock(side_effect=[{"songs": []}, {"songs": older}])), \
                patch.object(radio, "verify_song", side_effect=limited), \
                patch.object(radio, "llm_json_async", new=AsyncMock(side_effect=RuntimeError("template"))), \
                patch.object(radio, "tts_to_mp3", new=AsyncMock(return_value=False)), \
                patch.object(radio, "ensure_fallback_voice", new=AsyncMock(return_value=False)):
            data = await radio.make_show(library, radio.THEMES[0], "晚上", "", exclude)
        meta = data["meta"]["recommendation"]
        self.assertEqual(meta["count"], 8)
        self.assertEqual(meta["quota_cached_fill"], 6)
        self.assertEqual(meta["recent_relaxed_count"], 6)
        self.assertEqual(meta["shortfall"], 0)

    async def test_empty_discovery_and_static_list_can_generate_eight_from_cache(self):
        songs = [{"title": f"Artist {i} - Song {i}", "artist": f"Artist {i}", "source": "netease",
                  "id": str(i), "rel": f"s/netease/{i}.mp3", "_cached": True} for i in range(8)]
        with patch.object(radio, "fetch_library", return_value=[]), \
                patch.object(radio, "discover_songs", new=AsyncMock(return_value={"songs": [], "status": "limited"})), \
                patch.object(radio, "cached_songs", new=AsyncMock(return_value={"songs": songs})), \
                patch.object(radio, "verify_song", new=AsyncMock()) as resolve, \
                patch.object(radio, "llm_json_async", new=AsyncMock(side_effect=RuntimeError("template"))), \
                patch.object(radio, "tts_to_mp3", new=AsyncMock(return_value=False)), \
                patch.object(radio, "ensure_fallback_voice", new=AsyncMock(return_value=False)):
            status, body = await request("/api/show", {})
        self.assertEqual(status, 200, body)
        meta = json.loads(body)["meta"]["recommendation"]
        self.assertEqual(meta["count"], 8)
        self.assertEqual(meta["cached_count"], 8)
        self.assertEqual(meta["shortfall"], 0)
        resolve.assert_not_called()

    async def test_limited_quota_still_returns_cached_music_items(self):
        song = {"title": "Artist - Cached song", "artist": "Artist", "source": "netease",
                "id": "123", "rel": "s/netease/123.mp3", "_cached": True}
        with patch.object(radio, "cached_songs", new=AsyncMock(return_value={"songs": [song]})), \
                patch.object(radio, "playback_availability", new=AsyncMock(return_value={"status": "limited", "retry_after": 120})):
            status, body = await request("/api/playback/cached", {"exclude": []})
        self.assertEqual(status, 200)
        data = json.loads(body)
        self.assertEqual(data["retry_after"], 120)
        self.assertTrue(data["items"][0]["cached"])
        self.assertEqual(data["items"][0]["kind"], "song")
