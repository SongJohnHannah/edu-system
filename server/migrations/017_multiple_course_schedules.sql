CREATE TABLE course_additional_schedules (
  course_id VARCHAR(32) NOT NULL,
  id INT UNSIGNED NOT NULL,
  effective_week_start DATE NOT NULL,
  weekday TINYINT NOT NULL,
  start_time VARCHAR(10) NOT NULL,
  end_time VARCHAR(10) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  cancelled_at DATETIME NULL,
  PRIMARY KEY (course_id, id)
);

-- Carry over the first version of each existing additional time. Later versions stay in the schedule history.
INSERT INTO course_additional_schedules (course_id, id, effective_week_start, weekday, start_time, end_time, created_at)
SELECT v.course_id, v.schedule_slot, v.effective_week_start, v.weekday, v.start_time, v.end_time, COALESCE(v.created_at, CURRENT_TIMESTAMP)
FROM course_schedule_versions v JOIN (
  SELECT course_id, schedule_slot, MIN(effective_week_start) AS first_week
  FROM course_schedule_versions WHERE schedule_slot > 1 GROUP BY course_id, schedule_slot
) baseline ON baseline.course_id = v.course_id AND baseline.schedule_slot = v.schedule_slot AND baseline.first_week = v.effective_week_start;

-- The original timetable uses 1. Other values refer to an additional schedule for the same course.
ALTER TABLE course_schedule_versions
  CHANGE COLUMN schedule_slot additional_schedule_id INT UNSIGNED NOT NULL DEFAULT 1;

ALTER TABLE course_occurrence_changes
  CHANGE COLUMN schedule_slot additional_schedule_id INT UNSIGNED NOT NULL DEFAULT 1;

ALTER TABLE attendance
  CHANGE COLUMN schedule_slot additional_schedule_id INT UNSIGNED NOT NULL DEFAULT 1;

ALTER TABLE course_substitutions
  CHANGE COLUMN schedule_slot additional_schedule_id INT UNSIGNED NOT NULL DEFAULT 1;

ALTER TABLE trial_bookings
  CHANGE COLUMN schedule_slot additional_schedule_id INT UNSIGNED NOT NULL DEFAULT 1;
