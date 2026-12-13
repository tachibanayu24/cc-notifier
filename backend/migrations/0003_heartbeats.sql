-- 生存の知らせを送ってくるマシン。知らせのたびに seen_at を書き直す
CREATE TABLE heartbeats (
  machine    TEXT PRIMARY KEY,
  seen_at    INTEGER NOT NULL,  -- 最後に知らせが届いた時刻（ミリ秒）
  alerted_at INTEGER            -- 途絶えを最後に通知した時刻（ミリ秒）。知らせが届いているあいだは NULL
);
