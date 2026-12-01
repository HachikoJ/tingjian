"""Process-safe, persistent rolling budget for the shared GD Studio API."""
import math
import os
from pathlib import Path
import sqlite3
import time


class RollingQuota:
    def __init__(self, path, limit=45, window=300):
        self.path = Path(path)
        self.limit = limit
        self.window = window

    def _connect(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        connection = sqlite3.connect(self.path, timeout=5, isolation_level=None)
        try:
            connection.execute("CREATE TABLE IF NOT EXISTS requests (at REAL NOT NULL)")
            connection.execute("CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value REAL NOT NULL)")
        except sqlite3.Error:
            connection.close()
            raise
        return connection

    def inspect(self, reserve=False, cooldown=0, reserve_limit=0):
        connection = self._connect()
        try:
            connection.execute("BEGIN IMMEDIATE")
            state = dict(connection.execute("SELECT key, value FROM state"))
            # A backwards wall-clock adjustment must not grant fresh quota.
            now = max(time.time(), state.get("last_seen", 0))
            connection.execute("INSERT OR REPLACE INTO state VALUES ('last_seen', ?)", (now,))
            connection.execute("DELETE FROM requests WHERE at <= ?", (now - self.window,))
            blocked = max(state.get("blocked_until", 0), now + cooldown if cooldown else 0)
            if cooldown:
                connection.execute("INSERT OR REPLACE INTO state VALUES ('blocked_until', ?)", (blocked,))
            count = connection.execute("SELECT COUNT(*) FROM requests").fetchone()[0]
            # Keep a protected slice of the rolling budget for a higher-priority
            # request class (currently first-song lyrics).  The limit is only
            # meaningful when the configured budget is larger than the reserve;
            # this keeps tiny test/development budgets usable.
            reserve_limit = max(0, min(int(reserve_limit or 0), max(0, self.limit - 1)))
            admission_limit = self.limit - reserve_limit
            # Foreground traffic may already have consumed the protected slice.
            # Wait until enough entries expire to admit this request class,
            # rather than repeatedly retrying after only the oldest entry.
            release_at = 0
            if count >= admission_limit:
                release_at = connection.execute(
                    "SELECT at FROM requests ORDER BY at LIMIT 1 OFFSET ?",
                    (count - admission_limit,),
                ).fetchone()[0] + self.window
            wait = max(0, blocked - now,
                       release_at - now)
            allowed = wait <= 0
            if reserve and allowed:
                connection.execute("INSERT INTO requests VALUES (?)", (now,))
                count += 1
            connection.commit()
            return {"status": "ready" if allowed else "limited",
                    "retry_after": math.ceil(wait), "remaining": max(0, self.limit - count)}
        finally:
            connection.close()


def default_quota_path():
    return os.environ.get("GD_QUOTA_DB") or str(
        Path(os.environ.get("STATE_DIRECTORY", "data").split(":")[0]) / "gd-quota.sqlite3")
