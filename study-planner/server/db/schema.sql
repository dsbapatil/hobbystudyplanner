-- Study planner schema (spec 6.1). Idempotent: safe to run repeatedly.
-- Dates are DATE columns; queries MUST cast with ::text so the driver returns YYYY-MM-DD strings.

CREATE TABLE IF NOT EXISTS calendar_days (
  date DATE PRIMARY KEY,
  day_type VARCHAR(16) NOT NULL CHECK (day_type IN ('school', 'weekend', 'vacation')),
  max_slots INT NOT NULL DEFAULT 3 CHECK (max_slots BETWEEN 0 AND 20)
);

CREATE TABLE IF NOT EXISTS exams (
  id SERIAL PRIMARY KEY,
  subject VARCHAR(64) NOT NULL,
  title VARCHAR(128) NOT NULL,
  exam_date DATE NOT NULL,
  color VARCHAR(16) NOT NULL
);

-- exam_id is ON DELETE SET NULL: the exam route deletes the unfinished items itself and keeps
-- finished ones (history/streak) with exam_id NULL.
CREATE TABLE IF NOT EXISTS study_items (
  id SERIAL PRIMARY KEY,
  scheduled_date DATE NOT NULL,
  subject VARCHAR(64) NOT NULL,
  category VARCHAR(20) NOT NULL CHECK (category IN ('homework', 'next_day_prep', 'exam_prep')),
  topic_or_section VARCHAR(200) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'spillover')),
  exam_id INT REFERENCES exams(id) ON DELETE SET NULL,
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

ALTER TABLE study_items ADD COLUMN IF NOT EXISTS notes TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_study_items_scheduled_date ON study_items (scheduled_date);
CREATE INDEX IF NOT EXISTS idx_study_items_exam_id ON study_items (exam_id);

CREATE TABLE IF NOT EXISTS student_profile (
  id INT PRIMARY KEY CHECK (id = 1),
  name VARCHAR(64) NOT NULL,
  school_year VARCHAR(32) NOT NULL DEFAULT '',
  locale VARCHAR(2) NOT NULL DEFAULT 'en' CHECK (locale IN ('en', 'nl')),
  subjects TEXT[] NOT NULL DEFAULT '{}',
  notes TEXT NOT NULL DEFAULT ''
);
