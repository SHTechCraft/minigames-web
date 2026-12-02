CREATE SCHEMA IF NOT EXISTS identity;

CREATE TABLE IF NOT EXISTS identity.accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS identity.links (
  account_id uuid NOT NULL REFERENCES identity.accounts(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('qq', 'github', 'pocketid')),
  subject text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, subject),
  UNIQUE (account_id, provider)
);

ALTER TABLE identity.links ADD COLUMN IF NOT EXISTS nickname text;
ALTER TABLE identity.links DROP CONSTRAINT IF EXISTS links_nickname_check;
ALTER TABLE identity.links ADD CONSTRAINT links_nickname_check CHECK (
  nickname IS NULL OR (char_length(nickname) BETWEEN 1 AND 64 AND nickname !~ '[[:cntrl:]]')
);

CREATE TABLE IF NOT EXISTS identity.players (
  uuid uuid PRIMARY KEY,
  account_id uuid NOT NULL UNIQUE REFERENCES identity.accounts(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (name ~ '^[A-Za-z0-9_]{1,16}$'),
  bound_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS identity.player_link_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES identity.accounts(id) ON DELETE CASCADE,
  uuid uuid NOT NULL,
  name text NOT NULL CHECK (name ~ '^[A-Za-z0-9_]{1,16}$'),
  qq_name text NOT NULL CHECK (char_length(qq_name) BETWEEN 1 AND 64),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'cancelled', 'expired', 'conflict')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '5 minutes'
);

CREATE UNIQUE INDEX IF NOT EXISTS player_link_requests_pending_account
  ON identity.player_link_requests(account_id) WHERE status='pending';
CREATE UNIQUE INDEX IF NOT EXISTS player_link_requests_pending_uuid
  ON identity.player_link_requests(uuid) WHERE status='pending';
CREATE INDEX IF NOT EXISTS player_link_requests_account_history ON identity.player_link_requests(account_id,created_at DESC,id DESC);
