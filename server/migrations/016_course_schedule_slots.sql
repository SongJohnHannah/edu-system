-- Existing occurrences and their records belong to the first weekly time slot.
ALTER TABLE course_schedule_versions
  ADD COLUMN schedule_slot TINYINT UNSIGNED NOT NULL DEFAULT 1,
  DROP INDEX uq_schedule_version,
  ADD UNIQUE INDEX uq_schedule_version (course_id, schedule_slot, effective_week_start);

ALTER TABLE course_occurrence_changes
  ADD COLUMN schedule_slot TINYINT UNSIGNED NOT NULL DEFAULT 1,
  DROP INDEX uq_occurrence_change,
  ADD UNIQUE INDEX uq_occurrence_change (course_id, schedule_slot, original_date);

ALTER TABLE attendance
  ADD COLUMN schedule_slot TINYINT UNSIGNED NOT NULL DEFAULT 1;

ALTER TABLE course_substitutions
  ADD COLUMN schedule_slot TINYINT UNSIGNED NOT NULL DEFAULT 1;

ALTER TABLE trial_bookings
  ADD COLUMN schedule_slot TINYINT UNSIGNED NOT NULL DEFAULT 1;
