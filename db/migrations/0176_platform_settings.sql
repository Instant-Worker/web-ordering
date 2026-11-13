-- Platform settings for Servana Admin (ADM-06, ADR-114). One row per setting that an admin changed; a setting with no
-- row uses its default from src/server/platform/settings.ts. Every change keeps a history row (who, from, to).
CREATE TABLE platform_settings (
  key        text        PRIMARY KEY,
  value      integer     NOT NULL,
  updated_by uuid        REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE platform_settings_history (
  id         bigserial   PRIMARY KEY,
  key        text        NOT NULL,
  old_value  integer,
  new_value  integer,
  changed_by uuid        REFERENCES users(id),
  changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX platform_settings_history_key ON platform_settings_history (key, changed_at DESC);
