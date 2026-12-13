-- 契約ごとの利用枠。全体で 1 行だけ持ち、届いた内容で置き換える
CREATE TABLE usage (
  id         INTEGER PRIMARY KEY CHECK(id = 1),
  accounts   TEXT NOT NULL,     -- 契約の配列（JSON）
  updated_at INTEGER NOT NULL   -- 内容が変わった時刻（ミリ秒）
);
