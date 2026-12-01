# 听间生产修复计划

本文件是本轮审查的执行清单。任务只有在代码修改和对应验收命令都通过后才能标记为“已完成”。当前工作区执行前基线：`git status --short --branch` 为 `main...origin/main` 且无改动；`python3 -m py_compile backend/app.py musiclib/proxy_server.py musiclib/resolve_multi.py tts/engine.py tts/server.py asr/server.py` 通过；`git diff --check` 通过；系统 Python 因未安装 FastAPI/zhconv 导入失败；临时隔离环境安装 `backend/requirements.txt` 后原有 142 个测试全部通过。

状态：待办、进行中、已完成、已阻塞、待确认。优先级：P0（远程滥用/严重成本/数据泄露/整体不可用）、P1（生产安全或核心正确性）、P2（可靠性/维护性）、P3（工程卫生）。

## 任务清单

### T-01 未认证、无预算的高成本 API

- 状态：已完成；优先级：P0；工作量：L；依赖：无。
- 问题/证据/定位：`backend/app.py` 的 `/api/show`、`/api/radio/playlist`、`/api/talk`、`/api/intent`、`/api/chat`、`/api/playback/resolve` 会触发 LLM/TTS/ASR/歌曲解析；Nginx 仅有单 IP 限流。
- 修复目标/范围：统一按 IP/客户端、全局并发和 provider 每日预算保护高成本入口，超限返回 `429` 和 `Retry-After`，健康检查不受影响。
- 验收/验证：同一客户端超过配置阈值收到 `429`；并发数不超过配置；预算耗尽不再发外部请求；运行 `pytest -q` 并进行并发 API 探针。

### T-02 async 路由同步阻塞

- 状态：已完成；优先级：P1；工作量：M；依赖：T-01。
- 问题/定位：`backend/app.py` 的 `_whisper_transcribe`、`/api/talk`、`make_mixed_episode` 直接执行同步 I/O/LLM。
- 修复目标/范围：将阻塞调用放入受控线程并增加 deadline。
- 验收/验证：mock provider `sleep(10)` 时健康检查仍响应；超时在 deadline 内结束；`pytest -q`。

### T-03 上传和 ASR 无流式上限

- 状态：已完成；优先级：P1；工作量：M；依赖：T-01。
- 问题/定位：`backend/app.py:api_talk` 先 `request.body()`；`asr/server.py:transcribe` 无上限读取；Nginx 为 10m。
- 修复目标/范围：Content-Length 预检、未知长度流式读取、统一字节/时长上限、Nginx 4m。
- 验收/验证：固定长度和 chunked 超限均返回 `413`；合法 WAV 仍可识别；内存不随超限体完整增长。

### T-04 原始语音和转写文本保留策略

- 状态：待确认；优先级：P1；工作量：M；依赖：T-03。
- 问题/定位：`backend/app.py` 的 `TALK_IN_DIR`、`api_talk` 写 `last.wav`；`asr/server.py` 曾打印完整转写。
- 修复目标/范围：默认不保留原始音频，诊断模式短 TTL，日志脱敏，目录 0700。
- 验收/验证：正常 `/api/talk` 后无 `last.wav`；日志无完整转写；诊断文件可过期且不可静态访问。
- 待确认：是否必须保留最近一次音频；默认按“不保留、诊断可选”执行。

### T-05 语音清理不覆盖所有入口

- 状态：已完成；优先级：P1；工作量：M；依赖：T-04。
- 问题/定位：`_cleanup_old_voice` 只在 `segments_to_items` 触发，`/api/talk` 和混合电台可能绕过。
- 修复目标/范围：按文件数和总字节数清理，所有口播入口完成后执行，清理失败可观察。
- 验收/验证：制造超过配额的文件，最老文件被删除；目录不可写时有日志且接口不静默成功。

### T-06 Docker/Compose 不完整

- 状态：已阻塞；优先级：P1；工作量：L；依赖：无。
- 问题/定位：`Dockerfile` 只复制 backend；`docker-compose.yml` 只有 radio 且含 `<SERVER_IP>` 占位符，缺 musiclib/TTS/ASR 关系。
- 修复目标/范围：镜像复制完整运行代码；Compose 使用环境变量、musiclib 服务、healthcheck 和明确内部地址。
- 验收/验证：`docker compose config` 通过；`docker compose build --no-cache` 已尝试但因本机 Docker daemon 未启动而阻塞，未标完成。
- 待确认：Compose 是否为生产路径；默认按可运行部署文件修复。

### T-07 外部音频 URL SSRF/无上限

- 状态：已完成；优先级：P0；工作量：M；依赖：T-01。
- 问题/定位：`backend/app.py:_download_audio` 直接请求 provider 返回 URL。
- 修复目标/范围：HTTPS、域名 allowlist、DNS/IP 私网阻断、重定向复查、流式响应上限。
- 验收/验证：loopback、元数据地址、私网、HTTP、未知域名和超大响应拒绝；合法 provider URL 可用。

### T-08 TTS 重试放大和无总 deadline

- 状态：已完成；优先级：P1；工作量：M；依赖：T-01、T-07。
- 问题/定位：`backend/app.py:tts_to_mp3` 对 Qwen/MiniMax 多次重试，`segments_to_items`/混合电台并行生成。
- 修复目标/范围：总 deadline、并发上限、重试预算和退避。
- 验收/验证：timeout/429/401/500 mock 下调用次数和总耗时有硬上限；`pytest -q`。

### T-09 毫秒文件名并发覆盖

- 状态：已完成；优先级：P2；工作量：S；依赖：无。
- 问题/定位：`backend/app.py` 的节目、混合电台和 talk 文件名使用毫秒时间戳。
- 修复目标/范围：UUID 后缀和原子落盘。
- 验收/验证：100 并发生成无重复路径、内容不串；异常退出不暴露半文件。

### T-10 ASR 修正结果被丢弃

- 状态：已完成；优先级：P1；工作量：S；依赖：无。
- 问题/定位：`backend/app.py:api_talk` 计算 `corrected`，后续 prompt 使用 `text`。
- 修复目标/范围：后续 LLM 使用 `corrected`，失败时回退原文。
- 验收/验证：mock correction 并断言后续 prompt 包含修正文本。

### T-11 `/api/talk` LLM schema 未验证

- 状态：已完成；优先级：P1；工作量：M；依赖：T-01。
- 问题/定位：`api_talk` 直接对 `raw_llm` 调 `.get()`。
- 修复目标/范围：校验 object、字段类型和长度，非法响应稳定降级。
- 验收/验证：list/string/缺字段/超长响应不产生 traceback；合法响应兼容。

### T-12 WAV 校验不严格

- 状态：已阻塞；优先级：P1；工作量：M；依赖：T-03。
- 问题/定位：`backend/app.py:_wav_info` 和 `asr/server.py:transcribe` 未严格校验 PCM16、mono、block align、data 边界。
- 修复目标/范围：共享 16kHz mono PCM16、长度和时长校验。
- 验收/验证：合法 WAV 通过；stereo、8/24-bit、float、截断、超时长全部拒绝。

### T-13 生产公开 Swagger/OpenAPI

- 状态：已完成；优先级：P2；工作量：S；依赖：T-01。
- 问题/定位：`backend/app.py:FastAPI` 使用默认 docs/openapi，线上 `/docs` 和 `/openapi.json` 可匿名访问。
- 修复目标/范围：生产关闭，开发保留。
- 验收/验证：生产配置下 `app.openapi_url`/`app.docs_url` 为 `None`；隔离环境 `tests.test_hardening.InputAndStorageHardening.test_production_docs_are_disabled` 通过。

### T-14 外部异常详情泄露

- 状态：已完成；优先级：P2；工作量：S；依赖：无。
- 问题/定位：`fetch_library`、`api_radio_playlist` 把异常字符串放进客户端响应。
- 修复目标/范围：稳定错误码，内部日志只保留错误类型并脱敏。
- 验收/验证：注入含 token、路径、URL 的异常，响应不包含敏感片段。

### T-15 JSON/音频非原子写

- 状态：已完成；优先级：P2；工作量：M；依赖：T-09。
- 问题/定位：`ALARM_FILE.write_text`、`_save_recent`、TTS `write_bytes` 直接写目标文件。
- 修复目标/范围：临时文件、fsync、原子 rename、损坏检测。
- 验收/验证：写入中途故障时只能读到旧完整版本或新完整版本。

### T-16 alarm 全局写接口

- 状态：已完成；优先级：P1；工作量：S；依赖：T-01、T-15。
- 问题/定位：`backend/app.py:/api/alarm` 未认证写共享 `alarm.json`。
- 修复目标/范围：默认关闭公共写入；保留时要求管理员 token。
- 验收/验证：未授权写返回 403；授权写原子且格式严格。
- 待确认：alarm 是否仍为产品功能；默认关闭公共写。

### T-17 访客 token 可伪造且数据库无限增长

- 状态：已完成；优先级：P2；工作量：M；依赖：T-01。
- 问题/定位：`record_visit` 接受任意 token，`/api/visits` 无速率和每日上限。
- 修复目标/范围：服务端签名 cookie、客户端限速、每日最大 distinct visitor、过期/聚合策略；请求体 token 仅保留兼容字段，不作为身份依据。
- 验收/验证：无有效 cookie 时服务端下发 HttpOnly/Secure 签名 cookie；伪造或任意请求体 token 不能选择统计身份；重复 cookie 幂等，数据库每日上限有效。

### T-18 NCM Cookie 无条件转发

- 状态：已完成；优先级：P1；工作量：M；依赖：T-07。
- 问题/定位：`_ncm_cookie_headers` 将 cookie jar 全部拼接到请求。
- 修复目标/范围：按 domain/path/expiry/secure 和 allowlist 过滤。
- 验收/验证：未知域、过期 cookie、跨域重定向不携带 cookie。

### T-19 外部音乐/歌词服务单点依赖

- 状态：已完成；优先级：P1；工作量：L；依赖：T-01、T-07。
- 问题/定位：`musiclib/proxy_server.py` 上游 GD API 与 `backend/app.py` 播放链路强依赖，health/availability 曾不一致。
- 修复目标/范围：缓存、timeout、熔断、维护状态和可观测错误。
- 验收/验证：上游 timeout/429/5xx 在 deadline 内降级；缓存可播；无缓存返回明确维护状态。

### T-20 歌曲/歌词来源授权风险

- 状态：待确认；优先级：P0；工作量：M；依赖：T-19。
- 问题/定位：`musiclib/proxy_server.py:/lyrics/{source}/{song_id}.json` 公开完整歌词和第三方播放地址。
- 修复目标/范围：来源授权清单、未确认来源默认关闭、单来源开关、文档真实说明。
- 验收/验证：每个生产来源有授权结论；未确认来源不公开完整正文。
- 待确认：来源和歌词授权边界；未确认前不标记完成。

### T-21 Provider HTTP 响应体无上限

- 状态：已完成；优先级：P1；工作量：M；依赖：T-07、T-08。
- 问题/定位：`post_provider`、`_download_audio`、Qwen 响应读取无统一硬上限。
- 修复目标/范围：分块读取、Content-Type/字段校验、JSON/音频/错误体分别限额。
- 验收/验证：无 Content-Length 的超大 chunked 响应在上限处中止。

### T-22 LLM 输出长度/schema 不统一

- 状态：已完成；优先级：P1；工作量：M；依赖：T-01、T-11。
- 问题/定位：intent/talk/show/mixed episode 的 reply、items、introductions 缺统一上限。
- 修复目标/范围：独立 schema、字符/数组/节目段数上限，超限稳定降级。
- 验收/验证：超长、深层、异常类型输出不进入 TTS，合法格式兼容。

### T-23 音乐代理允许 HTTP 媒体地址

- 状态：已完成；优先级：P1；工作量：S；依赖：T-07、T-19。
- 问题/定位：`musiclib/proxy_server.py:_allowed_media_url` 和重定向允许 `http`。
- 修复目标/范围：生产只接受 HTTPS，每次重定向重新校验。
- 验收/验证：HTTP 和 HTTPS→HTTP 重定向拒绝；合法 HTTPS 通过。

### T-24 依赖不可重复

- 状态：已完成；优先级：P2；工作量：S；依赖：T-06。
- 问题/定位：`backend/requirements.txt` 的 aiohttp 使用范围版本。
- 修复目标/范围：锁定生产依赖、Docker/CI 使用同一锁文件。
- 验收/验证：`/tmp/audio-deline-lock` 按 requirements.txt 安装并生成 lock；锁定环境运行 174 个测试全部通过。Docker 使用 lock 的构建仍受 T-06 阻塞。

### T-25 关键故障场景缺自动化测试

- 状态：已阻塞；优先级：P1；工作量：L；依赖：相关 T-01 至 T-24。
- 问题/定位：现有 142 测试未覆盖限流、chunked 超限、provider 超大响应、WAV 异常、原子写、Compose、docs、清理、上游故障和 token 滥用。
- 修复目标/范围：为每个修复任务补最小回归测试，并补部署/探针检查。
- 验收/验证：`python3 -m unittest discover -s tests -p 'test_*.py' -v`、`pytest -q`、Compose 验证全部通过。

### T-26 结构化日志、指标和告警缺失

- 状态：已完成；优先级：P2；工作量：M；依赖：T-01、T-02、T-08、T-19。
- 问题/定位：现有日志主要是 `print`，没有 request ID、provider 耗时/重试、配额、磁盘和清理指标。
- 修复目标/范围：结构化 request log、X-Request-ID、敏感字段脱敏、关键计数和告警阈值。
- 验收/验证：失败请求可按 request ID 关联；日志无 token/Cookie/完整转写；超时、限流、磁盘阈值可检索。

## 执行阶段

1. 阶段 0：记录基线、固定依赖和环境，不改生产流量。
2. 阶段 1：T-01、T-07、T-18、T-23、T-13，先封住滥用、SSRF、Cookie、明文媒体和公开文档。
3. 阶段 2：T-03、T-12、T-02、T-08、T-21、T-22、T-04、T-05，控制输入、阻塞、超时、响应体和隐私文件。
4. 阶段 3：T-10、T-11、T-09、T-15、T-14、T-17、T-16、T-19，修复业务正确性、数据完整性和上游降级。
5. 阶段 4：T-06、T-24、T-25、T-26，完成部署、依赖锁定、测试和运维收口。

每个阶段结束时必须通过编译、相关测试和对应探针；高风险改动独立提交并保留配置或 feature flag 回滚点。T-04、T-06、T-16、T-20 的待确认决策采用计划中的保守默认，但 T-20 在授权结论明确前不能标记完成。

## 实际执行与验收记录

以下记录对应当前提交后的真实命令结果；没有列为“通过”的项目不视为任务完成。

| 任务 | 当前证据 | 结果 |
| --- | --- | --- |
| T-01 | `/tmp/audio-deline-lock/bin/python -m pytest -q`；`tests/test_hardening.py` 覆盖 429、全局并发槽位和 SQLite provider budget。 | 通过；配置和管理员凭证仍需按部署环境填写。 |
| T-02 | `test_talk_whisper_blocking_call_runs_outside_event_loop`、`test_mixed_episode_has_an_overall_deadline`；`api/talk` 和混合电台外部调用使用 `asyncio.to_thread`，两条链路均有整体 deadline。 | 通过代码/回归测试。 |
| T-03 | `test_talk_rejects_body_before_buffering_when_content_length_exceeds_limit`、`test_limited_reader_rejects_chunked_body_without_content_length`；Nginx 上传限制为 4m。 | 通过。 |
| T-04 | 默认 `/api/talk` 不写原始音频；诊断模式写唯一 `debug_*.wav` 并按 `TALK_DEBUG_RETENTION_SECONDS` 清理；`test_debug_audio_cleanup_enforces_retention_and_uses_private_directory` 通过，日志仅记录长度。 | 保留“待确认”，等待产品确认是否启用诊断及保留时长。 |
| T-05 | `test_voice_cleanup_enforces_file_count`；`/api/talk` 返回前也调用全局清理；清理失败计数写入 metrics；磁盘 critical 状态拒绝新的 TTS 写入。 | 通过。 |
| T-06 | 已修正 ASR Dockerfile 的根目录 build context `COPY` 路径；`docker compose config` 通过；`docker compose build --no-cache` 和 `docker buildx build --check` 均因本机 Docker socket 不存在失败，未执行镜像启动探针。 | 阻塞，不能标完成。 |
| T-07 | `test_provider_url_rejects_insecure_and_private_hosts`、`test_audio_download_revalidates_each_redirect`、provider 音频 body 上限测试；下载逐块读取并逐跳校验重定向。 | 通过。 |
| T-08 | `test_non_retryable_provider_failure_skips_duplicate_calls`、`test_retryable_provider_failure_is_bounded_to_three_attempts`；TTS 总 deadline 测试通过。 | 通过。 |
| T-09 | `test_talk_file_names_are_unique_for_same_logical_key`、原子写测试；UUID 后缀和 `os.replace` 已验证。 | 通过。 |
| T-10 | `test_talk_uses_corrected_text_in_final_llm_prompt` 断言传给最终 LLM 的 prompt。 | 通过。 |
| T-11 | `test_talk_invalid_llm_shape_degrades_without_traceback` 覆盖 list/string/缺字段。 | 通过。 |
| T-12 | 新增 `backend/wav_validation.py`，后端和 ASR 服务共享 PCM16/mono/16kHz、block/data 边界、字节和时长校验；`test_shared_wav_validator_rejects_truncated_and_oversized_audio` 及后端格式测试通过。ASR 镜像因 Docker daemon/模型缺失未能做真实识别探针。 | 阻塞：需带模型的 ASR 运行时完成真实 HTTP 识别探针。 |
| T-13 | 生产配置下 docs/openapi 为 `None`；开发环境探针确认 `/docs` 和 `/openapi.json` 保留。 | 通过。 |
| T-14 | `test_external_errors_do_not_escape_in_fetch_library_detail` 注入 token、内网 URL 和路径并断言响应不泄露。 | 通过。 |
| T-15 | `test_atomic_write_never_leaves_target_without_complete_content`；JSON、Qwen/MiniMax/本地 TTS 和 edge-tts 音频均先写临时文件，再 fsync + rename；alarm/recent 同样原子写入。 | 通过单元验证。 |
| T-16 | `test_alarm_write_requires_admin_token_by_default`；未授权 403，授权写入原子 JSON。 | 按“默认关闭公共写入”完成；产品是否继续提供 alarm 仍需确认。 |
| T-17 | `/api/visits` 下发并验证 `tingjian_visitor` 签名 cookie；前端契约测试验证 cookie 跨请求/跨日幂等，随机身份仍受每日上限限制。 | 通过。 |
| T-18 | `test_ncm_cookie_jar_filters_domain_and_expiry` 覆盖 domain、路径匹配、expiry、secure；不同 NCM endpoint 使用独立路径缓存。 | 通过。 |
| T-19 | `test_music_availability_uses_short_stale_cache_during_upstream_failure`；上游失败返回稳定维护状态，短 TTL 缓存可用。 | 通过代码/回归测试；线上探针需部署后复核。 |
| T-20 | Compose 和 systemd musiclib 服务均默认 `ALLOW_FULL_LYRICS=0`；`test_lyrics_can_be_disabled_by_source_policy` 返回 451。 | 保留“待确认”，授权/条款结论未由项目负责人给出。 |
| T-21 | `test_provider_body_limit_stops_chunked_response` 覆盖无 Content-Length 的超大响应。 | 通过。 |
| T-22 | talk schema、mixed episode 字符/数组截断和 provider body 限制测试通过。 | 通过。 |
| T-23 | `test_music_proxy_rejects_plain_http_media`；HTTP 和不安全来源不再接受。 | 通过。 |
| T-24 | `/tmp/audio-deline-hash/bin/pip install --require-hashes -r backend/requirements.lock` 成功；同一干净 venv 的 `python -m pytest -q` 为 174 passed。 | 通过带 hashes 的锁定环境；Docker 构建随 T-06 阻塞。 |
| T-25 | Python `unittest` 174 tests OK；`python -m pytest -q` 为 `174 passed`；Node `node --test tests/*.test.mjs` 为 12 passed；Compose config 通过。 | 阻塞：Docker build/启动探针缺失。 |
| T-26 | 请求日志包含 `request_id`、path、status、duration；管理员保护的 `/metrics`；磁盘 warn/critical 状态转换产生有界结构化告警，critical 状态拒绝新 TTS；`test_critical_disk_state_rejects_new_tts_and_emits_bounded_alert` 通过。 | 通过代码和回归测试；外部监控平台接入不属于本轮范围。 |

### 当前阻塞与待确认

- T-06/T-25：Docker daemon 已恢复，但镜像构建仍被 Docker Hub registry 网络阻塞：`docker compose build --no-cache` 两次在 `auth.docker.io` 超时，宿主机 curl 同样失败；因此仍不能声称镜像可构建、Compose 可启动或 healthcheck 通过。
- T-04：需要产品确认原始语音诊断保留时长；当前默认不保留，诊断开关为显式配置。
- T-12：需要带模型文件的 ASR 运行时完成一次合法 WAV 与超限 WAV 的真实 HTTP 探针。
- T-20：需要项目负责人确认各音乐/歌词来源授权和公开展示边界；未确认来源在 Compose 默认关闭完整歌词。
- T-26：代码级结构化日志、受保护 metrics 和磁盘阈值告警已完成；外部监控平台接入不属于本轮范围。

## 非本次范围

前端视觉重构、整体框架重写、更换供应商、数据库迁移、新用户/支付/社交功能、无证据的额外性能优化、完整 CI/CD 平台和推荐算法重写。

## 执行日志

- 2026-10-03：基线记录完成；系统 Python 缺少运行依赖，隔离 venv 中原有 142 测试通过。
- 2026-10-04：完成阶段 1～3 的代码修复和回归测试；补齐 TTS 非瞬时错误不重试及 `/api/talk` 总 deadline。
- 2026-10-04：隔离锁定环境 `pytest` 为 174 passed，Node 测试为 12 passed，`py_compile`、`git diff --check`、`docker compose config` 通过；Docker build 因 daemon 缺失阻塞。
- 2026-10-04：requirements.lock 改为 pip-compile 生成的带 hashes 锁定文件；干净 venv 的 `pip install --require-hashes` 和 174 个 Python 测试均通过。
- 2026-10-04：尝试 `docker desktop start`，约两分钟后仍因 Docker Desktop 未完成启动而取消；Docker socket 仍不存在。
- 2026-10-04：本轮继续执行基线复核：174 个 Python 测试、12 个 Node 测试、`py_compile`、`git diff --check`、`docker compose config` 均通过；`systemd-analyze` 与 `nginx` 在当前主机不可用，未伪造部署语法验证结果。
- 2026-10-04：再次复核锁定环境：`pytest -q` 为 174 passed，`unittest discover` 为 174 tests OK，Node 为 12 passed；`docker info` 仍因 Docker socket 不存在失败，仓库未发现 ASR 模型文件。
- 2026-10-04：Docker Desktop CLI 报告已运行但 daemon socket 仍不存在；尝试一次可逆重启并等待约三分钟，重启命令无进展后终止等待，独立 `docker info` 仍退出 1，未执行构建或启动探针。
- 2026-10-04：目标恢复后的新一轮基线复核：工作区干净；锁定环境 `pytest -q` 为 174 passed，Node 为 12 passed；Docker `docker info` 仍因 daemon socket 不存在退出 1，仓库仍无 ASR 模型文件；T-04/T-20 尚未收到决策。
- 2026-10-04：第二轮恢复审计发现 Docker Desktop 错误窗口明确报告 `repairing vmnetd configuration` / `configuring privileged port mapping` 的 AppleScript 权限错误；未点击恢复出厂或上传诊断，`docker info` 仍退出 1。T-06/T-25 需要管理员修复 Docker Desktop 后重试。
- 2026-10-04：第三轮恢复审计仍观察到同一 Docker Desktop 错误窗口和缺失 daemon socket；`docker compose config` 仍通过，未发现 ASR 模型文件。连续三轮恢复审计均未解除 T-06/T-12/T-25 的运行时阻塞。
- 2026-10-04：恢复目标再次启动后 Docker Desktop 报告残留进程 PID 25495；通过错误窗口的“Stop processes”清理后，启动重新停在 vmnetd 管理员授权提示，`docker info` 仍失败。不能代替用户输入管理员凭据或接受该特权授权。
- 2026-10-04：恢复后第二次审计仍见 `com.docker.backend`、Docker Desktop 进程和等待 vmnetd 特权授权的 `osascript`，但 Docker socket 仍不存在；Compose 配置可解析，ASR 模型仍缺失。
- 2026-10-04：恢复后第三次审计：vmnetd 授权等待进程已持续存在，`docker info` 仍退出 1，Compose config 仍通过，工作区干净且 ASR 模型仍缺失；恢复后的同一阻塞达到三轮。
- 2026-10-04：Docker daemon 已恢复（`docker info` 成功），但两次 `docker compose build --no-cache` 均因拉取 `python:3.12-slim` 时访问 `auth.docker.io` 超时失败；宿主机对 Docker Hub registry/auth 的 curl 同样超时。T-06/T-25 的阻塞已从 daemon 权限转为外部 registry 网络不可达。
- 2026-10-04：恢复后的新一轮审计确认 Docker daemon 仍正常，但 `auth.docker.io` 与 `registry-1.docker.io` 的 15 秒连通性探测仍超时，未重启构建；ASR 模型目录仍为空。
- 2026-10-04：恢复后第二次审计：`docker info` 仍通过，但 Docker Hub auth/registry 连通性再次超时，工作区干净且 ASR 模型仍缺失；未修改代理或镜像源配置。
- 2026-10-04：恢复后第三次审计：Docker daemon 仍正常，但 auth/registry 两端连通性再次超时；ASR 模型仍缺失，工作区干净。恢复后的 Docker Hub 网络阻塞达到三轮。
- 2026-10-04：补齐磁盘 warn/critical 结构化告警和 TTS 拒绝路径，T-26 达到代码级验收。
- 2026-10-04：再次恢复后的首轮审计：Docker daemon 仍正常，`auth.docker.io` 和 `registry-1.docker.io` 仍在 5 秒内连接超时，ASR 模型目录为空；未尝试绕过网络限制。
- 2026-10-04：再次恢复后的第二轮审计：daemon 仍正常，Docker Hub auth/registry 再次连接超时，ASR 模型目录仍为空，工作区干净。
- 2026-10-04：恢复后的第三次审计：daemon 仍正常，但 Docker Hub auth/registry 连续第三轮连接超时，ASR 模型仍缺失；该恢复周期的网络阻塞达到三轮。
- 2026-10-04：提取共享 WAV 校验器供后端/ASR 使用，并修正 ASR Dockerfile 的根目录 build context 路径；ASR 真实运行探针仍受 Docker daemon 和模型文件阻塞。
- 2026-10-04：按用户授权将提交 `f54f9654e6c0976552a3df8bd05e9d032f2d49c3` 部署到腾讯云生产主机 `VM-0-6-ubuntu`（公网地址 `106.55.13.245`）。发布归档 SHA-256 为 `b93d8c3a8e468e6e7c4670452535de1f9c6909e33a0bbd2cd63e5baa4e092a26`；远端锁定依赖安装完成，`pip check` 和导入检查通过。部署前已保存代码、环境、systemd 和 Nginx 备份；未覆盖运行时 `data/`、TTS venv 和模型文件。
- 2026-10-04：生产 systemd 服务 `tingjian`、`tingjian-musiclib`、`tingjian-tts` 重启后均为 active；Nginx 配置测试和 reload 通过。线上 HTTPS 首页、`/health`、`/music/_health`、`/api/playback/availability` 和 cooldown 内容探针通过；HTTP 自动跳转 HTTPS；生产 `/docs` 与 `/openapi.json` 返回 404；歌词完整正文按来源策略返回 451。T-19 的生产探针达到“上游可用/维护状态可辨识”的部署验收，T-13 的生产探针通过。
- 2026-10-04：执行一次真实生产 `/api/show` 验收（request ID `deploy-f54f9654`）：HTTP 200、返回 4 个节目项，4 个音频 URL 均可通过 HTTPS Range 请求取得 `audio/mpeg` 且返回合法 MP3 头；服务日志显示一次 LLM provider `ClientResponseError`，口播按设计降级为模板，故仅证明主链路和降级链路可用，不证明当前 provider 的成功路径。
- 2026-10-04：生产回滚材料保留在远端 `/opt/easy-radio-host.backup-f54f9654.tar.gz`、`/etc/tingjian/radio.env.backup-f54f9654`、`/etc/tingjian/systemd-backup-f54f9654/` 和 `/etc/tingjian/nginx-audio.conf.backup-f54f9654`；发布 staging 目录也暂留以便人工回滚。T-04、T-06、T-12、T-20、T-25 仍分别受产品/授权、Docker Hub 网络、ASR 模型或产品决策阻塞，未因上线而标记完成。
- 2026-10-04：生产回归发现歌词请求固定返回 451，原因是 `deploy/tingjian-musiclib.service` 的 `ALLOW_FULL_LYRICS=0` 部署默认覆盖了原有歌词能力；按用户明确要求恢复为 `1` 并重启 musiclib，线上同一歌词请求已返回 200 JSON。T-20 的授权确认仍未完成，当前配置代表产品行为选择，不代表法律/条款结论已完成。
- 2026-10-04：生产回归发现口播音频在浏览器中提前结束。根因是 `backend/app.py:local_synth` 使用 `aiohttp.StreamReader.read(limit)`，分块响应时只消费了当前首个网络块；真实生产同一口播经修复前落盘 MP3 时长约 0.792 秒，修复后通过逐块读到 EOF 的实现落盘时长约 7.020 秒。新增多分块响应回归测试；完整 Python 测试 175 passed，Node 测试 12 passed。
- 2026-10-04：发布修复提交 `fe90f13` 到生产，`tingjian`、`tingjian-musiclib`、`tingjian-tts` 均 active，Nginx 配置测试通过；歌词 200、健康检查 200、生产后端到本地 TTS 的真实时长验证通过。再次生成完整节目时因上游音乐源保护触发 429 冷却（约 232 秒）暂未完成整期节目复验，待冷却结束后需补做一次端到端节目验收。
- 2026-10-04：上游冷却结束后补做端到端验收：`/api/show` 返回 HTTP 200，节目返回口播和歌曲；新生成口播 MP3 为 32 kHz、128 kbps、约 6.948 秒，未再出现 0.8–1.1 秒截断。期间个别歌词请求再次收到上游 429 并带 `Retry-After`，说明当前是音乐源限额/冷却状态，musiclib 已恢复歌词能力且由前端既有重试逻辑处理。
- 2026-10-05：针对正常一期结束后静默等待的问题，新增 `preparing` 播报缓存；下一期请求与播报并行，只有播报完成后才切换节目，避免新旧音频重叠。浏览器连续播放回归验证四首歌结束后出现 `/announcement/preparing.mp3`、界面显示准备状态并自动进入下一期；完整 Python 测试 175 passed、Node 测试 12 passed、浏览器连续播放场景无 page error。
- 2026-10-05：发布提交 `72dbb27` 到生产；归档 SHA-256 为 `3c95e1f2d3f31808eb079e9e738bec23b8be29033cbad8d6d3e847f9bef65812`。`preparing` 线上缓存返回 200，MP3 为 32 kHz、128 kbps、约 6.286 秒；健康检查、播放额度探针和三个 systemd 服务均通过。
- 2026-10-05：生产回归发现裸歌名点歌在意图 LLM 失败时退化为反问，日志确认 `intent LLM 失败: ClientResponseError`。提交 `8211613` 增加本地歌单精确匹配及“播放/点播/歌手的歌名”等直接解析路径，明确点歌不再依赖意图 LLM；新增两条回归测试，完整 Python 测试 177 passed、Node 测试 12 passed。该提交已部署到腾讯云，`tingjian`、`tingjian-musiclib`、`tingjian-tts` 均 active，`/health` 返回 200；线上“晴天”请求已返回限额状态提示而非反问，因音乐源当时 `remaining: 0` 未能完成可播放歌曲验收。
- 2026-10-05：针对节目准备和音源冷却恢复期间静默等待的问题，新增 `starting` 准备播报；初次生成、手动换期和冷却恢复后的节目生成默认并行播放准备语音并请求节目，冷却期间仍播放陪伴内容，恢复时先播准备提醒再切换节目。浏览器连续播放测试新增初次准备与冷却恢复断言；Python 177 passed、Node 12 passed、`py_compile` 和 `git diff --check` 通过。提交 `f442998` 已部署到生产，三个 systemd 服务 active，`/health` 200，`starting` 与 `preparing` 播报均返回 200（约 80 KB、102 KB），线上音源额度当前 ready。
- 2026-10-05：针对重复歌曲概率偏高的问题，前端从已有本地收听历史恢复最近 50 首歌曲，并在生成新一期时同时排除当前队列中的歌曲；不新增服务端历史存储。新增 50 首排除窗口和前端契约测试，完整 Python 测试 179 passed、Node 12 passed、`py_compile` 和 `git diff --check` 通过。提交 `d102515` 已部署到生产，三个 systemd 服务 active，`/health` 200，线上 `app.js` 已包含 `RECENT_LIMIT = 50`、`episodeExclude()` 和新排除调用，音源额度探针为 ready。
- 2026-10-05：按需求将主节目和兼容连续电台的单期目标提高到 8 首；当仍有近期未播候选时不再为了凑满数量回补刚播歌曲，只有新候选耗尽才回补。主节目 LLM 输出上限调整为 1400 tokens，新增“10 首可用候选选出 8 首”的 API 回归；完整 Python 测试 181 passed、Node 12 passed、编译和 diff 检查通过。提交 `b3f51aa` 已部署，三个 systemd 服务 active、`/health` 200。生产端到端探针当次只返回 2 首歌曲，原因是 8 首并发复核过程中音源预算耗尽，随后 `/api/playback/availability` 为 `limited / remaining: 0`；这次结果反映上游额度，不代表选歌目标仍为 4 首。
- 2026-10-16：修复生产长期返回“服务繁忙”的故障。日志显示 10 月 6 日连续电台请求累计 8 次 `NameError` 后，所有高成本接口持续 429：同步 `resolve_song` 漏导入导致生成报错，路由直接处理分支又未在异常时释放全局并发槽。补齐导入，并将处理、读取请求体、子任务清理统一放入外层槽位释放的 `finally`；新增参数校验失败、生成失败、取消、请求体中断及同步解析回归。服务器现有锁定依赖下 `unittest discover -s tests -q` 为 187 tests OK，编译和本地 `git diff --check` 通过。仅更新生产 `backend/app.py` 并重启主服务，备份为 `/opt/tingjian-backups/busy-fix-20261016T023136Z/app.py`，恢复时复制回原路径并重启 `tingjian`；未变更配置、歌单、额度数据库或其他服务。线上连续 8 次参数错误均返回 422，后续请求正常进入处理；真实 `/api/show` 返回 200（约 68.3 秒），包含 3 首歌曲及 3 段口播，6 个音频地址的 HTTPS Range 请求均返回 206 和合法 MP3 头。服务器直接访问音乐上游获得 200，未观察到 IP 封禁；期间上游有间歇 503，5 首候选未验证可播被跳过，LLM 请求仍出现既有 `ClientResponseError`，本次口播使用模板文案和本地 TTS，未将其记为模型成功。
- 2026-10-16：修复节目恢复后“正在准备节目”提示残留：仅在节目成功返回且准备播报结束后清除旧提示，再激活新节目；后续 `data.notice` 及播放失败提示继续正常展示。浏览器新增首次生成、冷却恢复、自动换期提示消失与新提示保留断言，旧脚本能复现首次生成断言失败；修复后 1440×1000 完整播放连续性回归通过、无 page error，Node 12 项测试、JS 语法检查、Python 编译和 `git diff --check` 通过。初次默认视口完整回归因提示遮挡取消按钮超时，本次未改动该布局。仅更新线上 `backend/static/app.js`，备份为 `/opt/tingjian-backups/notice-fix-20261016T024057Z/app.js`，复制回原路径可恢复；无需重启服务。公网脚本 HTTP 200、`Cache-Control: no-cache`，与本地 SHA-256 一致；使用线上真实脚本及受控节目/音频响应验证旧准备提示消失、新提示保留，无 page error，此项不是新的上游音乐端到端验收。已打开的页面需刷新加载修复。
- 2026-10-18：按用户确认的方案实现一期后台预备与单次消费：自动续播在剩余不超过两首或估计剩余不超过 5 分钟时准备下一期，手动跳曲重新评估；ready 直接切换，在途结果复用，不重复请求/播报。独立预备状态保留 15 分钟，暂停取消在途但可保留 ready，停止清空；主题、偏好和歌曲插播使旧结果失效，旧响应不能恢复播放。合并 180ms 内的切歌/自然结束推进，明确手动下一首在关闭自动续播后仍有效；等待较长时使用现有缓存陪伴内容。新增可选 `prefetch` 默认 false，保留原普通 API 行为：后台仅一个节目槽、最多两首校验和一段 TTS；共享 45/300 秒额度内为前台保留 12 次，并精确计算恢复时间；每个后台候选最多 6 次未缓存 GD 请求，缓存与合并等待不计，后台校验总期限 90 秒。后台失败不打断当前歌曲，真正切换时可转为一次前台尝试，前台失败再遵守完整退避，避免把后台保留额度误当全站冷却。
  验证：服务器现有锁定依赖全量 199 tests OK、Node 20 tests passed，编译/JS 语法/`git diff --check` 通过；新增浏览器覆盖 ready/在途切换、快速 next 与 ended 两种顺序、暂停在途/暂停已 ready/停止后旧响应、主题和偏好失效、640 秒重试、前台取回后台保留额度、关闭自动续播后手动切换；原完整连续播放回归也通过。线上真实脚本配合受控响应复验全部新浏览器场景无 page error。初次回归发现客户端最低 15 秒退避覆盖较短 Retry-After，已修正并补 2 秒恢复测试；陪伴音频加入后，将原后台拒播模拟明确限定为主音频元素，避免测试故障被陪伴音频提前消费。
  生产仅更新 backend/app.py、backend/music_sources.py、backend/static/app.js、新增 backend/static/programme-preload.js、musiclib/proxy_server.py 和 musiclib/quota.py；在无活动播放连接时更新并重启主服务与曲库代理，TTS 未重启，配置、歌单、数据和额度数据库未变。完整恢复材料 `/opt/tingjian-backups/prefetch-20261018T065256Z/` 保存原有 5 个文件，复制回对应路径并重启 tingjian-musiclib/tingjian 可恢复旧行为，新增 JS 可保留但旧入口不引用；候选公平性补丁的单独备份为 `/opt/tingjian-backups/prefetch-candidates-20261018T065805Z/`。三服务 active、健康检查与公网脚本哈希一致。最终真实 `prefetch:true` 节目请求（prefetch-final-canary-20261018）HTTP 200、约 42.4 秒，6 首歌曲与 6 段口播共 12 个音频 Range 均为 206 且音频头有效，剩余额度 12；上游 2 个候选未验证可播被跳过，LLM 仍按既有故障降级为模板文案，不将该结果记录为模型成功。歌曲不预下载；已打开页面需刷新使用新脚本。未执行 commit/push。

- 2026-10-18：修复歌词普通失败和超时不自动恢复的问题。原网页仅在 429 后续取；现在网络错误、18 秒超时、无效 JSON/数据及 HTTP 408/425/5xx 按 10/20/40/60 秒退避重试，遵守服务端更长的 Retry-After；429 继续沿用完整限流等待。成功即停止，200 空歌词与其他 4xx 保留手动重试而不循环请求。自动恢复期间不接受重复点击绕过冷却；切歌、暂停、停止取消请求与计时，旧响应不能覆盖新歌，同歌暂停恢复保留原绝对截止时间。仅变更前端歌词模块，不改接口、配置、歌曲或额度数据库。
  验证：199 项 Python、21 项 Node 测试通过，JS 语法、Python 编译、git diff --check 通过；浏览器模拟连续 502、网络中断、无效响应、408、18 秒超时、640 秒限流、137 秒服务端等待、连续重试点击、暂停恢复、切歌旧响应、停止、200 空歌词和 404/451 手动恢复全部通过，无 page error；原完整播放连续性回归通过。线上只更新 backend/static/lyrics-data.js 和 lyrics.js，无需重启，三服务 active；公网两文件 HTTP 200/no-cache 且 SHA-256 与本地一致。使用线上真实歌词脚本与受控故障响应复验上述恢复场景通过，此项不代表真实上游故障的现场复现。备份 /opt/tingjian-backups/lyrics-retry-20261018T073907Z/ 保存原有两文件，复制回对应静态路径即可恢复；已打开的页面需刷新。未执行 commit/push。
