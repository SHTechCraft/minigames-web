CREATE SCHEMA IF NOT EXISTS identity;

CREATE TABLE IF NOT EXISTS identity.accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS identity.links (
  account_id uuid NOT NULL REFERENCES identity.accounts(id) ON DELETE CASCADE,
  provider text NOT NULL,
  subject text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, subject),
  UNIQUE (account_id, provider)
);

-- Retain legacy QQ rows for account recovery, but reject new QQ links.
ALTER TABLE identity.links DROP CONSTRAINT IF EXISTS links_provider_check;
ALTER TABLE identity.links ADD CONSTRAINT links_provider_check
  CHECK (provider IN ('mua', 'github', 'pocketid')) NOT VALID;

ALTER TABLE identity.links ADD COLUMN IF NOT EXISTS nickname text;
ALTER TABLE identity.links DROP CONSTRAINT IF EXISTS links_nickname_check;
ALTER TABLE identity.links ADD CONSTRAINT links_nickname_check CHECK (
  nickname IS NULL OR (char_length(nickname) BETWEEN 1 AND 64 AND nickname !~ '[[:cntrl:]]')
);

CREATE TABLE IF NOT EXISTS identity.permission_grants (
  mua_provider text NOT NULL DEFAULT 'mua' CHECK (mua_provider = 'mua'),
  mua_subject text NOT NULL,
  permission text NOT NULL CHECK (permission IN ('admin.view', 'admin.server', 'admin.superadmin')),
  granted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (mua_subject, permission),
  FOREIGN KEY (mua_provider, mua_subject) REFERENCES identity.links(provider, subject) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS identity.players (
  account_id uuid PRIMARY KEY REFERENCES identity.accounts(id) ON DELETE CASCADE,
  uuid uuid UNIQUE,
  name text NOT NULL CHECK (name ~ '^[A-Za-z0-9_]{1,16}$'),
  bound_at timestamptz NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='identity' AND table_name='players' AND column_name='uuid' AND is_nullable='NO'
  ) THEN
    ALTER TABLE identity.players DROP CONSTRAINT players_pkey, DROP CONSTRAINT players_account_id_key,
      ALTER COLUMN uuid DROP NOT NULL, ADD PRIMARY KEY (account_id), ADD UNIQUE (uuid);
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS players_name_unique ON identity.players(lower(name));
