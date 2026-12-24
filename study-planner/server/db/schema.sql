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
  vocab_languages TEXT[] NOT NULL DEFAULT '{}',
  notes TEXT NOT NULL DEFAULT '',
  settings JSONB NOT NULL DEFAULT '{}'::jsonb,
  pin_hash TEXT,
  failed_attempts INT NOT NULL DEFAULT 0,
  locked_until TIMESTAMP
);

ALTER TABLE student_profile ADD COLUMN IF NOT EXISTS vocab_languages TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE student_profile ADD COLUMN IF NOT EXISTS settings JSONB NOT NULL DEFAULT '{}'::jsonb;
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
  day_type VARCHAR(16) NOT NULL CHECK (day_type IN ('school', 'weekend', 'vacation', 'rest')),
  session VARCHAR(16) NOT NULL DEFAULT 'normal' CHECK (session IN ('normal', 'extended', 'max')),
  remark VARCHAR(120) NOT NULL DEFAULT '',
  PRIMARY KEY (profile_id, date)
);

ALTER TABLE calendar_days ADD COLUMN IF NOT EXISTS session VARCHAR(16) NOT NULL DEFAULT 'normal';
ALTER TABLE calendar_days ADD COLUMN IF NOT EXISTS remark VARCHAR(120) NOT NULL DEFAULT '';
ALTER TABLE calendar_days DROP CONSTRAINT IF EXISTS calendar_days_day_type_check;
ALTER TABLE calendar_days ADD CONSTRAINT calendar_days_day_type_check CHECK (day_type IN ('school', 'weekend', 'vacation', 'rest'));
ALTER TABLE calendar_days DROP CONSTRAINT IF EXISTS calendar_days_session_check;
ALTER TABLE calendar_days ADD CONSTRAINT calendar_days_session_check CHECK (session IN ('normal', 'extended', 'max'));
ALTER TABLE calendar_days DROP COLUMN IF EXISTS max_slots;

CREATE TABLE IF NOT EXISTS exams (
  id SERIAL PRIMARY KEY,
  profile_id INT NOT NULL REFERENCES student_profile(id) ON DELETE CASCADE,
  subject VARCHAR(64) NOT NULL,
  title VARCHAR(128) NOT NULL,
  exam_date DATE NOT NULL,
  color VARCHAR(16) NOT NULL
);

-- exam_id is ON DELETE SET NULL: deleting an exam removes unfinished tasks and keeps finished ones as history.
CREATE TABLE IF NOT EXISTS study_items (
  id SERIAL PRIMARY KEY,
  profile_id INT NOT NULL REFERENCES student_profile(id) ON DELETE CASCADE,
  scheduled_date DATE NOT NULL,
  subject VARCHAR(64) NOT NULL,
  kind VARCHAR(20) NOT NULL CHECK (kind IN ('homework', 'vocab', 'exam_prep', 'revision')),
  language VARCHAR(64),
  topic_or_section VARCHAR(200) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'spillover')),
  exam_id INT REFERENCES exams(id) ON DELETE SET NULL,
  description TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  est_minutes INT NOT NULL DEFAULT 40 CHECK (est_minutes BETWEEN 10 AND 240),
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS student_memories (
  id SERIAL PRIMARY KEY,
  profile_id INT NOT NULL REFERENCES student_profile(id) ON DELETE CASCADE,
  category VARCHAR(24) NOT NULL CHECK (category IN ('preference', 'strength', 'difficulty', 'like', 'dislike', 'schedule')),
  content VARCHAR(240) NOT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

ALTER TABLE study_items ADD COLUMN IF NOT EXISTS kind VARCHAR(20) NOT NULL DEFAULT 'exam_prep';
ALTER TABLE study_items ADD COLUMN IF NOT EXISTS language VARCHAR(64);
ALTER TABLE study_items ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '';
ALTER TABLE study_items ADD COLUMN IF NOT EXISTS notes TEXT NOT NULL DEFAULT '';
ALTER TABLE study_items ADD COLUMN IF NOT EXISTS est_minutes INT NOT NULL DEFAULT 40 CHECK (est_minutes BETWEEN 10 AND 240);
ALTER TABLE study_items DROP CONSTRAINT IF EXISTS study_items_kind_check;
ALTER TABLE study_items ADD CONSTRAINT study_items_kind_check CHECK (kind IN ('homework', 'vocab', 'exam_prep', 'revision'));
-- Vocab takes 10 minutes, so an item may be as short as 10.
ALTER TABLE study_items DROP CONSTRAINT IF EXISTS study_items_est_minutes_check;
ALTER TABLE study_items ADD CONSTRAINT study_items_est_minutes_check CHECK (est_minutes BETWEEN 10 AND 240);
ALTER TABLE study_items DROP COLUMN IF EXISTS pinned;
ALTER TABLE study_items DROP COLUMN IF EXISTS category;
ALTER TABLE student_profile DROP COLUMN IF EXISTS default_slots;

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

-- Agent harness (packages/agent-harness): chat sessions and their turns. Deleted with the profile.
CREATE TABLE IF NOT EXISTS agent_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id INT NOT NULL REFERENCES student_profile(id) ON DELETE CASCADE,
  state JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS agent_turns (
  session_id UUID NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
  turn_index INT NOT NULL,
  user_text TEXT NOT NULL,
  reply TEXT NOT NULL,
  contents JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (session_id, turn_index)
);

ALTER TABLE agent_turns ADD COLUMN IF NOT EXISTS tool_results JSONB NOT NULL DEFAULT '{}'::jsonb;

-- What the AI used and cost: one row per question or button press. No text. No FK, so the costs stay when a profile is deleted.
CREATE TABLE IF NOT EXISTS ai_usage (
  id BIGSERIAL PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  feature VARCHAR(32) NOT NULL,
  profile_id INT,
  model VARCHAR(64) NOT NULL,
  requests INT NOT NULL,
  failed INT NOT NULL DEFAULT 0,
  input_tokens INT NOT NULL DEFAULT 0,
  cached_tokens INT NOT NULL DEFAULT 0,
  output_tokens INT NOT NULL DEFAULT 0,
  cost NUMERIC(12, 6) NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_ai_usage_created_at ON ai_usage (created_at DESC);

-- App-wide switches, e.g. agent_debug (npm run agent:debug -- on|off).
CREATE TABLE IF NOT EXISTS app_config (
  key VARCHAR(64) PRIMARY KEY,
  value JSONB NOT NULL
);

INSERT INTO app_config (key, value) VALUES ('agent_debug', 'false'::jsonb) ON CONFLICT (key) DO NOTHING;

-- Only written while agent_debug is on. Deleted together with its chat.
CREATE TABLE IF NOT EXISTS agent_debug_logs (
  id BIGSERIAL PRIMARY KEY,
  session_id UUID NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
  turn_index INT NOT NULL,
  step INT NOT NULL,
  kind VARCHAR(16) NOT NULL,
  data JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_agent_debug_logs_session ON agent_debug_logs (session_id, turn_index);

-- Activities that make a day lighter for studying: weekly (weekday, 0 = Sunday) or on one date.
CREATE TABLE IF NOT EXISTS commitments (
  id SERIAL PRIMARY KEY,
  profile_id INT NOT NULL REFERENCES student_profile(id) ON DELETE CASCADE,
  name VARCHAR(64) NOT NULL,
  minutes INT NOT NULL CHECK (minutes BETWEEN 15 AND 720),
  weekday INT CHECK (weekday BETWEEN 0 AND 6),
  date DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK ((weekday IS NULL) <> (date IS NULL))
);

CREATE INDEX IF NOT EXISTS idx_commitments_profile ON commitments (profile_id);

-- Topics, exam scope and agenda rules (spec 6.1.1, additive first pass).
CREATE TABLE IF NOT EXISTS topics (
  id SERIAL PRIMARY KEY,
  profile_id INT NOT NULL REFERENCES student_profile(id) ON DELETE CASCADE,
  subject VARCHAR(64) NOT NULL,
  name VARCHAR(200) NOT NULL,
  study_note TEXT NOT NULL DEFAULT ''
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_topics_unique ON topics (profile_id, lower(subject), lower(name));

CREATE TABLE IF NOT EXISTS exam_topics (
  exam_id INT NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  topic_id INT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  PRIMARY KEY (exam_id, topic_id)
);

CREATE TABLE IF NOT EXISTS agenda_rules (
  id SERIAL PRIMARY KEY,
  profile_id INT NOT NULL REFERENCES student_profile(id) ON DELETE CASCADE,
  action VARCHAR(8) NOT NULL CHECK (action IN ('never', 'avoid', 'prefer')),
  condition VARCHAR(500) NOT NULL,
  remark VARCHAR(240) NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_agenda_rules_profile ON agenda_rules (profile_id);

ALTER TABLE study_items ADD COLUMN IF NOT EXISTS topic_id INT REFERENCES topics(id) ON DELETE SET NULL;

-- Backfill (idempotent). Keep in step with syncTopicQueries in server/utils/mutations.ts.
-- A revision task has no topic, its note is its own. Old ones take a copy of the note they shared.
UPDATE study_items s SET topic_id = NULL, notes = CASE WHEN btrim(t.study_note) <> '' THEN t.study_note ELSE s.notes END
FROM topics t
WHERE s.kind = 'revision' AND t.id = s.topic_id;

INSERT INTO topics (profile_id, subject, name)
SELECT DISTINCT ON (s.profile_id, lower(s.subject), lower(s.topic_or_section)) s.profile_id, s.subject, s.topic_or_section
FROM study_items s
WHERE s.kind <> 'revision' AND NOT EXISTS (
  SELECT 1 FROM topics t
  WHERE t.profile_id = s.profile_id AND lower(t.subject) = lower(s.subject) AND lower(t.name) = lower(s.topic_or_section)
)
ORDER BY s.profile_id, lower(s.subject), lower(s.topic_or_section), s.id
ON CONFLICT DO NOTHING;

UPDATE study_items s SET topic_id = t.id
FROM topics t
WHERE t.profile_id = s.profile_id AND lower(t.subject) = lower(s.subject) AND lower(t.name) = lower(s.topic_or_section)
  AND s.kind <> 'revision' AND s.topic_id IS DISTINCT FROM t.id;

INSERT INTO exam_topics (exam_id, topic_id)
SELECT DISTINCT s.exam_id, s.topic_id
FROM study_items s
WHERE s.exam_id IS NOT NULL AND s.topic_id IS NOT NULL
ON CONFLICT DO NOTHING;
