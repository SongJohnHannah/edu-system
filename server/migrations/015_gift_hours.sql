ALTER TABLE students
  ADD COLUMN gift_total_hours DECIMAL(8,1) NOT NULL DEFAULT 0 AFTER used_hours,
  ADD COLUMN gift_used_hours DECIMAL(8,1) NOT NULL DEFAULT 0 AFTER gift_total_hours;

ALTER TABLE attendance
  ADD COLUMN gift_student_ids JSON NULL AFTER student_ids;

ALTER TABLE hour_records
  ADD COLUMN hours_type ENUM('normal','gift') NOT NULL DEFAULT 'normal' AFTER type;
