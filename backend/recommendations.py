"""Metadata-based candidate fusion; no audio models or persistent listener data."""
import random
import re
import unicodedata
from collections import Counter

import zhconv


def normalize(value):
    text = zhconv.convert(unicodedata.normalize("NFKC", str(value)), "zh-cn")
    return re.sub(r"\s+", " ", text).strip().casefold()


def title_key(value):
    return re.sub(r"\s+", "", normalize(value))


def artist_of(song):
    artist = song.get("artist")
    if isinstance(artist, str) and artist.strip():
        return normalize(artist)
    title = song.get("title", "")
    return normalize(title.split(" - ", 1)[0]) if " - " in title else ""


def track_key(song):
    title = song.get("title", "")
    artist = artist_of(song)
    parts = title.split(" - ", 1)
    name = parts[1] if len(parts) == 2 and normalize(parts[0]) == artist else title
    return (artist_of(song), title_key(name))


def select_songs(library, theme, exclude=(), signals=None, profile=None, count=8, rng=None):
    """Fuse factual channels, preserving exploration and hard dislike exclusions.

    Recent arrays are oldest-first. Only when unseen songs run out are older
    recent tracks allowed back in. Prefer fresh songs even if that requires
    repeating an artist; listener dislikes are never relaxed.
    """
    rng = rng or random.SystemRandom()
    signals = signals or {}
    personalize = signals.get("personalize") is True
    profile = profile or {}
    favorites = {title_key(x) for x in signals.get("favorites", [])} if personalize else set()
    disliked = {title_key(x) for x in signals.get("disliked", [])} if personalize else set()
    history = signals.get("history", []) if personalize else []
    recent = {title_key(title): i for i, title in enumerate([*history, *exclude])}
    seed = title_key(signals.get("seed", ""))
    unique, seen_titles, seen_rels = [], set(), set()
    for song in library:
        key = track_key(song)
        rel = song.get("rel", "")
        if not key[1] or not rel or key in seen_titles or rel in seen_rels:
            continue
        seen_titles.add(key)
        seen_rels.add(rel)
        unique.append(song)
    seed_artist = next((artist_of(song) for song in unique if title_key(song["title"]) == seed), "")
    if not seed_artist:
        named_artist = artist_of({"title": signals.get("seed", "")})
        seed_artist = next((artist_of(song) for song in unique
                            if named_artist and artist_of(song) == named_artist), "")
    favorite_artists = ({artist_of(song) for song in unique if title_key(song["title"]) in favorites}
                        | {artist_of({"title": title}) for title in signals.get("favorites", []) if personalize}) - {""}
    profile_artists = {normalize(x) for x in profile.get("artists", []) if isinstance(x, str)}
    recent_artists = {artist_of({"title": title}) for title in [*history, *exclude]} - {""}
    recent_artists.update(artist_of(song) for song in unique if title_key(song["title"]) in recent)
    familiar_artists = favorite_artists | profile_artists | recent_artists | {seed_artist}
    preference_artists = (favorite_artists | profile_artists | {seed_artist}) - {""}
    channels = {name: [] for name in ("seed_artist", "favorites", "theme", "favorite_artist", "profile_artist", "explore")}
    sources = {}
    eligible = []
    for song in unique:
        key = title_key(song["title"])
        if key in disliked or key == seed:
            continue
        eligible.append(song)
        artist = artist_of(song)
        labels = song.get("themes", [])
        labels = list(labels) if isinstance(labels, list) else []
        tags = song.get("tags", [])
        labels += tags if isinstance(tags, list) else []
        names = []
        if normalize(theme) in {normalize(x) for x in labels}:
            names.append("theme")
        if artist and artist == seed_artist:
            names.append("seed_artist")
        if key in favorites:
            names.append("favorites")
        if artist in favorite_artists:
            names.append("favorite_artist")
        if artist in profile_artists:
            names.append("profile_artist")
        # Exploration contributes works outside the explicit affinity channels.
        # A matching theme remains compatible with discovering an unfamiliar artist.
        if key not in favorites and artist not in preference_artists:
            names.append("explore")
        sources[track_key(song)] = names
        for name in names:
            channels[name].append(song)
    for candidates in channels.values():
        rng.shuffle(candidates)

    # Preserve each shuffled tie order while favoring artists outside recent
    # listening and preferences. A large artist discography gets no extra turn.
    channels["explore"].sort(key=lambda song: (
        not bool(song.get("discovery")), not bool(artist_of(song)),
        artist_of(song) in familiar_artists))

    target = min(max(1, count), len(eligible))
    fresh_count = sum(1 for song in eligible if title_key(song["title"]) not in recent)
    # A longer episode must not force a just-played song back into the queue
    # when a small catalog still has fresh tracks. Reuse older tracks only
    # after the fresh pool is completely exhausted.
    if fresh_count:
        target = min(target, fresh_count)
    selected, used, artist_counts, chosen_channels = [], set(), Counter(), Counter()
    recent_relaxed = 0
    artist_relaxed = False
    seed_recent = False

    def accept(song, channel, relax_artist=False):
        nonlocal artist_relaxed, recent_relaxed
        key, artist = track_key(song), artist_of(song)
        if key in used:
            return False
        # Prefer one track per artist; unknown artists are not one shared artist.
        if artist and artist_counts[artist] and not relax_artist:
            return False
        if artist and artist_counts[artist]:
            artist_relaxed = True
        reasons = {
            "theme": "曲库主题标签匹配", "seed_artist": "与所选歌曲来自同一歌手",
            "favorites": "来自你的收藏", "favorite_artist": "来自你收藏歌曲的歌手",
            "profile_artist": "匹配电台配置的歌手偏好", "explore": "从在线曲库探索",
        }
        factual_sources = [name for name in sources[key] if name != "explore" or name == channel]
        reason = reasons[channel]
        if song.get("discovery") is True:
            factual_sources.append("online_discovery")
            if channel == "explore":
                reason = "从在线检索发现的歌曲中探索"
        if title_key(song["title"]) in recent:
            recent_relaxed += 1
            reason += ("；为延伸所选歌手，回补较早听过的歌曲" if channel == "seed_artist" and not selected
                       else "；未播候选不足，回补较早听过的歌曲")
        result = dict(song)
        result["recommendation"] = {"sources": factual_sources, "reason": reason, "channel": channel}
        selected.append(result)
        used.add(key)
        artist_counts[artist] += 1
        chosen_channels[channel] += 1
        return True

    active = [name for name in channels if channels[name]]
    if channels["seed_artist"]:
        fresh_seed = [song for song in channels["seed_artist"] if title_key(song["title"]) not in recent]
        seed_song = fresh_seed[0] if fresh_seed else min(channels["seed_artist"], key=lambda song: recent[title_key(song["title"])])
        seed_recent = not bool(fresh_seed)
        accept(seed_song, "seed_artist")

    def fill(names, limit, relax_artist=False):
        while len(selected) < limit:
            changed = False
            for channel in names:
                for song in channels[channel]:
                    if title_key(song["title"]) not in recent and accept(song, channel, relax_artist):
                        changed = True
                        break
                if len(selected) == limit:
                    break
            if not changed:
                break

    # Give half the episode to exploration when fresh non-affinity candidates
    # exist. First retain room for theme/preference channels and the explicit seed.
    exploration_target = (target + 1) // 2
    guided = [name for name in active if name != "explore"]
    fill(guided, max(len(selected), target - exploration_target))
    fill(["explore"], min(target, len(selected) + exploration_target))
    fill(active, target)
    fill(active, target, relax_artist=True)
    # When all fresh tracks have been used, favor the least recently heard.
    older = sorted((song for song in eligible if title_key(song["title"]) in recent), key=lambda song: recent[title_key(song["title"])])
    for relax_artist in (False, True):
        for song in older:
            if len(selected) == target:
                break
            accept(song, sources[track_key(song)][0], relax_artist)

    # Separate repeated artists wherever possible without changing membership.
    ordered = []
    remaining = list(selected)
    while remaining:
        last = artist_of(ordered[-1]) if ordered else ""
        frequencies = Counter(artist_of(song) for song in remaining if artist_of(song))
        options = [i for i, song in enumerate(remaining) if not last or artist_of(song) != last]
        choice = max(options, key=lambda i: frequencies.get(artist_of(remaining[i]), 1)) if options else 0
        ordered.append(remaining.pop(choice))
    meta = {
        "strategy": "metadata_fusion_v2", "catalog_count": len(unique),
        "candidate_count": len(eligible), "count": len(ordered),
        "available_channels": active,
        "channels": list(chosen_channels), "channel_counts": dict(chosen_channels), "personalized": personalize,
        "recent_relaxed": bool(recent_relaxed), "recent_relaxed_count": recent_relaxed,
        "artist_limit_relaxed": artist_relaxed,
        "discovery_count": sum(song.get("discovery") is True for song in ordered),
        "exploration_target": exploration_target,
        "exploration_count": chosen_channels["explore"],
        "exploration_limited": chosen_channels["explore"] < exploration_target,
        "new_artist_count": len({artist_of(song) for song in ordered if artist_of(song)
                                 and artist_of(song) not in familiar_artists}),
        "theme_metadata_available": bool(channels["theme"]),
        "seed_artist_available": bool(channels["seed_artist"]),
    }
    notices = []
    if recent_relaxed:
        notices.append("为满足同歌手选择，已回补较早听过的歌曲" if seed_recent else "未播候选不足，已回补较早听过的歌曲")
    if artist_relaxed:
        notices.append("候选歌手有限，已适当放宽歌手去重")
    if seed and not seed_artist:
        notices.append("所选歌曲暂无可用歌手资料，已从曲库推荐")
    elif seed and not channels["seed_artist"]:
        notices.append("暂无这位歌手的其他可用歌曲，已从曲库推荐")
    meta["notice"] = "；".join(notices)
    return ordered, meta
