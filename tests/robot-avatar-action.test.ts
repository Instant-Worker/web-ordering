import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath }));
const requireWaOrderWrite = vi.fn<(slug: string) => Promise<{ access: { merchantId: string; membershipId: string } }>>(async () => ({ access: { merchantId: "merchant-1", membershipId: "m-1" } }));
vi.mock("@/app/admin/(app)/m/[merchant]/kak-servi/access", () => ({ requireWaOrderWrite }));
const setRobotAvatar = vi.fn();
vi.mock("@/server/robot/settings", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/server/robot/settings")>()), setRobotAvatar }));
const storage = { put: vi.fn(), delete: vi.fn(), read: vi.fn(), publicUrl: vi.fn(), keyFromUrl: vi.fn() };
let configured: typeof storage | null = storage;
vi.mock("@/server/storage/object-storage", () => ({ getObjectStorage: () => configured }));
vi.mock("@/server/db/client", () => ({ getDb: () => ({ marker: "db" }) }));
vi.mock("@/server/ai/order-agent", () => ({ getOrderInterpreter: () => null }));
const trackStaffAction = vi.fn();
const trackStaffActionRejected = vi.fn();
vi.mock("@/server/telemetry/staff", () => ({ trackStaffAction, trackStaffActionRejected }));

const { saveAvatarAction } = await import("@/app/admin/(app)/m/[merchant]/kak-servi/robot-actions");
const { BrandImageError } = await import("@/server/brand/images");

/* The Karakter tab's avatar action (ROB-01, ADR-107): scoped to the signed-in merchant, never to an id from the form. */
describe("saveAvatarAction", () => {
  const file = () => new File([new Uint8Array([1, 2, 3])], "nia.png", { type: "image/png" });
  const form = (entries: Record<string, string | File>) => {
    const data = new FormData();
    for (const [key, value] of Object.entries(entries)) data.set(key, value);
    return data;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    configured = storage;
  });

  it("saves the picture for the merchant of the session, whatever the form claims", async () => {
    const state = await saveAvatarAction("nostro", {}, form({ image: file(), merchantId: "someone-else" }));
    expect(state).toMatchObject({ saved: expect.any(Number) });
    expect(requireWaOrderWrite).toHaveBeenCalledWith("nostro");
    expect(setRobotAvatar).toHaveBeenCalledWith({ marker: "db" }, storage, "merchant-1", new Uint8Array([1, 2, 3]));
    expect(revalidatePath).toHaveBeenCalledWith("/admin/m/nostro/kak-servi/karakter");
    expect(trackStaffAction).toHaveBeenCalledWith("studio", "robot_avatar_saved", expect.anything());
  });

  it("removes the picture on intent=remove without needing a file", async () => {
    expect(await saveAvatarAction("nostro", {}, form({ intent: "remove" }))).toMatchObject({ saved: expect.any(Number) });
    expect(setRobotAvatar).toHaveBeenCalledWith({ marker: "db" }, storage, "merchant-1", null);
  });

  it("asks for a file when none was chosen, and says so when uploads are off", async () => {
    expect(await saveAvatarAction("nostro", {}, form({}))).toEqual({ error: "Pilih file gambar dulu.", field: "image" });
    expect(await saveAvatarAction("nostro", {}, form({ image: new File([], "kosong.png") }))).toMatchObject({ error: "Pilih file gambar dulu." });
    configured = null;
    expect(await saveAvatarAction("nostro", {}, form({ image: file() }))).toEqual({ error: "Upload gambar belum diaktifkan di server ini." });
    expect(setRobotAvatar).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("shows an unreadable image as a form message and records it as bad input", async () => {
    setRobotAvatar.mockRejectedValueOnce(new BrandImageError("Format belum didukung. Pakai PNG, WebP, atau JPG."));
    expect(await saveAvatarAction("nostro", {}, form({ image: file() }))).toEqual({ error: "Format belum didukung. Pakai PNG, WebP, atau JPG." });
    expect(trackStaffActionRejected).toHaveBeenCalledWith("robot_avatar_saved", expect.anything(), "input");
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});
