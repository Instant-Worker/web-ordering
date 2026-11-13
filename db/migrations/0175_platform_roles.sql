-- Fixed platform roles for Servana Admin (ADR-114, ADM-07). Until now any platform admin passed every
-- check. A role narrows that: owner (everything, approves rates), admin (merchants, people, settings),
-- finance (rates, invoices, payments), support (opens merchants, resets accounts, sees no money).
-- Roles are fixed, not user-made; the permission map lives in src/server/auth/platform-roles.ts.
ALTER TABLE users ADD COLUMN platform_role text CHECK (platform_role IN ('owner', 'admin', 'finance', 'support'));
ALTER TABLE platform_admin_invites ADD COLUMN platform_role text NOT NULL DEFAULT 'admin' CHECK (platform_role IN ('owner', 'admin', 'finance', 'support'));

-- Every existing platform admin becomes `admin`. The owner is set once by hand
-- (npm run admin:create-user -- --email ... --name ... --platform-role owner), so no email is guessed here.
UPDATE users SET platform_role = 'admin' WHERE is_platform_admin;

-- A role only makes sense on a platform admin; code reads a platform admin with no role as `admin`.
ALTER TABLE users ADD CONSTRAINT users_platform_role_needs_admin CHECK (platform_role IS NULL OR is_platform_admin);
