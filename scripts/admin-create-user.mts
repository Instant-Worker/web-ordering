// Creates (or resets the password of) a web admin staff user and links it to a merchant.
//
//   ADMIN_PASSWORD='...' npm run admin:create-user -- --email a@b.id --name "Nama" --merchant nostro-cafe --role Owner
//   npm run admin:create-user -- --email ops@b.id --name "Ops" --platform-admin
//   npm run admin:create-user -- --email me@b.id --name "Nama" --platform-role owner   (owner | admin | finance | support; implies --platform-admin)
//
// Resetting a disabled user keeps them disabled; add --enable to let them sign in again.
//
// Without ADMIN_PASSWORD a random password is generated and printed once.
import { randomBytes } from "node:crypto";
import { parseArgs } from "node:util";
import { Client } from "pg";
import { hashPassword, passwordProblem } from "../src/server/auth/password.ts";
import { normalizeEmail } from "../src/server/auth/policy.ts";

const { values } = parseArgs({
  options: {
    email: { type: "string" },
    name: { type: "string" },
    merchant: { type: "string" },
    role: { type: "string", default: "Owner" },
    "platform-admin": { type: "boolean", default: false },
    "platform-role": { type: "string" },
    enable: { type: "boolean", default: false },
  },
});

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error("DATABASE_URL is not set.");
  process.exit(1);
}
const platformRole = values["platform-role"];
if (platformRole && !["owner", "admin", "finance", "support"].includes(platformRole)) {
  console.error("--platform-role must be owner, admin, finance or support.");
  process.exit(1);
}
const platformAdmin = values["platform-admin"] || Boolean(platformRole);
if (!values.email || !values.name || (!values.merchant && !platformAdmin)) {
  console.error("Required: --email, --name, and --merchant <slug> or --platform-admin.");
  process.exit(1);
}

const generated = !process.env.ADMIN_PASSWORD;
const password = process.env.ADMIN_PASSWORD ?? randomBytes(12).toString("base64url");
const problem = passwordProblem(password);
if (problem) {
  console.error(problem);
  process.exit(1);
}

const email = normalizeEmail(values.email);
const client = new Client({ connectionString });
await client.connect();
try {
  await client.query("BEGIN");
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO users (email, full_name, password_hash, is_platform_admin, password_changed_at)
     VALUES ($1, $2, $3, $4, now())
     ON CONFLICT (email) DO UPDATE
       SET full_name = EXCLUDED.full_name,
           password_hash = EXCLUDED.password_hash,
           is_platform_admin = users.is_platform_admin OR EXCLUDED.is_platform_admin,
           password_changed_at = now(),
           disabled_at = CASE WHEN $5 THEN NULL ELSE users.disabled_at END,
           updated_at = now()
     RETURNING id`,
    [email, values.name, await hashPassword(password), platformAdmin, values.enable],
  );
  const userId = rows[0].id;
  if (platformRole) {
    await client.query("UPDATE users SET platform_role = $2 WHERE id = $1", [userId, platformRole]);
  }
  if (platformAdmin) {
    // The platform console lists who became an admin and how; a script has no signed-in actor (ADR-033).
    await client.query(
      `INSERT INTO platform_audit_log (actor_user_id, action, target_user_id, detail)
       VALUES (NULL, 'platform_admin_granted', $1, $2)`,
      [userId, JSON.stringify({ via: "admin:create-user", role: platformRole ?? null })],
    );
  }

  if (values.merchant) {
    const role = await client.query<{ merchant_id: string; role_id: string }>(
      `SELECT m.id AS merchant_id, r.id AS role_id
         FROM merchants m JOIN roles r ON r.merchant_id = m.id
        WHERE m.slug = $1 AND r.name = $2 AND m.deleted_at IS NULL`,
      [values.merchant, values.role],
    );
    if (role.rowCount !== 1) {
      throw new Error(`No role "${values.role}" found for merchant "${values.merchant}".`);
    }
    await client.query(
      `INSERT INTO memberships (user_id, merchant_id, role_id, status)
       VALUES ($1, $2, $3, 'active')
       ON CONFLICT (user_id, merchant_id) DO UPDATE SET role_id = EXCLUDED.role_id, status = 'active'`,
      [userId, role.rows[0].merchant_id, role.rows[0].role_id],
    );
  }

  // A password reset signs the user out everywhere.
  await client.query("UPDATE user_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [userId]);
  await client.query("COMMIT");

  console.log(`User ready: ${email}`);
  if (generated) console.log(`Generated password (shown once): ${password}`);
} catch (error) {
  await client.query("ROLLBACK");
  console.error((error as Error).message);
  process.exitCode = 1;
} finally {
  await client.end();
}
