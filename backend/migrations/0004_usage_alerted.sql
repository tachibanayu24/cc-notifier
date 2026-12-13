-- 枠ごとの、通知済みのしきい値（JSON）。同じ枠で通知を繰り返さないために持つ
ALTER TABLE usage ADD COLUMN alerted TEXT NOT NULL DEFAULT '{}';
