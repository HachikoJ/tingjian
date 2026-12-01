# 音源检索与恢复 / Source Resolution

歌曲进入节目或点歌插播前，必须先匹配录音身份并读取真实音频。搜索命中、非空 URL、HTTP HEAD 成功均不能单独证明可播。`/songs.txt` 是候选目录，不是可用性承诺。

## 匹配与校验

- 按歌名、歌手和版本匹配，统一简繁体与标点；歌手不能用子串猜测，不将翻唱、现场、伴奏或重混替代用户指定的录音。
- 旧歌单 ID 只有在记录的版本也匹配时才优先验证；旧 ID 失效后搜索其他候选及渠道。
- 检索范围为 GD Studio 官方列出的 `netease`、`kuwo`、`joox`、`bilibili`、`tencent`、`tidal`、`qobuz`、`apple`、`ytmusic`、`spotify`。渠道开放情况由上游决定。
- 先跨渠道查完整关键词，再尝试简体关键词、仅歌名和后续页。每次最多三页、44 秒；超时或仍有未查完的候选返回“检索未完成”，不宣告歌曲不存在。
- 匹配候选逐个取链，按 320 / 192 / 128 码率寻找可播版本，对受限 CDN 发起小范围 GET，验证状态和音频文件头。歌曲、签名地址和歌词不落盘。
- 网页音频由本站流转发并透传单 Range，Nginx `/music/` 关闭响应缓冲与临时文件；原 `/s/<source>/<id>.mp3` 的 307 形式仍兼容。歌词使用对应的 `lyric_id`，不假定它等于音频 ID。

## 额度与结果

搜索、取链和歌词经过同一个常驻代理，共享滚动 300 秒最多 45 次 GD 请求，在上游每 5 分钟 50 次的政策下保留 5 次余量；不再另行降低该总额度。缓存命中与合并中的相同请求不重复计费。SQLite 以事务协调共享数据库的进程，保存请求时间和上游冷却，服务重启不会重置额度。不支持的渠道冷却一小时。收到 429 后遵守完整 `Retry-After`，超过 300 秒也不缩短，不靠切换渠道绕过限额。

短期音频校验缓存过期后，可以重新探测仍在内存中的签名地址；该 CDN 音频探针不调用 GD API，只有再次验证可播才使用。额度状态查询也不调用 GD。独立运行且未共享数据库的程序不在此预算内，上游的其他风控仍可能影响服务。

限流且没有可播缓存时，网页在原因播报后轮播 8 条部署时预生成的陪伴内容：`mood1`、`mood2`、`breath1`、`breath2`、`weather1`、`weather2`、`morning`、`evening`，覆盖心情、放松、条件式天气和时段话题。内容由 Qwen、MiniMax 或 edge-tts 中的当前可用渠道生成；等待期间不访问天气或定位服务，也不调用 GD、DeepSeek 或云端 TTS。本地时间 5–11 点加入早间内容，18 点至次日 5 点加入晚间内容，错误时段的稿件不播放；适用稿件每轮随机且不重复，跨轮避免相邻重复。每段开始前只比较本地记录的恢复时间，距恢复不足 6 秒时不开始新的长音频。到期立即卸载陪伴音频并查询一次不消耗 GD 额度的可用性接口：`ready` 时生成新节目，仍为 `limited` 时按新的 `retry_after` 继续等待，临时错误则退避重试。暂停、手动停止或关闭页面会取消陪伴播放及恢复计时。

| 状态 | 含义 | 网页处理 |
| --- | --- | --- |
| `available` | 匹配录音已通过真实音频探针 | 入队或替换当前失效地址 |
| `unavailable` | 本次开放渠道、关键词和结果已查完，无可播匹配 | 明确提示曲名并播报无相关音源，再尝试下一首推荐 |
| `limited` | 本地请求预算或上游限额阻止继续 | 提示并播报限流原因，尝试可播缓存或下一首；无可播项时自动等待额度恢复 |
| `temporary` | 超时、网络错误或仍有未查完的分页 | 提示并播报暂时无法完成检索，再尝试下一首；无可播项时等待重试 |

推荐先校验再生成对应口播，失败候选按原偏好规则补位；只输出已验证歌曲。主动点歌不受近期过滤或少推荐记录限制。播放期间失效时先刷新原地址，再检索未失败的匹配音源。故障原因先用文字说明并播放缓存的原因播报，再自动推进；不会为每次故障重新调用 TTS。无可播队列时给出等待提示，按服务允许的时间自动恢复，不连续生成失败节目或密集查询被限流的 API。

## 下一期预备

开启自动续播后，网页在剩余不超过两首歌曲或估计剩余时长不超过 5 分钟时，后台准备下一期。每页只保留一期备用节目和一个在途任务；选歌排除当前整期及近期歌曲。后台准备不打断当前音频，也不显示准备提示。节目结束、手动切到队尾或主动换期时复用同一个任务，备用节目就绪则直接切换，不重复生成或额外播放准备播报。

`POST /api/show` 可选 `prefetch: true`（默认 `false`），曲库代理 `POST /resolve` 同样接受该标记。主服务每个进程只允许一个后台节目生成任务，后台同时最多校验两首、合成一段口播，单个候选最多发起 6 次未缓存 GD 请求，给其他候选保留检索机会；其 GD 请求与前台共用原有 45 次预算，并在同一预算内保留 12 次给当前播放与歌词。后台失败静默遵守 `retry_after`，不会使当前播放进入冷却；真正需要下一期时，后台失败可以转为一次普通优先级请求，普通请求失败后继续按恢复时间等待。准备任务等待较长时使用现有缓存陪伴内容，不临时调用 TTS 填补等待。

手动切歌与自然结束在短时间内发生时合并推进；暂停取消尚在请求的预备任务，已准备好的结果可留待恢复播放，最长保留 15 分钟。停止会清空备用节目。切换主题、改变推荐偏好或插入点播歌曲会让旧备用结果失效，旧响应不能覆盖新状态。关闭自动续播会取消尚未完成的后台任务，用户仍可明确手动切换到下一期。

## 歌词恢复

- 当前音频携带的 `source` 和 `lyric_id` 是歌词首选身份；歌词 ID 不假定等于音频 ID。
- 首选渠道返回 HTTP 200 且歌词内容为空时，才按歌名、歌手和录音版本严格匹配 `netease`、`kuwo`、`tencent`、`joox`，再获取匹配候选的歌词。优先复用解析器中已经匹配的候选，随后每个渠道最多搜索第一页；翻唱、现场、伴奏、重混或歌手不符的结果不会用作补位。
- 429 返回“等待额度”及 `retry_after`，网页到期后自动续取；网络错误、18 秒请求超时、无效响应及 HTTP 408/425/5xx 按 10、20、40、60 秒退避自动重试，服务端给出更长等待时遵守该期限。成功后停止重试，200 空歌词和明确不支持等其他 4xx 保留手动重试，不循环请求。限流和临时失败都不能缓存为空，也不能据此显示“确实无歌词”。
- 歌曲切换、暂停、手动停止或关闭页面会取消歌词请求和恢复计时；同一首歌暂停后恢复时保留原冷却截止时间，不提前请求，也不重新延长完整等待；旧请求晚到不能覆盖当前歌曲。
- 成功歌词仅在代理进程内缓存 6 小时；最多保留 128 条。只有四个回退渠道均已检索且未命中时，空结果才缓存 60 秒；受限于 18 秒总预算或最多 6 个歌词候选而未完成时不缓存为空。歌词搜索、候选取词和原渠道取词仍共享每 300 秒 45 次的总预算，跨渠道补找不会绕过本地额度或上游冷却。

暂停会取消节目、点歌、音源恢复与歌词请求，停止原因播报和等待计时，并卸载音频连接；队列与当前位置保留，用户恢复播放后再加载。关闭页面同样终止本页资源。服务端协作取消已断开的请求，避免继续发起后续上游检索；已经发送的外部请求仍计入额度，不因取消退还。手动切曲或旧请求晚到不会覆盖用户的新播放状态。

## 接口与维护

- 主应用 `POST /api/playback/resolve` 接收 `title`、可选 `artist/source/id` 和失败候选 `exclude`，返回状态及已验证 `item`，不接受任意媒体 URL。
- 主应用 `GET /api/playback/availability` 查询恢复时机；代理 `GET /availability` 返回 `status`（`ready` 或 `limited`）、`retry_after` 秒数及 `remaining` 次数。查询不消耗 GD 额度。
- 主应用 `GET /api/playback/announcement/{reason}.mp3` 提供缓存的故障原因语音；网页在音频不可用时尝试浏览器语音降级。
- 主应用 `GET /api/playback/cooldown/content.json` 返回 `{version, items}`，只列出已经生成成功的陪伴内容；每项包含 `id/title/period/text/url`。音频地址为 `/api/playback/cooldown/{version}/{id}.mp3`，`version` 形如 `v1-{12位摘要}`，随 Qwen/MiniMax 模型、音色、指令、音频参数、edge-tts 音色或文案变化，也复用于故障播报和固定串场文件，适合长期缓存。清单为空或请求失败时，网页播放固定等待播报并以浏览器语音降级，到期恢复探测不受影响。
- 曲库代理 `GET /lyrics/{source}/{song_id}.json` 保持旧调用兼容，可选查询参数 `title`、`artist` 启用跨渠道补找。成功返回 `{lyric, translation, source}`；限流返回 HTTP 429、`Retry-After` 头和 `detail={status:"limited",retry_after}`，临时故障返回 HTTP 502 与结构化 `detail`。
- 曲库代理 `POST /resolve` 提供共享解析服务，返回 `track` 元数据、相对路径、已查渠道，限流时附等待秒数。
- 原点歌接口的 `items/actions` 保持兼容；所有音源失败均返回 `notice/availability` 和 `next` 动作，客户端先播报后推进。旧 `/api/chat` 同样走校验，返回可见提示。
- `/api/show` 无可播歌曲时仍使用相应错误状态码，但 `detail` 由纯文字改为包含原因与恢复信息的对象；自建客户端需兼容该结构。
- `resolve_multi.py` 通过常驻代理解析维护歌单。任何歌曲未验证成功时保持原文件，不用不完整结果覆盖已有歌单。

范围涉及故障后的连续播放、暂停资源释放、节目错误响应和代理额度存储，不迁移歌单或收藏。默认额度数据库为 `data/gd-quota.sqlite3`；可用 `GD_QUOTA_DB` 指定共享路径，systemd 部署使用 `/var/lib/tingjian/gd-quota.sqlite3`。数据库只保存请求计数与冷却，不保存歌曲、签名地址、歌词或用户输入。

从旧内存额度版本首次升级时，先停止旧代理并设置至少 300 秒的迁移冷却；若已知上游等待更长，应保留更晚的恢复时间。回退代码与对应服务配置可恢复旧行为，但须保留当前 SQLite 额度状态，不能用旧备份覆盖来重置预算。旧实现不读取该状态，重启前必须等待已记录冷却结束且最后一次 GD 请求已过去 300 秒，恢复后仍须保持每 300 秒最多 45 次的限制。具体操作见[部署手册](../DEPLOY-HANDOFF.md#7-更新与恢复)。

## English

With automatic continuation enabled, the browser prepares one next programme when at most two songs remain or the estimated remaining time is at most five minutes. A ready programme is consumed once; an in-flight request is reused at handoff. Optional `prefetch: true` on `/api/show` and the proxy `/resolve` uses one background generation slot, two concurrent recording checks, at most six uncached GD calls per candidate, and one narration synthesis, reserving twelve calls within the existing shared budget for foreground work. Background failures stay quiet, respect retry delays and may yield to one foreground attempt when playback actually needs the programme. Pause cancels pending work while retaining ready data for up to fifteen minutes; stop clears it. Theme and preference changes invalidate old results. No song audio is pre-downloaded.

Every recommendation and explicit song request must pass recording identity matching and a real audio range probe before admission. The resolver searches the ten channels listed by GD Studio, respecting artist and version constraints. Searches, URLs, and lyrics share exactly 45 allowed requests per rolling 300 seconds. SQLite transactions coordinate processes sharing the same database and preserve counts and cooldowns across restarts. Cache hits and merged requests do not consume additional slots. Upstream `Retry-After` is never shortened, including waits longer than 300 seconds. Rate limits and incomplete searches are never reported as proof that a song does not exist.

Missing sources, rate limits, and temporary failures produce a text notice and a cached spoken explanation before the player tries the next recommendation. Explicit missing-song notices identify the requested track. Cached URLs are probed again without GD requests. With nothing playable during a cooldown, the player rotates through eight pre-generated companion segments about mood, relaxation, conditional weather, and the time of day, synthesized by the currently available Qwen, MiniMax, or edge-tts provider. It performs no live weather or location lookup and makes no GD, DeepSeek, or cloud TTS calls while waiting. Availability checks consume no GD quota; music resumes immediately when allowed. Pausing or closing the page cancels requests, companion segments, waiting timers, and audio connections; pause retains the queue and playback position. Cooperative server cancellation stops further searches, while requests already sent still count. Same-origin streaming supports seeking without saving song audio.

Lyrics first use the audio item's `source` and `lyric_id`. Only an empty HTTP 200 response triggers strict cross-channel fallback by title, artist, and recording version. A 429 response carries `retry_after` and is retried when due. Network errors, 18-second timeouts, invalid responses, and HTTP 408/425/5xx retry after 10/20/40/60 seconds, respecting longer server cooldowns. Success stops retries; empty 200 responses and other 4xx errors remain manually retryable. Rate limits and temporary failures are never cached as empty or presented as confirmed missing lyrics. Track changes, pause, stop, and page close cancel lyric requests and retry timers. Resuming the same track preserves its original cooldown deadline. The proxy holds at most 128 entries: successful lyrics for six hours and, only after all four fallback channels have been searched, an empty result for 60 seconds. An 18-second total budget and six candidate limit constrain fallback without bypassing quota. Primary fetches and cross-channel fallback still share the same 45-request rolling budget and upstream cooldown.

The availability, cached announcement, cooldown manifest, and versioned cooldown-audio endpoints support this recovery flow. The manifest lists only generated files. The lyric endpoint remains backward compatible and accepts optional `title` and `artist`; its 429 response supplies both `Retry-After` and structured status details. Song-request failures include a `next` action, and `/api/show` errors use a structured `detail` object. The quota database contains counts and cooldowns, not media, signed URLs, lyrics, or user input. Upgrading from in-memory accounting requires an initial 300-second migration cooldown, or a longer known upstream wait. Keep the current database during rollback. Before running an older implementation that cannot read it, wait until the recorded cooldown has ended and 300 seconds have elapsed since the last GD request, and retain the 45-request limit. Playlists and favorites require no migration.

官方参考 / Reference: [GD 音乐台 API](https://music-api.gdstudio.xyz/api.php)，文档更新日期 2026-06-26，核验日期 2026-09-09。GD Studio 的服务规则与项目致谢继续适用。

## 动态发现

`POST /discover` 接收最多 3 个检索词与可选 `prefetch`。每次最多 3 次搜索、总计约 12 秒，关键词与分页轮换，搜索及后续播放校验共用原有滚动额度。发现请求始终保留 12 次额度给音频校验、当前播放与歌词。仅缓存真实歌曲元数据，最多 2000 条，每次返回最多 240 条；下一次搜索可以继续引入其他歌曲。缓存的搜索录音资料可供解析器优先探测，入队仍须校验实际音频。

`/api/show` 合并动态发现和精选补充目录，每期优先保留约半数探索位置。`discovery_status` 与 `discovery_candidates` 表示当次发现状态和候选数，`discovery_count` 表示最终通过验证的新发现歌曲数。上游失败时使用已有元数据和精选清单，按实际返回状态说明可用性。

## 限流音乐接力与节目补足

每个连续限流周期仅播一次限流提醒，音频结束前做一次只读额度检查。仍受限时优先用当前队列、预备节目或 `POST /api/playback/cached` 返回的歌曲续播；本周期缓存歌去重，地址失效后跳过，缓存为空则静默等待。额度恢复后在曲目结束边界接入新节目。准备等待也只保留一次初始提醒。

缓存是已验证录音资料与 CDN 播放地址，歌曲音频通过在线 CDN 播放。曲库代理 `POST /cached` 最多返回 16 首，过期的短验证窗口仅探测原 CDN 地址，总计最多约 5 秒，不调用 GD 搜索或取链。非限流节目补足遵守近期和少推荐过滤。限流时可明确回放较早缓存歌曲补齐节目，保护当前队列尾部、已选歌曲和少推荐记录，并在节目摘要中标明。

节目目标 8 首。候选逐批最多 2 首验证，每首新发现候选最多 2 次未缓存上游请求，精选候选保留最多 6 次以校验其他码率或渠道，总计最多尝试 24 个新候选；缓存可播曲参与选歌并在不足时补位。`target_count`、`count`、`cached_count`、`partial` 和 `shortfall` 返回实际情况。额度检查等待至少 12 次请求的余量，避免仅恢复一次调用就重复启动节目生成。主动点歌与播放修复保留原有跨渠道检索能力。
