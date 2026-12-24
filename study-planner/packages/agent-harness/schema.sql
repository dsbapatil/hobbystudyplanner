-- Tables for neonStore (agent-harness/neon). profile_id holds whose session it is: use the type of your own user id,
-- and add a foreign key to your users table if sessions should disappear with the user.
CREATE TABLE IF NOT EXISTS agent_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id TEXT NOT NULL,
  state JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_agent_sessions_profile ON agent_sessions (profile_id, updated_at);

CREATE TABLE IF NOT EXISTS agent_turns (
  session_id UUID NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
  turn_index INT NOT NULL,
  user_text TEXT NOT NULL,
  reply TEXT NOT NULL,
  contents JSONB NOT NULL,
  tool_results JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (session_id, turn_index)
);

-- Only written for messages sent with debug: true.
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
