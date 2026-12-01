"""Online discovery recall, shared quota and real programme integration seams."""
from collections import OrderedDict
import json
import unittest
from unittest.mock import AsyncMock, patch

from test_music_resolver import proxy
from test_frontend_contract import radio, request, verified


class DiscoveryRecall(unittest.TestCase):
    def setUp(self):
        patcher = patch.object(proxy, "_discovery_cache", OrderedDict())
        patcher.start()
        self.addCleanup(patcher.stop)
        unsupported = patch.object(proxy, "_unsupported", {})
        unsupported.start()
        self.addCleanup(unsupported.stop)
        recordings = patch.object(proxy, "_recording_cache", OrderedDict())
        recordings.start()
        self.addCleanup(recordings.stop)

    def test_search_results_outside_static_playlist_are_recalled(self):
        rows = [{"id": "outside", "name": "Online song", "artist": ["New artist"]},
                {"id": "bad/id", "name": "Invalid", "artist": "Artist"}]
        with patch.object(proxy, "load_playlist", return_value=[]), \
                patch.object(proxy, "_api_data", return_value=rows) as search:
            result = proxy.discover(proxy.DiscoverRequest(queries=["wind", "jazz"]))
        self.assertEqual(len(result["songs"]), 1)
        song = result["songs"][0]
        self.assertEqual(song["title"], "New artist - Online song")
        self.assertTrue(song["discovery"])
        self.assertNotIn("themes", song)
        self.assertEqual(search.call_count, 2)
        self.assertTrue(all(1 <= call.kwargs["pages"] <= 6 for call in search.call_args_list))
        self.assertEqual(proxy._recording_cache[("joox", "outside")][1]["name"], "Online song")

    def test_discovered_recording_still_requires_a_playable_audio_probe(self):
        rows = [{"id": "new", "name": "Online song", "artist": "New artist"}]
        with patch.object(proxy, "_api_data", return_value=rows):
            proxy.discover(proxy.DiscoverRequest(queries=["wind"]))
        with patch.object(proxy, "_resolve_play_url", return_value="https://example.test/audio") as probe, \
                patch.object(proxy, "load_playlist", return_value=[]), \
                patch.object(proxy, "_api_data") as search:
            result = proxy.resolve(proxy.ResolveRequest(title="Online song", artist="New artist"))
        self.assertEqual(result["status"], "available")
        probe.assert_called_once()
        self.assertTrue(probe.call_args.kwargs["strict"])
        search.assert_not_called()

    def test_discovery_preserves_playback_quota_reserve_and_cached_metadata(self):
        cached = {"title": "Artist - Cached", "artist": "Artist", "id": "1",
                  "source": "joox", "rel": "s/joox/1.mp3", "discovery": True}
        proxy._discovery_cache[("artist", "cached")] = cached
        reserves = []

        def limited(*args, **kwargs):
            reserves.append(proxy._request_quota_reserve("search"))
            raise proxy.ResolveFailure("limited", 123)

        with patch.object(proxy, "_api_data", side_effect=limited) as search:
            result = proxy.discover(proxy.DiscoverRequest(queries=["wind"], prefetch=False))
        self.assertEqual(result["status"], "limited")
        self.assertEqual(result["retry_after"], 123)
        self.assertEqual(result["songs"], [cached])
        self.assertEqual(reserves, [proxy.PREFETCH_QUOTA_RESERVE])
        self.assertEqual(search.call_count, 1)
        self.assertFalse(proxy._request_prefetch.get())

    def test_search_failure_tries_next_source_with_bounded_work(self):
        with patch.object(proxy, "_api_data", side_effect=proxy.ResolveFailure("temporary")) as search:
            result = proxy.discover(proxy.DiscoverRequest(queries=["wind", "jazz"]))
        self.assertEqual(search.call_count, 3)
        self.assertEqual(result["status"], "temporary")
        self.assertEqual(result["songs"], [])


class DiscoveryProgramme(unittest.IsolatedAsyncioTestCase):
    async def test_actual_show_entry_uses_online_candidates_with_empty_static_list(self):
        songs = [{"title": f"New artist {i} - New song {i}", "artist": f"New artist {i}",
                  "rel": f"s/joox/online{i}.mp3", "source": "joox", "id": f"online{i}",
                  "discovery": True} for i in range(12)]
        with patch.object(radio, "fetch_library", return_value=[]), \
                patch.object(radio, "discover_songs", new=AsyncMock(return_value={"songs": songs, "status": "ready"})), \
                patch.object(radio, "verify_song", side_effect=verified), \
                patch.object(radio, "llm_json_async", new=AsyncMock(side_effect=RuntimeError("template"))), \
                patch.object(radio, "tts_to_mp3", new=AsyncMock(return_value=False)), \
                patch.object(radio, "ensure_fallback_voice", new=AsyncMock(return_value=False)):
            status, body = await request("/api/show", {"theme": "午后咖啡"})
        self.assertEqual(status, 200, body)
        data = json.loads(body)
        chosen = [item for item in data["items"] if item["kind"] == "song"]
        self.assertEqual(len(chosen), 8)
        self.assertTrue(all(item["title"].startswith("New artist") for item in chosen))
        self.assertEqual(data["meta"]["recommendation"]["discovery_candidates"], 12)

    async def test_summary_counts_only_final_playable_songs(self):
        songs = [{"title": f"Artist {i} - Song {i}", "artist": f"Artist {i}",
                  "rel": f"s/joox/{i}.mp3", "id": str(i), "source": "joox",
                  "discovery": True} for i in range(12)]

        async def partly_available(song, exclude=()):
            return await verified(song) if int(song["id"]) < 4 else {"status": "unavailable"}

        with patch.object(radio, "fetch_library", return_value=[]), \
                patch.object(radio, "discover_songs", new=AsyncMock(return_value={"songs": songs, "status": "ready"})), \
                patch.object(radio, "verify_song", side_effect=partly_available), \
                patch.object(radio, "llm_json_async", new=AsyncMock(side_effect=RuntimeError("template"))), \
                patch.object(radio, "tts_to_mp3", new=AsyncMock(return_value=False)), \
                patch.object(radio, "ensure_fallback_voice", new=AsyncMock(return_value=False)):
            status, body = await request("/api/show", {"theme": "午后咖啡"})
        self.assertEqual(status, 200, body)
        meta = json.loads(body)["meta"]["recommendation"]
        self.assertEqual(meta["count"], 4)
        self.assertEqual(meta["discovery_count"], 4)
        self.assertEqual(meta["new_artist_count"], 4)
        self.assertEqual(sum(meta["channel_counts"].values()), 4)
