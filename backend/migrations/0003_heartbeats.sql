-- ハートビートを送ってくるマシン。届くたびに seen_at を書き直す
CREATE TABLE heartbeats (
  machine    TEXT PRIMARY KEY,
  seen_at    INTEGER NOT NULL,  -- 最後にハートビートが届いた時刻（ミリ秒）
  alerted_at INTEGER            -- 途絶えを最後に通知した時刻（ミリ秒）。ハートビートが届いているあいだは NULL
);
