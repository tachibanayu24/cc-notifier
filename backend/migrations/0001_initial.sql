-- 通知を受け取る端末
CREATE TABLE devices (
  id            TEXT PRIMARY KEY,
  fcm_token     TEXT NOT NULL,
  name          TEXT,
  registered_at INTEGER NOT NULL
);

-- 動いているセッション。フックの出来事で更新し、終わったら行を消す
CREATE TABLE sessions (
  session_id TEXT PRIMARY KEY,
  machine    TEXT NOT NULL,
  workspace  TEXT,
  name       TEXT,
  cwd        TEXT NOT NULL,
  url        TEXT,
  state      TEXT NOT NULL CHECK(state IN ('working','waiting','idle')),
  since      INTEGER NOT NULL,  -- いまの状態になった時刻（ミリ秒）
  updated_at INTEGER NOT NULL   -- 最後に出来事が届いた時刻（ミリ秒）
);
