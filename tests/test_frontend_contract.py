"""Exercise the real ASGI app without calling AI, TTS, or music services."""
import importlib.util
from html.parser import HTMLParser
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import AsyncMock, patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("radio_contract", ROOT / "backend" / "app.py")
radio = importlib.util.module_from_spec(spec)
with patch.dict(os.environ, {"DATA_DIR": tempfile.mkdtemp(prefix="tingjian-contract-")}):
    spec.loader.exec_module(radio)

# Tests use explicit discovery fixtures instead of spending the live proxy quota.
radio.discover_songs = AsyncMock(return_value={"songs": [], "status": "temporary"})
radio.cached_songs = AsyncMock(return_value={"songs": [], "status": "temporary"})


async def request(path, body=None, headers=(), include_headers=False):
    payload = json.dumps(body).encode() if body is not None else b""
    messages = []

    async def receive():
        return {"type": "http.request", "body": payload, "more_body": False}

    async def send(message):
        messages.append(message)

    await radio.app({
        "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1",
        "method": "POST" if body is not None else "GET", "scheme": "http",
        "path": path, "raw_path": path.encode(), "query_string": b"", "root_path": "",
        "server": ("testserver", 80), "client": ("127.0.0.1", 1234),
        "headers": [(b"content-type", b"application/json"), *headers],
    }, receive, send)
    start = next(message for message in messages if message["type"] == "http.response.start")
    status = start["status"]
    content = b"".join(message.get("body", b"") for message in messages if message["type"] == "http.response.body")
    if include_headers:
        return status, content, dict(start["headers"])
    return status, content


async def verified(song, exclude=()):
    return {"status": "available", "song": dict(song, _verified=True), "searched": ["netease"]}


class FrontendContract(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        patcher = patch.object(radio, "verify_song", side_effect=verified)
        patcher.start()
        self.addCleanup(patcher.stop)

    async def test_frontend_revalidates_cached_resources(self):
        for path in ("/", "/index.html", "/credits.html", "/quiet.css", "/app.js", "/programme-preload.js", "/layout.js", "/record-scene.js"):
            status, content, headers = await request(path, include_headers=True)
            self.assertEqual(status, 200, path)
            self.assertEqual(headers[b"cache-control"], b"no-cache", path)
            status, body, cached = await request(path, headers=[(b"if-none-match", headers[b"etag"])], include_headers=True)
            self.assertEqual(status, 304, path)
            self.assertEqual(body, b"", path)
            self.assertEqual(cached[b"cache-control"], b"no-cache", path)
            status, updated = await request(path, headers=[(b"if-none-match", b'"older-release"')])
            self.assertEqual(status, 200, path)
            self.assertEqual(updated, content, path)

    async def test_static_assets_and_license(self):
        for path in ("/", "/app.js", "/listening.js", "/theme-schedule.js", "/style.css", "/listening.css", "/layout.js", "/quiet.css", "/assets/SlidersHorizontal.svg", "/recommendations.js", "/recommendations.css", "/assets/ThumbsDown.svg", "/lyrics.js", "/lyrics-data.js", "/lyrics.css", "/vendor/lrc-kit/lrc.js", "/vendor/lrc-kit/line-parser.js", "/vendor/lrc-kit/LICENSE", "/credits.html", "/assets/brand.svg", "/licenses/Claudio-MIT.txt"):
            status, content = await request(path)
            self.assertEqual(status, 200, path)
            self.assertTrue(content, path)
        for path in ("/record-motion.js", "/record-scene.js", "/vendor/three/three.module.min.js", "/vendor/three/LICENSE"):
            status, content = await request(path)
            self.assertEqual(status, 200, path)
            self.assertTrue(content, path)
        for path in ("/assets/BookOpen.svg", "/assets/Github.svg"):
            status, content = await request(path)
            self.assertEqual(status, 200, path)
            self.assertTrue(content, path)
        status, content = await request("/assets/demo-chimes.wav", headers=[(b"range", b"bytes=0-43")])
        self.assertEqual(status, 206)
        self.assertEqual(content[:4], b"RIFF")
        self.assertEqual(len(content), 44)

    async def test_visits_are_idempotent_per_browser_and_day(self):
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / "visits.sqlite3"
            with patch.object(radio, "VISITS_DB", db), patch.object(radio, "visit_day", return_value="2026-09-11"):
                status, content, headers = await request("/api/visits", {"token": "browser-token-a"}, include_headers=True)
                self.assertEqual(status, 200)
                self.assertEqual(headers[b"cache-control"], b"no-store")
                self.assertEqual(json.loads(content), {"today": 1, "total": 1})
                cookie = headers[b"set-cookie"].split(b";", 1)[0]
                status, content = await request("/api/visits", {"token": "different-client-token"}, headers=[(b"cookie", cookie)])
                self.assertEqual(status, 200)
                self.assertEqual(json.loads(content), {"today": 1, "total": 1})
                status, content, second_headers = await request("/api/visits", {"token": "browser-token-b"}, include_headers=True)
                self.assertEqual(status, 200)
                self.assertEqual(json.loads(content), {"today": 2, "total": 2})
                self.assertIn(b"set-cookie", second_headers)
                status, content = await request("/api/visits", {"token": "bad token"}, headers=[(b"cookie", second_headers[b"set-cookie"].split(b";", 1)[0])])
                self.assertEqual(status, 200)
                self.assertEqual(json.loads(content), {"today": 2, "total": 2})
            with patch.object(radio, "VISITS_DB", db), patch.object(radio, "visit_day", return_value="2026-09-12"):
                status, content = await request("/api/visits", {"token": "browser-token-a"}, headers=[(b"cookie", cookie)])
                self.assertEqual(status, 200)
                self.assertEqual(json.loads(content), {"today": 1, "total": 3})

    async def test_resource_links_preserve_the_player_tab(self):
        class Links(HTMLParser):
            def handle_starttag(self, tag, attrs):
                values = dict(attrs)
                if tag == "a" and values.get("id") in ("website-link", "credits-link", "author-link", "icp-link"):
                    links[values["id"]] = values

        links = {}
        status, content = await request("/")
        self.assertEqual(status, 200)
        html = content.decode("utf-8")
        Links().feed(html)
        self.assertEqual(links["website-link"]["href"], "https://www.deline.top/")
        self.assertEqual(links["author-link"]["href"], "https://github.com/HachikoJ/tingjian")
        self.assertEqual(links["credits-link"]["href"], "credits.html")
        self.assertEqual(links["icp-link"]["href"], "https://beian.miit.gov.cn/")
        for link in links.values():
            self.assertEqual(link["target"], "_blank")
            self.assertTrue({"noopener", "noreferrer"} <= set(link["rel"].split()))
        header = html[html.index('<header class="page-header">'):html.index("</header>")]
        self.assertLess(header.index('id="appearance"'), header.index('id="website-link"'))

    async def test_visit_counter_tag_sits_between_tabs_and_header_actions(self):
        status, content = await request("/")
        self.assertEqual(status, 200)
        html = content.decode("utf-8")
        header = html[html.index('<header class="page-header">'):html.index("</header>")]
        footer = html[html.index('<footer class="page-footer">'):html.index("</footer>")]
        self.assertIn('id="visit-stats"', header)
        self.assertIn('id="visit-today"', header)
        self.assertIn('id="visit-total"', header)
        self.assertNotIn("visit-stats", footer)
        self.assertLess(header.index('id="visit-stats"'), header.index('class="view-actions"'))
        quiet = (ROOT / "backend" / "static" / "quiet.css").read_text()
        self.assertIn(".quiet-ui .page-header .visit-stats{", quiet)
        self.assertIn("© 2026 听间 · MIT 开源", footer)
        self.assertIn('id="icp-link"', footer)
        self.assertIn("粤ICP备2025449309号-2", footer)
        self.assertLess(footer.index("© 2026 听间"), footer.index("粤ICP备2025449309号-2"))
        self.assertIn(".quiet-ui .page-footer{", quiet)
        self.assertIn(".quiet-ui .page-footer>span{margin-right:0}", quiet)
        self.assertIn(".quiet-ui .page-footer #icp-link{", quiet)

    async def test_scheduled_theme_is_ready_before_the_module_app_runs(self):
        class Scripts(HTMLParser):
            def handle_starttag(self, tag, attrs):
                values = dict(attrs)
                if tag == "script" and values.get("src", "").startswith("theme-schedule.js"):
                    scripts.append(values)

        scripts = []
        status, content = await request("/")
        self.assertEqual(status, 200)
        html = content.decode("utf-8")
        Scripts().feed(html)
        self.assertEqual(len(scripts), 1)
        self.assertNotIn("type", scripts[0])
        self.assertIn('class="theme-booting app-booting" data-appearance="dark"', html)
        self.assertIn('<meta name="theme-color" content="#17191c">', html)
        self.assertLess(html.index("tingjian.appearance.v1"), html.index('href="style.css'))
        self.assertIn("html.app-booting body", html)
        self.assertIn("html.theme-booting #cover", html)
        self.assertIn("document.documentElement.classList.remove('app-booting','theme-booting')", html)
        self.assertIn('id="visit-stats"', html)
        self.assertIn('href="style.css?v=20260912-2"', html)
        self.assertIn('href="quiet.css?v=20260917-1"', html)
        self.assertIn('href="listening.css?v=20260912-2"', html)
        self.assertIn('src="listening.js?v=20261110-1" defer', html)
        self.assertIn('src="app.js?v=20261110-3" type="module"', html)
        self.assertIn('<body id="top" class="quiet-ui">', html)
        self.assertNotIn('class="sidebar"', html)
        header = html[html.index('<header class="page-header">'):html.index('</header>')]
        self.assertIn('class="brand"', header)
        self.assertIn('<nav aria-label="主导航">', header)
        self.assertLess(html.index('id="mini-cover"'), html.index('src="theme-schedule.js?v=20260911-6"'))

        layout = (ROOT / "backend" / "static" / "layout.js").read_text()
        style = (ROOT / "backend" / "static" / "style.css").read_text()
        listening_style = (ROOT / "backend" / "static" / "listening.css").read_text()
        self.assertNotIn("classList.add('quiet-ui')", layout)
        self.assertNotIn(".sidebar", style)
        self.assertNotIn("--sidebar", style)
        self.assertNotIn(".sidebar", listening_style)
        self.assertIn("requestAnimationFrame(() => requestAnimationFrame(() => {", layout)
        self.assertIn("window.addEventListener('tingjian:record-ready', reveal", layout)
        lyrics = (ROOT / "backend" / "static" / "lyrics.js").read_text()
        self.assertIn("record-stage record-booting", lyrics)
        record_motion = (ROOT / "backend" / "static" / "record-motion.js").read_text()
        self.assertIn("tingjian:record-ready", record_motion)
        self.assertNotIn("revealFallback", record_motion)

    def test_recent_song_exclusion_is_persistent_and_includes_current_queue(self):
        app = (ROOT / "backend" / "static" / "app.js").read_text()
        self.assertIn("const RECENT_LIMIT = 300", app)
        self.assertIn("localStorage.getItem(storageKey", app)
        self.assertIn("function episodeExclude()", app)
        self.assertIn("exclude: episodeExclude()", app)
        self.assertIn(".slice(-RECENT_LIMIT)", app)
        self.assertIn(".slice(-500)", app)

    async def test_show_keeps_theme_and_song_text_contract_when_tts_unavailable(self):
        library = [{"title": "Contract Song", "rel": "s/netease/123.mp3"}]
        with patch.object(radio, "fetch_library", return_value=library), \
             patch.object(radio, "llm_json_async", return_value={"show": [{"type": "talk", "text": "Contract narration"}, {"type": "song", "title": "Contract Song"}]}), \
             patch.object(radio, "tts_to_mp3", new=AsyncMock(return_value=False)), \
             patch.object(radio, "ensure_fallback_voice", new=AsyncMock(return_value=False)):
            status, content = await request("/api/show", {"exclude": [], "theme": "午后咖啡"})
        self.assertEqual(status, 200)
        result = json.loads(content)
        self.assertEqual(result["meta"]["theme"], "午后咖啡")
        self.assertEqual([item["kind"] for item in result["items"]], ["text", "song"])
        self.assertEqual(result["items"][0]["text"], "Contract narration")
        self.assertTrue(result["items"][1]["url"].endswith("s/netease/123.mp3?stream=1"))

    async def test_intent_preserves_control_actions_without_inserting_a_song(self):
        with patch.object(radio, "fetch_library", return_value=[]), \
             patch.object(radio, "llm_json_async", return_value={"reply": "", "actions": [{"type": "pause"}, {"type": "set_auto", "on": False}]}):
            status, content = await request("/api/intent", {"message": "暂停", "exclude": [], "state": {"playing": True, "paused": False, "current": "Contract Song", "theme": "午后咖啡", "auto": True}})
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(content), {"items": [], "actions": [{"type": "pause"}, {"type": "set_auto", "on": False}]})


if __name__ == "__main__":
    unittest.main()
