<a id="top"></a>

<p align="center">
  <img src="assets/brand/tingjian-logo.png" alt="Tingjian logo: a blue sound-wave speech bubble with a coral on-air signal" width="144">
</p>

<h1 align="center">Tingjian · 听间</h1>

<p align="center"><strong>Choose a theme. Let music take it from here.</strong></p>

<p align="center">
  <img src="https://img.shields.io/badge/Python-3.10%2B-3776AB" alt="Python 3.10+">
  <img src="https://img.shields.io/badge/FastAPI-009688" alt="FastAPI">
  <img src="https://img.shields.io/badge/DeepSeek-AI-1677E8" alt="DeepSeek AI">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-2f855a" alt="MIT License"></a>
  <a href="https://github.com/HachikoJ/tingjian"><img src="https://img.shields.io/github/stars/HachikoJ/tingjian?style=flat" alt="GitHub stars"></a>
</p>

<p align="center">
  <a href="https://audio.deline.top">Listen online</a> · <a href="README.md">中文</a> · <a href="https://www.deline.top">Personal site</a>
</p>

<p align="center">
  <a href="#features">Features</a> · <a href="#product-preview">Preview</a> · <a href="#quick-start">Quick start</a> · <a href="#project-resources">Resources</a> · <a href="#contact">Contact</a>
</p>

Tingjian is an AI music radio for listeners who enjoy themed listening and are comfortable hosting their own service. Its recommendation engine selects tracks using themes and optional preferences; the host, Xiaolan, connects them with commentary and synthesizes narration. Your browser plays narration and songs in sequence. Tracks come from an online music API, so no local music collection is required.

**Repository:** [HachikoJ/tingjian](https://github.com/HachikoJ/tingjian)

**Listen online:** [audio.deline.top](https://audio.deline.top). Choose a theme and click "开始收听" (Start listening). You can also self-host using the steps below.

## Features

- **Six themes:** Afternoon Coffee, City Walk, Sleep at Night, Nostalgic Hits, Morning Energy, and Mood Station; the program selects tracks, and DeepSeek writes narration in the selected order.
- **Multiple recommendation sources:** Combine dynamic online search results with themes, favorite tracks, favorite artists, and artist preferences configured by the deployment owner. Extend a current track with more works by the same artist and see the actual selection reasons.
- **Deduplication and variety:** No repeated tracks within a show; recent tracks are avoided where possible and artists are spread out. Shows shorten when candidates are scarce, and any recent-track reuse or relaxed artist limits are disclosed.
- **Optional preferences:** Listening settings bring together continuous playback, translations, lyric timing, and song preferences. "按我的偏好选歌" (Use my preferences) is off by default. Enabling it allows local favorites, history, and "Recommend less" titles to inform the current recommendation, with privacy details available before opting in. "Recommend less" can be undone; ordinary skips and playback failures are not treated as dislikes, and explicit song requests remain available.
- **Host narration:** Alibaba Cloud Model Studio `qwen3-tts-flash` with the `Maia` voice is the default, followed by MiniMax and edge-tts as fallbacks. Optional server-side CPU synthesis with sherpa-onnx MeloTTS takes priority when enabled. ffmpeg balances newly generated narration, while songs play at 85% of the master volume to reduce level differences between speech and music. Original narration is retained when ffmpeg is unavailable or processing fails.
- **Continuous playback:** A show queue, previous/next segments, seeking and volume, automatic continuation, and stop controls. Automatic continuation prepares one next programme near the end; manual skips also re-evaluate preparation. Ready programmes hand off directly and in-flight requests are reused. Pause cancels pending preparation; stop and changed themes or preferences clear or replace old results. Missing sources, rate limits, and temporary failures display and announce the reason before automatically trying the next recommendation. When no playable track remains during a quota cooldown, the player rotates through eight pre-generated companion segments about mood, relaxation, conditional weather, and the time of day, then resumes music as soon as the quota recovers. Waiting during a quota cooldown does not request weather or location data or call GD, DeepSeek, or cloud TTS. Pausing or closing the page cancels requests, lyric recovery, waiting timers, and announcements, and releases audio connections.
- **Focused listening:** A single listening view adapts the disc and lyrics to viewport height to keep the main experience on one screen. Idle and programme-generation states collapse the empty lyric area; playback restores the two-column lyric layout. The track title shares a row with right-aligned following, animation, and settings controls. Theme stations, the queue/favorites/history, and chat open on demand while the bottom player preserves playback context. Appearance follows the system when no preference is saved. Keyboard controls cover Space for play/pause, Left/Right for seeking, and Up/Down for volume; supported browsers also expose system media controls. The official website, credits, and the author's GitHub open in new tabs from the top right; credits display Chinese by default, with English shown after selecting English.
- **Favorites and history:** Store up to 100 favorites and 300 recent tracks locally in your browser, deduplicated by title; history records songs only once playback actually starts.
- **Song requests:** Chat with Xiaolan, request tracks, or control playback; cancel generation, retry failures, and keep your draft when a request fails.
- **Online library:** Verify actual audio before adding recommendations or requests to the queue. Search across channels using title, artist, and recording version, with simplified/traditional Chinese matching, multiple candidates, and pagination. Playback failures first refresh the URL, then search for another matching source. An unavailable explicit request identifies the song in the notice and announces the reason. Rate limits, timeouts, and incomplete searches are explained separately and are not reported as missing songs.
- **Synchronized lyrics:** A spacious lyric view opens when playback starts, with faded theme photography behind highlighted text and independent scrolling inside the lyric area; the same area shows the transcript during host narration. Loading, confirmed missing lyrics, and failures are centered clearly in that area. The fixed player shows the current line; tapping its lyric preview focuses the lyric view and resumes following. LRC lyrics follow playback by default, with tap-to-seek including 0 seconds. Following resumes 3 seconds after manual browsing; only explicitly switching it off keeps it disabled. Delay adjustment from -10 to +10 seconds and optional timestamped translations are available. A 429 response is retried after the server-provided delay. Network errors, timeouts, and temporary server failures retry after 10/20/40/60 seconds, respecting longer server cooldowns. Only a successful 200 response with empty lyrics triggers a strict title, artist, and version match across other channels. Successful results are cached in memory without saving lyric files. Loading, quota waits, cross-channel lookup, confirmed missing lyrics, failures, and timeouts have distinct states; plain text stays untimed.
- **Playback animation:** A rotating disc displays a theme image at its center, surrounded by a black ring supporting colorful glowing edges and layered translucent 3D waves. When the browser and audio source support analysis, the waves flow with actual frequency bands, bass, and volume; otherwise, a smooth playback animation takes over. A 2D ripple fallback is available without WebGL. Motion stops during buffering, pauses, or when the page is hidden. The animation toggle is remembered and system reduced-motion preferences are respected. The theme image is not the track's album artwork.

## Product preview

### Desktop

<p align="center">
  <a href="docs/radio-desktop.png"><img src="docs/radio-desktop.png" alt="Tingjian desktop: disc and current track, spacious lyrics, and bottom player" width="100%"></a>
</p>

### Mobile

<table>
  <tr>
    <th width="33%">Listening</th>
    <th width="33%">Lyrics and animation</th>
    <th width="33%">Listening settings</th>
  </tr>
  <tr>
    <td align="center" valign="top"><a href="docs/radio-mobile.png"><img src="docs/radio-mobile.png" alt="Tingjian mobile: compact disc area, lyrics, and bottom playback controls" width="100%"></a></td>
    <td align="center" valign="top"><a href="docs/radio-lyrics-mobile.png"><img src="docs/radio-lyrics-mobile.png" alt="Tingjian mobile lyrics view: compact track details, lyrics, and bottom playback controls" width="100%"></a></td>
    <td align="center" valign="top"><a href="docs/radio-recommendations-mobile.png"><img src="docs/radio-recommendations-mobile.png" alt="Tingjian mobile listening settings: playback options, lyric timing, and local song preferences" width="100%"></a></td>
  </tr>
</table>

<details>
<summary>More desktop screenshots: dark appearance, lyrics and animation, listening settings</summary>

#### Dark appearance

<p align="center">
  <a href="docs/radio-focus.png"><img src="docs/radio-focus.png" alt="Tingjian dark appearance: rotating disc, current track, lyrics, and playback controls" width="100%"></a>
</p>

#### Lyrics and animation

<p align="center">
  <a href="docs/radio-lyrics.png"><img src="docs/radio-lyrics.png" alt="Tingjian desktop lyrics: soft theme background, highlighted text, and compact following and animation toggles" width="100%"></a>
</p>

#### Listening settings

<p align="center">
  <a href="docs/radio-recommendations.png"><img src="docs/radio-recommendations.png" alt="Tingjian desktop listening settings: preference toggle, privacy details, and Recommend less management" width="100%"></a>
</p>

</details>

Screenshots show the actual interface in the explicitly labeled demo mode, using original instrumental audio and original sample text without reproducing third-party song lyrics. Theme photos represent listening settings, not actual album artwork. Fixed demo tracks and reasons are previews and do not establish recommendation quality; online tracks and availability on the [live site](https://audio.deline.top) depend on third-party services. Click any screenshot to view the full-size image.

## How it works

```text
Browser
  → Main app :8100
      → Candidate fusion, recent-track filtering, deduplication, and artist variety
      → DeepSeek writes narration in the selected track order
      → Model Studio Qwen-TTS synthesizes narration (MiniMax / edge-tts fallbacks, optional local MeloTTS)
      → Online library proxy :8001 reads the playlist
  ← Narration and song playback queue
  → Proxy validates and streams audio with seeking support
```

The proxy reads `musiclib/playlist.tsv` and exposes candidate titles and paths at `/songs.txt`. `POST /resolve` matches and verifies recordings. The web player uses `/s/<source>/<id>.mp3?stream=1` to relay audio, avoiding differences between server probes and browser CDN cross-origin restrictions. Requests without `stream` retain the original 307 redirect. Songs are not stored locally; generated narration is stored under `DATA_DIR/voice/` (`/var/lib/tingjian/voice/` in the Tencent Cloud deployment).

The 10 channels listed by GD Studio are searched according to actual availability; they are not all continuously available. Search, URL, and lyric requests share a local budget of at most 45 requests per rolling 300 seconds. SQLite shares counts and cooldowns across processes and preserves them across restarts; cache hits and merged concurrent requests do not consume additional slots. Upstream 429 responses retain the full `Retry-After`, without switching channels to continue requests. Cached URLs must still pass an audio probe. With no playable cached track, the player uses pre-generated companion segments and resumes music immediately when permitted. Lyrics resume after `Retry-After`; only empty 200 responses trigger strict cross-channel lookup. See [source resolution and recovery](docs/MUSIC-SOURCES.md).

Recommendations use changing online search results, curated fallback tracks, and their available metadata without connecting to Embeat models, vector databases, or datasets. Theme matching uses tags curated by this project, not acoustic analysis or collaborative filtering. Shows target eight tracks and shorten when candidates are scarce. If the model fails, template narration uses the same selected tracks. See [recommendation design and the Embeat reference record](docs/EMBEAT-ADAPTATION.md) for rules, privacy boundaries, and validation.

## Quick start

Requires Python 3.10+; install ffmpeg to normalize newly generated narration. See the [deployment guide](DEPLOY-HANDOFF.md) for Linux setup, systemd configuration, and troubleshooting. The detailed guide is currently in Chinese.

```bash
git clone https://github.com/HachikoJ/tingjian.git
cd tingjian
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r backend/requirements.txt zhconv
```

1. Follow the deployment guide to create `/etc/tingjian/radio.env` with DeepSeek, Model Studio Qwen-TTS, and service URLs, using file permissions of 600. MiniMax is an optional fallback provider.
2. Start the main app (8100), the online library proxy (8001), and the optional local TTS service (8101), all listening only on `127.0.0.1`.
3. Configure Nginx and HTTPS to serve the page, `/api/`, `/voice/`, and `/music/` on the same domain, then generate a show. Only ports 80 and 443 need public access.

### Local TTS (optional)

Without a local service, narration goes straight to the cloud fallback chain. To synthesize offline on your own server, install the model weights and a separate virtual environment, then start the local synthesis service:

```bash
sudo bash scripts/install-local-tts.sh
python3 -m venv .venv-tts
.venv-tts/bin/pip install -r tts/requirements.txt
.venv-tts/bin/uvicorn tts.server:app --host 127.0.0.1 --port 8101
```

Set `LOCAL_TTS_URL=http://127.0.0.1:8101` in the runtime configuration and restart the main app; narration order becomes `local MeloTTS -> Qwen -> MiniMax -> edge-tts`. The model files are about 163 MB and stay around 490 MiB resident memory in the systemd cgroup, peaking near 500 MiB, with no GPU required. On two vCPUs, measured synthesis speed is roughly twice real time and mixed Chinese-English text works; English words use the model's mixed phonemes rather than native English pronunciation, so this is a low-cost first choice rather than a high-fidelity replacement. `scripts/install-local-tts.sh` downloads `csukuangfj/vits-melo-tts-zh_en` from `hf-mirror.com` and verifies SHA256 checksums, skipping files that already match. See the [deployment guide](DEPLOY-HANDOFF.md) for the systemd setup.

`vits-melo-tts-zh_en` is a single-style VITS: sherpa-onnx exposes only a speed parameter, with no emotion label, style vector or reference audio, so the model itself cannot act out a script. The local service therefore renders prosody around it. Narration is split into 6-28 character clauses, each clause is synthesized with its own speaking rate and gain trim, punctuation-driven pauses are written between clauses, and the main app still applies one loudness normalization pass to the joined audio. `POST /synthesize` defaults to `style=expressive`; pass `style=plain` for the original one-shot read when comparing. This shapes rhythm, pauses and emphasis only: the timbre is unchanged and there is no natural-language emotion control like Qwen-TTS offers.

### Try the interface without API keys

With Node.js 22+ already installed, start the local demo without third-party services:

```bash
node scripts/serve-demo.mjs
```

Open the [local demo](http://127.0.0.1:8131/?demo=1). Fixed demo shows are enabled only with an explicit `?demo=1`; the demo does not call AI or music APIs and does not establish online service availability. Follow the deployment steps above for real listening.

The demo uses original synthesized instrumental music and clearly labeled original demo copy. Text in the demo lyrics view is not the song's lyrics.

The browser retains the last 300 played tracks. Each episode reserves approximately half its positions for exploration when candidates permit, prioritizing online discoveries and unfamiliar artists. Discovery sends theme search terms and, when personalization is enabled, selected artist search terms to the music service.

During a continuous quota cooldown, the player announces the limit once and then prefers queued or previously verified cached tracks. With no playable cached track it waits silently. Cached recording metadata and CDN addresses support this handoff, and music audio continues to stream from the online provider. Episodes target eight tracks, replace failed candidates within bounded budgets, and report any remaining shortfall.

### Key configuration

| Variable | Purpose |
| --- | --- |
| `DEEPSEEK_KEY` | Tokendance API key |
| `DEEPSEEK_BASE` | OpenAI-compatible endpoint, defaulting to `https://tokendance.space/gateway/v1` |
| `DEEPSEEK_MODEL` | DeepSeek model, defaulting to `deepseek-v4.1-flash-1017` |
| `DASHSCOPE_API_KEY` | Alibaba Cloud Model Studio API key for Qwen-TTS |
| `DASHSCOPE_BASE` | Model Studio API base, defaulting to `https://dashscope.aliyuncs.com/api/v1` |
| `QWEN_TTS_MODEL` | Qwen-TTS model, defaulting to `qwen3-tts-flash` |
| `QWEN_TTS_VOICE` | Qwen voice, defaulting to `Maia` |
| `QWEN_TTS_INSTRUCTIONS` | Narration instructions sent to `instruct` models, subject to account availability |
| `LOCAL_TTS_URL` | Local TTS service URL; empty by default (disabled), set to `http://127.0.0.1:8101` to enable |
| `LOCAL_TTS_CACHE_ID` | Local model identifier that feeds the cached narration version, defaulting to `sherpa-melo-zh-en-expressive-v1` |
| `LOCAL_TTS_TIMEOUT` | Per-request local synthesis timeout in seconds, defaulting to 60 |
| `LOCAL_TTS_SPEED` | Local speech rate between 0.5 and 1.5, defaulting to 1.0 |
| `MINIMAX_KEY` | Optional MiniMax fallback API key |
| `MINIMAX_VOICE` | MiniMax fallback voice, defaulting to `Chinese (Mandarin)_Warm_Girl` |
| `EDGE_TTS_VOICE` | Final edge-tts fallback voice, defaulting to `zh-CN-XiaoxiaoNeural` |
| `NAS_LIST_URL` | Playlist URL, typically `http://127.0.0.1:8001/songs.txt` |
| `NAS_BASE_URL` | Online library proxy URL accessible from the browser |
| `RADIO_BASE` | Main app URL accessible from the browser |
| `DATA_DIR` | Narration and runtime data directory |

The `NAS_*` names are retained for compatibility and point to the online library proxy. A remote browser cannot reach the server through the server's own `127.0.0.1`; use reachable server URLs for playback.

Narration defaults to `Qwen -> MiniMax -> edge-tts`. Setting `LOCAL_TTS_URL` gives local MeloTTS priority. Configuring any one cloud provider is sufficient. For a dedicated Model Studio workspace, set `DASHSCOPE_BASE` to the DashScope URL ending in `/api/v1` shown in its console.

Normalization uses two-pass ffmpeg `loudnorm`, targeting -14 LUFS with a -1.5 dBTP true-peak limit and `dual_mono` enabled. Missing ffmpeg, timeouts, or processing failures retain the original audio without blocking narration playback. This applies only to newly generated narration, without reprocessing existing narration or third-party songs. The 0.85 song volume factor leaves the displayed master volume unchanged and does not guarantee identical perceived loudness across all sources.

## API

| Service | Method | Path | Description |
| --- | --- | --- | --- |
| Main app :8100 | POST | `/api/show` | Generate a show playback queue |
| Main app :8100 | POST | `/api/intent` | Frontend chat, song requests, and playback controls |
| Main app :8100 | POST | `/api/chat` | Retained compatibility endpoint for chat and song requests |
| Main app :8100 | POST | `/api/playback/resolve` | Verify or recover a requested track source |
| Main app :8100 | POST | `/api/visits` | Record an anonymous browser visit and return today's and cumulative counts |
| Main app :8100 | GET | `/api/playback/availability` | Query quota and waiting time without consuming GD requests |
| Main app :8100 | GET | `/api/playback/announcement/{reason}.mp3` | Play a cached failure announcement |
| Main app :8100 | GET | `/api/playback/cooldown/content.json` | List cooldown companion segments that have been generated |
| Main app :8100 | GET | `/api/playback/cooldown/<version>/<id>.mp3` | Play a versioned cooldown companion segment |
| Main app :8100 | GET | `/voice/*.mp3` | Host narration |
| Library proxy :8001 | GET | `/songs.txt` | Curated fallback metadata |
| Library proxy :8001 | POST | `/discover` | Dynamic online candidates sharing the playback request quota |
| Library proxy :8001 | GET | `/s/<source>/<id>.mp3` | Resolve a track URL and redirect |
| Same-origin `/music/` → library proxy :8001 | GET | `/music/lyrics/{source}/{song_id}.json` | Fetch lyrics and translations; optional `title/artist` enables strict cross-channel lookup |

Visit counts are deduplicated per browser and Asia/Shanghai calendar day. The server stores only a SHA-256 hash of the browser's anonymous identifier, never its IP address.

`POST /api/show` retains `theme` and `exclude`. Optional `prefetch: true` selects background preparation (default `false`), sharing the existing quota while reserving capacity for current playback. An optional `recommendation` object is also supported:

```json
{
  "theme": "午后咖啡",
  "exclude": [],
  "recommendation": {
    "personalize": false,
    "favorites": [],
    "history": [],
    "disliked": [],
    "seed": ""
  }
}
```

`favorites`, `history`, and `disliked` are title arrays used only when `personalize` is `true`. `seed` is the explicitly selected track title for extending an artist. Each song's `recommendation.sources` and `recommendation.reason` provide actual candidate sources and a selection reason; `meta.recommendation` reports candidate and fallback information. Existing clients can omit the new fields. Explicit song requests still use `/api/intent`.

When no playable song is available, `/api/show` returns an error `detail` object containing the reason and recovery information; custom clients must not assume it is a string. Source failures from `/api/intent` retain `items/actions`, include `notice/availability`, and provide a `next` action. Display and announce the reason before advancing or waiting for recovery. The lyric path remains compatible, with optional `title/artist` used for recording identity during fallback. Success returns `{lyric, translation, source}`, where `source` is the channel that supplied the lyrics. Rate limits return HTTP 429 with a `Retry-After` header and `detail.status/retry_after`; clients must retain a quota-wait state and retry when due instead of reporting confirmed missing lyrics. See the [deployment guide](DEPLOY-HANDOFF.md#7-更新与恢复) for quota state handling during upgrades and rollbacks.

## Playlist maintenance

In the deployment directory `/opt/easy-radio-host`, edit `musiclib/playlist-source.tsv` with one track name and artist per line, separated by a tab. Back up the existing `musiclib/playlist.tsv`, then run:

```bash
/opt/easy-radio-host/.venv/bin/python3 /opt/easy-radio-host/musiclib/resolve_multi.py
```

The script rewrites the resolved playlist, searches multiple sources, filters versions, and checks candidate playback URLs. Matching and availability depend on third-party services; review missing tracks and incorrect versions.

## Privacy and limitations

- Never commit API keys, cookies, or `radio.env` to GitHub.
- Show themes, conversations, and track metadata are sent to the relevant AI or music services; narration and runtime data are stored on the server.
- Favorites, history, and "Recommend less" records are stored in the current browser without cross-device sync; demo and real listening records are separate. Clearing site data removes these records. If local storage is unavailable, records last only for the current page.
- "Use my preferences" is off by default. When enabled, favorite, history, and "Recommend less" titles accompany each show request to the Tingjian server, where they are used only for that request without adding a server-side preference profile. DeepSeek receives selected tracks and show context, not these complete preference lists. Turning the option off stops sending these local preferences. Recent tracks in the current session still help avoid repeats, and extending an artist sends the explicitly selected seed title.
- Existing global artist preferences are configured by the deployment owner, not maintained as individual listener profiles. Recommendation reasons distinguish this source from browser favorites.
- Replaying a saved title requests a fresh match and playback URL. Favorites do not retain exact track IDs or permanent audio links, so a different version may be selected.
- DeepSeek, Alibaba Cloud Model Studio, MiniMax, and other services may incur charges. Pricing and quotas are set by each provider.
- AI narration is not guaranteed to be factual. Track availability, version matching, and response times depend on third-party services.
- Lyrics and translations come from the existing GD music API and may be unavailable or differ from the audio version. Only timestamped lyrics are synchronized; plain text is not assigned estimated timings. Rate limits and temporary failures are not cached as empty results; only an empty 200 response can trigger cross-channel lookup under strict recording identity matching. The proxy holds at most 128 entries in memory: successful lyrics for six hours and an empty result for 60 seconds only after exhaustive cross-channel lookup. It does not save lyric files or distribute a lyric library in the repository. Lyrics belong to their respective rights holders.
- The project is for personal learning and experimentation. Song rights belong to their respective owners; follow platform rules.
- The project is experimental. Code added or modified for Tingjian is available under the [MIT License](LICENSE). Original easy-radio-host attribution and copyright, third-party components, music, lyrics, and images remain subject to their respective rights; see the [third-party notice](THIRD_PARTY_NOTICES.md#原始项目--original-project).

## Project resources

- [Deployment guide](DEPLOY-HANDOFF.md): service configuration, playlist maintenance, and troubleshooting.
- [Contributing](CONTRIBUTING.md): validation commands and Pull Request guidelines.
- [Code of Conduct](CODE_OF_CONDUCT.md) · [Security Policy](SECURITY.md).
- [Changelog](CHANGELOG.md) · [Collaboration guidelines](AGENTS.md).
- [MIT License](LICENSE).
- [Design guidelines](DESIGN.md) · [Third-party sources and license records](THIRD_PARTY_NOTICES.md).
- [Recommendation design and Embeat reference record](docs/EMBEAT-ADAPTATION.md): candidate fusion, boundaries, fallback rules, and evaluation.
- [Continuous integration](https://github.com/HachikoJ/tingjian/actions): Python syntax, API contracts, and frontend static-server checks.

## Credits

- [Original easy-radio-host project](https://gitee.com/weak0001/easy-radio-host) by `weak0001`; original attribution and copyright ownership are retained.
- [GD Studio](https://github.com/gdstudio-org) provides the core [online music API](https://music-api.gdstudio.xyz/api.php) for multi-source search, playback URL resolution, and lyrics. Its [Embeat](https://github.com/gdstudio-org/Embeat/tree/7617a505ec42f109685802d1a3319e1957ac0a99) informed candidate fusion, deduplication, diversity controls, and explainable recommendations. Tingjian implements the recommendation logic independently without copying source code, models, data, or branding; see the [reference record](THIRD_PARTY_NOTICES.md#embeat) for differences in the stated license scope.
- [lrc-kit 1.2.1](https://www.npmjs.com/package/lrc-kit/v/1.2.1), Copyright (c) 2016 Weirong Xu, MIT; used for LRC parsing with the [full license](backend/static/vendor/lrc-kit/LICENSE) and [source modification record](THIRD_PARTY_NOTICES.md#lrc-kit) retained.
- [Three.js 0.170.0](https://github.com/mrdoob/three.js/tree/r170), Copyright © 2010-2024 three.js authors, MIT; a local module renders the 3D disc and waves, with the [full license](backend/static/vendor/three/LICENSE) retained.
- [Lucide](https://lucide.dev) provides UI icons under ISC; [Unsplash](https://unsplash.com) provides theme photography. See [individual asset sources](backend/static/assets/SOURCES.md).
- DeepSeek, [Alibaba Cloud Model Studio](https://help.aliyun.com/zh/model-studio/qwen-tts), MiniMax, edge-tts, [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx), the MeloTTS model (`csukuangfj/vits-melo-tts-zh_en`), and other dependencies; their rights and terms remain with their respective owners.

## GitHub activity

[![Star History Chart](https://api.star-history.com/svg?repos=HachikoJ/tingjian&type=Date)](https://star-history.com/#HachikoJ/tingjian&Date)

[Open Star History](https://star-history.com/#HachikoJ/tingjian&Date)

## Contact

Get in touch to discuss AI music products, share feedback, or support the project:

- Personal site: [www.deline.top](https://www.deline.top)
- GitHub: [HachikoJ](https://github.com/HachikoJ) · [Report an issue](https://github.com/HachikoJ/tingjian/issues)
- WeChat: `hostrow`; please mention “Tingjian”
- Email: [946106011@qq.com](mailto:946106011@qq.com)

<table>
  <tr>
    <td align="center" valign="top" width="33%">
      <strong>WeChat contact</strong><br><br>
      <a href="assets/wechat-contact.png"><img src="assets/wechat-contact.png" alt="Wilson's WeChat contact QR code" width="180"></a>
    </td>
    <td align="center" valign="top" width="33%">
      <strong>WeChat support</strong><br><br>
      <a href="assets/donate-wechat.png"><img src="assets/donate-wechat.png" alt="WeChat support QR code" width="180"></a>
    </td>
    <td align="center" valign="top" width="33%">
      <strong>Alipay support</strong><br><br>
      <a href="assets/donate-alipay.png"><img src="assets/donate-alipay.png" alt="Alipay support QR code" width="180"></a>
    </td>
  </tr>
</table>

## Join the community

Share listening themes, discuss your experience, and report problems.

<p align="center">
  <a href="assets/group-qr.jpg"><img src="assets/group-qr.jpg" alt="WeChat discussion group QR code" width="240"></a>
</p>

<p align="right"><a href="#top">Back to top</a></p>
