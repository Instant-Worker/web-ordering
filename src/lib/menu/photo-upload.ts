/** The server takes dish photos up to 10 MB (PHOTO_MAX_BYTES in src/server/menu/photo.ts). */
export const PHOTO_MAX_BYTES = 10 * 1024 * 1024;

export const PHOTO_TOO_LARGE = "Foto terlalu besar. Maksimal 10 MB, atau ambil ulang dengan kamera.";

/**
 * Checked before a form is sent (#263): a photo over the server's limit is refused on the phone with
 * a sentence, instead of travelling to the server and failing there.
 */
export function photoTooLarge(formData: FormData): boolean {
  return formData.getAll("photo").some((value) => typeof value === "object" && value !== null && "size" in value && (value as Blob).size > PHOTO_MAX_BYTES);
}
