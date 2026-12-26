-- 旧点名仍按实际课次合并统计。另计的授课以首次点名记录 ID 标识。
ALTER TABLE attendance
  ADD COLUMN teacher_session_id VARCHAR(32) NULL;
