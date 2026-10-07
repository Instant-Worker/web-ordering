import "server-only";
import type { Kysely, Transaction } from "kysely";
import type { DB } from "@/server/db/types";
import { FormRuleError, parseFormFields, parseFormName, type FormField } from "@/lib/ordering/forms";
import { audit, type Actor } from "@/server/menu/service";
import { accessibleStoreIds, lockStore } from "./access";
import { OWN_CHANNELS, StoreConfigError, type OwnChannel } from "./config";

/*
 * Order forms and order modes in Servana Studio (ADR-038). A form template belongs to the merchant;
 * a store attaches it to a built-in channel or to one of its order modes. Every query is scoped by the
 * actor's merchant, and store changes go through lockStore, which also checks store access.
 */

type Db = Kysely<DB> | Transaction<DB>;

export interface FormTemplateSummary {
  id: string;
  name: string;
  fields: FormField[];
  /** Where it is attached, as "<store> · <channel or mode>", so staff see what an edit affects. */
  usedBy: string[];
}

const CHANNEL_NAME: Record<OwnChannel, string> = { dine_in: "Makan di tempat", takeaway: "Bawa pulang" };

/**
 * A form attached to a channel or mode whose stored fields are empty or no longer pass the rules. Checkout
 * must not read that as "no questions": the guest would skip the room number the store relies on. Order
 * placement refuses instead (fail closed) and logs it.
 */
export class BrokenFormError extends Error {
  constructor(
    readonly templateId: string,
    readonly reason: string,
  ) {
    super(`order form ${templateId} cannot be read: ${reason}`);
    this.name = "BrokenFormError";
  }
}

/** Fields as stored, for Studio's list only: a broken template shows no questions there so it can be fixed. */
export function storedFields(value: unknown): FormField[] {
  try {
    return parseFormFields(value);
  } catch {
    return [];
  }
}

export async function listFormTemplates(db: Db, merchantId: string): Promise<FormTemplateSummary[]> {
  const [templates, channels, modes] = await Promise.all([
    db.selectFrom("form_templates").select(["id", "name", "fields"]).where("merchant_id", "=", merchantId).orderBy("name").execute(),
    db
      .selectFrom("store_channels as c")
      .innerJoin("stores as s", "s.id", "c.store_id")
      .select(["c.form_template_id", "c.channel", "s.name"])
      .where("s.merchant_id", "=", merchantId)
      .where("s.deleted_at", "is", null)
      .where("c.form_template_id", "is not", null)
      .execute(),
    db
      .selectFrom("store_order_modes as m")
      .innerJoin("stores as s", "s.id", "m.store_id")
      .select(["m.form_template_id", "m.name as mode", "s.name"])
      .where("m.merchant_id", "=", merchantId)
      .where("s.deleted_at", "is", null)
      .execute(),
  ]);
  return templates.map((template) => ({
    id: template.id,
    name: template.name,
    fields: storedFields(template.fields),
    usedBy: [
      ...channels
        .filter((row) => row.form_template_id === template.id)
        .map((row) => `${row.name} · ${CHANNEL_NAME[row.channel as OwnChannel] ?? row.channel}`),
      ...modes.filter((row) => row.form_template_id === template.id).map((row) => `${row.name} · ${row.mode}`),
    ],
  }));
}

/**
 * One attached template's fields, or null when it is not this merchant's. Throws BrokenFormError when the
 * stored fields are empty or unreadable, so callers never mistake a broken form for one with no questions.
 */
export async function loadFormFields(db: Db, merchantId: string, templateId: string): Promise<FormField[] | null> {
  const row = await db
    .selectFrom("form_templates")
    .select("fields")
    .where("merchant_id", "=", merchantId)
    .where("id", "=", templateId)
    .executeTakeFirst();
  if (!row) return null;
  try {
    return parseFormFields(row.fields);
  } catch (error) {
    throw new BrokenFormError(templateId, error instanceof Error ? error.message : String(error));
  }
}

/** Templates are shared by every store, so staff limited to some stores cannot change them. */
async function requireAllStores(db: Db, actor: Actor) {
  if (await accessibleStoreIds(db, actor.merchantId, actor.membershipId)) {
    throw new StoreConfigError("Akun Anda hanya mengelola toko tertentu, jadi tidak bisa mengubah form yang dipakai semua toko.");
  }
}

function checked<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (error instanceof FormRuleError) throw new StoreConfigError(error.message);
    throw error;
  }
}

function friendlyNameError(error: unknown, message: string): never {
  const pg = error as { code?: string; constraint?: string };
  if (pg.code === "23505" && (pg.constraint === "form_templates_name" || pg.constraint === "store_order_modes_name")) {
    throw new StoreConfigError(message);
  }
  throw error;
}

/** Creates a template (id null) or replaces one of the actor's merchant. Returns its id. */
export async function saveFormTemplate(
  db: Kysely<DB>,
  actor: Actor,
  input: { id: string | null; name: unknown; fields: unknown },
): Promise<string> {
  const name = checked(() => parseFormName(input.name));
  const fields = checked(() => parseFormFields(input.fields));
  await requireAllStores(db, actor);
  try {
    return await db.transaction().execute(async (trx) => {
      if (!input.id) {
        const row = await trx
          .insertInto("form_templates")
          .values({ merchant_id: actor.merchantId, name, fields: JSON.stringify(fields) })
          .returning("id")
          .executeTakeFirstOrThrow();
        await audit(trx, actor, "form_templates", row.id, undefined, { name, fields });
        return row.id;
      }
      const before = await trx
        .selectFrom("form_templates")
        .select(["name", "fields"])
        .where("merchant_id", "=", actor.merchantId)
        .where("id", "=", input.id)
        .forUpdate()
        .executeTakeFirst();
      if (!before) throw new StoreConfigError("Form tidak ditemukan. Muat ulang halaman.");
      await trx
        .updateTable("form_templates")
        .set({ name, fields: JSON.stringify(fields), updated_at: new Date() })
        .where("merchant_id", "=", actor.merchantId)
        .where("id", "=", input.id)
        .execute();
      await audit(trx, actor, "form_templates", input.id, before, { name, fields });
      return input.id;
    });
  } catch (error) {
    friendlyNameError(error, "Nama form sudah dipakai form lain.");
  }
}

/** Deletes a template nothing uses. Orders keep their own copy of the answers, so history is unchanged. */
export async function deleteFormTemplate(db: Kysely<DB>, actor: Actor, templateId: string): Promise<void> {
  await requireAllStores(db, actor);
  await db.transaction().execute(async (trx) => {
    const before = await trx
      .selectFrom("form_templates")
      .select(["name", "fields"])
      .where("merchant_id", "=", actor.merchantId)
      .where("id", "=", templateId)
      .forUpdate()
      .executeTakeFirst();
    if (!before) throw new StoreConfigError("Form tidak ditemukan. Muat ulang halaman.");
    const used = (await listFormTemplates(trx, actor.merchantId)).find((t) => t.id === templateId)?.usedBy ?? [];
    if (used.length) throw new StoreConfigError(`Form ini masih dipakai di ${used.join(", ")}. Lepas dulu dari sana.`);
    // The list above leaves out deleted stores, whose channels and modes still hold the form. Count every
    // reference, so a deleted store's attachment gets a message rather than a foreign-key error.
    const [channelRefs, modeRefs] = await Promise.all([
      trx
        .selectFrom("store_channels as c")
        .innerJoin("stores as s", "s.id", "c.store_id")
        .select((eb) => eb.fn.countAll<string>().as("n"))
        .where("s.merchant_id", "=", actor.merchantId)
        .where("c.form_template_id", "=", templateId)
        .executeTakeFirstOrThrow(),
      trx
        .selectFrom("store_order_modes")
        .select((eb) => eb.fn.countAll<string>().as("n"))
        .where("merchant_id", "=", actor.merchantId)
        .where("form_template_id", "=", templateId)
        .executeTakeFirstOrThrow(),
    ]);
    if (Number(channelRefs.n) + Number(modeRefs.n) > 0) {
      throw new StoreConfigError("Form ini masih terpasang di toko yang sudah dihapus. Hubungi tim Servana untuk melepasnya.");
    }
    await trx.deleteFrom("form_templates").where("merchant_id", "=", actor.merchantId).where("id", "=", templateId).execute();
    await audit(trx, actor, "form_templates", templateId, before, undefined);
  });
}

/** Throws unless the template is the merchant's and readable. Used before attaching it to a channel or mode. */
export async function requireTemplate(db: Db, merchantId: string, templateId: string): Promise<void> {
  let fields: FormField[] | null;
  try {
    fields = await loadFormFields(db, merchantId, templateId);
  } catch (error) {
    if (error instanceof BrokenFormError) throw new StoreConfigError("Form ini tidak terbaca. Buka Form pesanan dan simpan ulang.");
    throw error;
  }
  if (!fields) throw new StoreConfigError("Form tidak ditemukan. Muat ulang halaman.");
}

// ---------------------------------------------------------------- order modes

export interface OrderMode {
  id: string;
  name: string;
  baseChannel: OwnChannel;
  formTemplateId: string;
  isEnabled: boolean;
}

export async function listOrderModes(db: Db, merchantId: string, storeId: string): Promise<OrderMode[]> {
  const rows = await db
    .selectFrom("store_order_modes")
    .select(["id", "name", "base_channel", "form_template_id", "is_enabled"])
    .where("merchant_id", "=", merchantId)
    .where("store_id", "=", storeId)
    .orderBy("sort_order")
    .orderBy("name")
    .execute();
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    baseChannel: row.base_channel as OwnChannel,
    formTemplateId: row.form_template_id,
    isEnabled: row.is_enabled,
  }));
}

export interface OrderModeInput {
  id: string | null;
  name: string;
  baseChannel: string;
  formTemplateId: string;
  isEnabled: boolean;
}

/** Creates (id null) or updates one of a store's order modes. Returns its id. */
export async function saveOrderMode(db: Kysely<DB>, actor: Actor, storeId: string, input: OrderModeInput): Promise<string> {
  const name = input.name.trim().replace(/\s+/g, " ");
  if (!name) throw new StoreConfigError("Nama mode wajib diisi.");
  if (name.length > 40) throw new StoreConfigError("Nama mode maksimal 40 karakter.");
  if (!OWN_CHANNELS.includes(input.baseChannel as OwnChannel)) throw new StoreConfigError("Pilih makan di tempat atau bawa pulang sebagai dasar mode.");
  try {
    return await db.transaction().execute(async (trx) => {
      await lockStore(trx, actor, storeId);
      await requireTemplate(trx, actor.merchantId, input.formTemplateId);
      const values = {
        name,
        base_channel: input.baseChannel,
        form_template_id: input.formTemplateId,
        is_enabled: input.isEnabled,
        updated_at: new Date(),
      };
      if (!input.id) {
        const row = await trx
          .insertInto("store_order_modes")
          .values({ merchant_id: actor.merchantId, store_id: storeId, ...values })
          .returning("id")
          .executeTakeFirstOrThrow();
        await audit(trx, actor, "store_order_modes", row.id, undefined, values);
        return row.id;
      }
      const before = await trx
        .selectFrom("store_order_modes")
        .select(["name", "base_channel", "form_template_id", "is_enabled"])
        .where("merchant_id", "=", actor.merchantId)
        .where("store_id", "=", storeId)
        .where("id", "=", input.id)
        .executeTakeFirst();
      if (!before) throw new StoreConfigError("Mode tidak ditemukan. Muat ulang halaman.");
      await trx
        .updateTable("store_order_modes")
        .set(values)
        .where("merchant_id", "=", actor.merchantId)
        .where("store_id", "=", storeId)
        .where("id", "=", input.id)
        .execute();
      await audit(trx, actor, "store_order_modes", input.id, before, values);
      return input.id;
    });
  } catch (error) {
    friendlyNameError(error, "Nama mode sudah dipakai di toko ini.");
  }
}

/** Removes an order mode. Its link stops working; orders placed through it keep the mode's name. */
export async function deleteOrderMode(db: Kysely<DB>, actor: Actor, storeId: string, modeId: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockStore(trx, actor, storeId);
    const removed = await trx
      .deleteFrom("store_order_modes")
      .where("merchant_id", "=", actor.merchantId)
      .where("store_id", "=", storeId)
      .where("id", "=", modeId)
      .returning(["name", "base_channel", "form_template_id"])
      .executeTakeFirst();
    if (!removed) throw new StoreConfigError("Mode tidak ditemukan. Muat ulang halaman.");
    await audit(trx, actor, "store_order_modes", modeId, removed, undefined);
  });
}
