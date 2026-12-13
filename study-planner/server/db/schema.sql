-- Study planner schema (spec 6.1). Idempotent: safe to run repeatedly.
-- Dates are DATE columns; queries MUST cast with ::text so the driver returns YYYY-MM-DD strings.
-- Multi-profile: student_profile is the profiles table; every other table is scoped by profile_id.
-- NOTE: scripts split this file on ';', so keep every statement free of embedded semicolons (no DO $$ blocks).

CREATE TABLE IF NOT EXISTS student_profile (
  id SERIAL PRIMARY KEY,
  name VARCHAR(64) NOT NULL,
  school_year VARCHAR(32) NOT NULL DEFAULT '',
  locale VARCHAR(2) NOT NULL DEFAULT 'en' CHECK (locale IN ('en', 'nl')),
  subjects TEXT[] NOT NULL DEFAULT '{}',
  notes TEXT NOT NULL DEFAULT '',
  default_slots JSONB NOT NULL DEFAULT '{}'::jsonb,
  pin_hash TEXT,
  failed_attempts INT NOT NULL DEFAULT 0,
  locked_until TIMESTAMP
);

ALTER TABLE student_profile ADD COLUMN IF NOT EXISTS default_slots JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE student_profile ADD COLUMN IF NOT EXISTS pin_hash TEXT;
ALTER TABLE student_profile ADD COLUMN IF NOT EXISTS failed_attempts INT NOT NULL DEFAULT 0;
ALTER TABLE student_profile ADD COLUMN IF NOT EXISTS locked_until TIMESTAMP;

-- Legacy single-profile DBs had CHECK (id = 1) and no id default.
ALTER TABLE student_profile DROP CONSTRAINT IF EXISTS student_profile_id_check;
CREATE SEQUENCE IF NOT EXISTS student_profile_id_seq;
SELECT setval('student_profile_id_seq', GREATEST((SELECT COALESCE(MAX(id), 0) FROM student_profile), (SELECT last_value FROM student_profile_id_seq), 1));
ALTER TABLE student_profile ALTER COLUMN id SET DEFAULT nextval('student_profile_id_seq');

CREATE TABLE IF NOT EXISTS calendar_days (
  profile_id INT NOT NULL REFERENCES student_profile(id) ON DELETE CASCADE,
  date DATE NOT NULL,
  day_type VARCHAR(16) NOT NULL CHECK (day_type IN ('school', 'weekend', 'vacation')),
  max_slots INT NOT NULL DEFAULT 3 CHECK (max_slots BETWEEN 0 AND 20)
);

CREATE TABLE IF NOT EXISTS exams (
  id SERIAL PRIMARY KEY,
  profile_id INT NOT NULL REFERENCES student_profile(id) ON DELETE CASCADE,
  subject VARCHAR(64) NOT NULL,
  title VARCHAR(128) NOT NULL,
  exam_date DATE NOT NULL,
  color VARCHAR(16) NOT NULL
);

-- exam_id is ON DELETE SET NULL: the exam route deletes the unfinished items itself and keeps
-- finished ones (history/streak) with exam_id NULL.
CREATE TABLE IF NOT EXISTS study_items (
  id SERIAL PRIMARY KEY,
  profile_id INT NOT NULL REFERENCES student_profile(id) ON DELETE CASCADE,
  scheduled_date DATE NOT NULL,
  subject VARCHAR(64) NOT NULL,
  category VARCHAR(20) NOT NULL CHECK (category IN ('homework', 'next_day_prep', 'exam_prep')),
  topic_or_section VARCHAR(200) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'spillover')),
  exam_id INT REFERENCES exams(id) ON DELETE SET NULL,
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS student_memories (
  id SERIAL PRIMARY KEY,
  profile_id INT NOT NULL REFERENCES student_profile(id) ON DELETE CASCADE,
  category VARCHAR(24) NOT NULL CHECK (category IN ('preference', 'strength', 'difficulty', 'like', 'dislike', 'schedule')),
  content VARCHAR(240) NOT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

ALTER TABLE study_items ADD COLUMN IF NOT EXISTS notes TEXT NOT NULL DEFAULT '';
-- Estimated study minutes per item (workload-aware exam planning). Range 15..240.
ALTER TABLE study_items ADD COLUMN IF NOT EXISTS est_minutes INT NOT NULL DEFAULT 40 CHECK (est_minutes BETWEEN 15 AND 240);

-- Legacy data (pre multi-profile) belongs to profile 1. The default only exists while adding the column.
ALTER TABLE calendar_days ADD COLUMN IF NOT EXISTS profile_id INT NOT NULL DEFAULT 1 REFERENCES student_profile(id) ON DELETE CASCADE;
ALTER TABLE exams ADD COLUMN IF NOT EXISTS profile_id INT NOT NULL DEFAULT 1 REFERENCES student_profile(id) ON DELETE CASCADE;
ALTER TABLE study_items ADD COLUMN IF NOT EXISTS profile_id INT NOT NULL DEFAULT 1 REFERENCES student_profile(id) ON DELETE CASCADE;
ALTER TABLE student_memories ADD COLUMN IF NOT EXISTS profile_id INT NOT NULL DEFAULT 1 REFERENCES student_profile(id) ON DELETE CASCADE;
ALTER TABLE calendar_days ALTER COLUMN profile_id DROP DEFAULT;
ALTER TABLE exams ALTER COLUMN profile_id DROP DEFAULT;
ALTER TABLE study_items ALTER COLUMN profile_id DROP DEFAULT;
ALTER TABLE student_memories ALTER COLUMN profile_id DROP DEFAULT;

-- calendar_days: PRIMARY KEY (date) -> (profile_id, date). Dropping and re-adding is idempotent.
ALTER TABLE calendar_days DROP CONSTRAINT IF EXISTS calendar_days_pkey;
ALTER TABLE calendar_days ADD CONSTRAINT calendar_days_pkey PRIMARY KEY (profile_id, date);

CREATE INDEX IF NOT EXISTS idx_study_items_scheduled_date ON study_items (scheduled_date);
CREATE INDEX IF NOT EXISTS idx_study_items_exam_id ON study_items (exam_id);
CREATE INDEX IF NOT EXISTS idx_study_items_profile_id ON study_items (profile_id, scheduled_date);
CREATE INDEX IF NOT EXISTS idx_exams_profile_id ON exams (profile_id);
CREATE INDEX IF NOT EXISTS idx_student_memories_profile_id ON student_memories (profile_id);

-- Developer-only server error log (no user text, names, notes or PINs). No FK on profile_id so logs survive profile deletion.
CREATE TABLE IF NOT EXISTS app_errors (
  id BIGSERIAL PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  source VARCHAR(32) NOT NULL,
  route VARCHAR(128),
  method VARCHAR(8),
  status INT,
  code VARCHAR(64),
  message VARCHAR(500),
  detail JSONB,
  profile_id INT
);

CREATE INDEX IF NOT EXISTS idx_app_errors_created_at ON app_errors (created_at DESC);

-- Developer-only log of non-technical agent problems (Levi misunderstood, could not help, student frustrated, proposal rejected). No profile id. Messages are stored with student/profile names redacted.
CREATE TABLE IF NOT EXISTS agent_issues (
  id BIGSERIAL PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  source VARCHAR(16) NOT NULL,
  category VARCHAR(32) NOT NULL CHECK (category IN ('could_not_help', 'misunderstood', 'student_frustrated', 'student_confused', 'wrong_or_bad_plan', 'out_of_scope', 'repeated_request', 'proposal_rejected', 'other')),
  severity SMALLINT NOT NULL DEFAULT 1 CHECK (severity BETWEEN 1 AND 3),
  summary VARCHAR(300),
  intent VARCHAR(32),
  tools TEXT[],
  prompt_version VARCHAR(32),
  locale VARCHAR(2),
  detail JSONB,
  student_message TEXT,
  levi_reply TEXT
);

ALTER TABLE agent_issues ADD COLUMN IF NOT EXISTS student_message TEXT;
ALTER TABLE agent_issues ADD COLUMN IF NOT EXISTS levi_reply TEXT;

CREATE INDEX IF NOT EXISTS idx_agent_issues_created_at ON agent_issues (created_at DESC);
