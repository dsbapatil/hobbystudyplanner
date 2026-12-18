-- DESTRUCTIVE. Drops the OLD (pre-Phase-2) tables: study_items.date TEXT, calendar_days.max_items,
-- exams without title/color. Run only after the owner confirms, then run `npm run db:migrate`.
DROP TABLE IF EXISTS exam_topics;
DROP TABLE IF EXISTS agenda_rules;
DROP TABLE IF EXISTS study_items;
DROP TABLE IF EXISTS topics;
DROP TABLE IF EXISTS exams;
DROP TABLE IF EXISTS calendar_days;
DROP TABLE IF EXISTS student_memories;
DROP TABLE IF EXISTS student_profile CASCADE;
