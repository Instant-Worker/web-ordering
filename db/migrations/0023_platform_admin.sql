-- Servana platform admin console (ADR-033): support access to every merchant and store, a platform
-- audit log, invite links for new platform admins, and password reset links issued by a platform admin.

-- A platform admin who opens a merchant works through a support membership in that merchant. Changes
-- they make are then attributed like any staff member's (settings_audit_log.changed_by), and they can
-- sign in to Servana Counter at any store. The membership uses the merchant's one platform role, which
-- staff never see, give or edit. Permissions come from users.is_platform_admin, not from the role, so
-- the role carries no role_permissions rows and a revoked platform admin loses the access at once.
ALTER TABLE roles ADD COLUMN is_platform boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX roles_one_platform_role ON roles (merchant_id) WHERE is_platform;

ALTER TABLE memberships ADD COLUMN is_platform_support boolean NOT NULL DEFAULT false;
CREATE INDEX memberships_platform_support ON memberships (user_id) WHERE is_platform_support;

-- Why a merchant was suspended or closed, shown to platform admins.
ALTER TABLE merchants ADD COLUMN status_reason text CHECK (status_reason IS NULL OR length(status_reason) BETWEEN 1 AND 300);
ALTER TABLE merchants ADD COLUMN status_changed_at timestamptz;
CREATE INDEX merchants_status ON merchants (status) WHERE deleted_at IS NULL;

-- Everything a platform admin does across merchants. Changes inside one merchant's settings are also
-- written to that merchant's settings_audit_log through the support membership.
CREATE TABLE platform_audit_log (
  id             bigserial PRIMARY KEY,
  -- Null when the change came from a script (npm run admin:create-user) rather than a signed-in person.
  actor_user_id  uuid REFERENCES users(id),
  action         text NOT NULL CHECK (action ~ '^[a-z_]{1,60}$'),
  merchant_id    uuid REFERENCES merchants(id),
  store_id       uuid REFERENCES stores(id),
  target_user_id uuid REFERENCES users(id),
  detail         jsonb,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX platform_audit_log_time ON platform_audit_log (created_at DESC);
CREATE INDEX platform_audit_log_merchant ON platform_audit_log (merchant_id, created_at DESC) WHERE merchant_id IS NOT NULL;
CREATE INDEX platform_audit_log_target ON platform_audit_log (target_user_id, created_at DESC) WHERE target_user_id IS NOT NULL;

-- A link that makes its receiver a platform admin, shared by hand like staff invites (ADR-024).
CREATE TABLE platform_admin_invites (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email       text NOT NULL CHECK (email = lower(email) AND length(email) BETWEEN 3 AND 320),
  full_name   text CHECK (full_name IS NULL OR length(full_name) BETWEEN 1 AND 120),
  token_hash  text NOT NULL UNIQUE,
  invited_by  uuid NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  accepted_at timestamptz,
  accepted_by uuid REFERENCES users(id),
  revoked_at  timestamptz
);
CREATE UNIQUE INDEX platform_admin_invites_open_email ON platform_admin_invites (email) WHERE accepted_at IS NULL AND revoked_at IS NULL;

-- A one-time link to set a new password, made by a platform admin for someone locked out. Only the
-- SHA-256 of the token is kept. Using it signs the person out everywhere.
CREATE TABLE password_reset_links (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id),
  token_hash  text NOT NULL UNIQUE,
  created_by  uuid NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  revoked_at  timestamptz
);
CREATE UNIQUE INDEX password_reset_links_open ON password_reset_links (user_id) WHERE used_at IS NULL AND revoked_at IS NULL;
