"use client";

import { useState } from "react";
import { DefaultArt } from "@/components/ordering/DefaultArt";
import { ART_KINDS, ART_KIND_LABELS, type ArtKind } from "@/lib/menu/art-kind";

/** "Jenis gambar contoh" of a category, with the picture guests see for its menu without a photo (ORD2-15b). */
export function CategoryArtField({ categoryId, value }: { categoryId: string; value: ArtKind }) {
  const [kind, setKind] = useState<ArtKind>(value);
  return (
    <>
      <label htmlFor={`art-kind-${categoryId}`}>Jenis gambar contoh</label>
      <select
        id={`art-kind-${categoryId}`}
        aria-describedby={`art-kind-hint-${categoryId}`}
        name="artKind"
        value={kind}
        onChange={(event) => setKind(event.target.value as ArtKind)}
      >
        {ART_KINDS.map((option) => (
          <option key={option} value={option}>
            {ART_KIND_LABELS[option]}
          </option>
        ))}
      </select>
      <div className="studio-art-kind admin-span">
        <span className="studio-art-kind__sample">
          <DefaultArt kind="dish" art={kind} />
        </span>
        <p id={`art-kind-hint-${categoryId}`} className="admin-muted">
          Tamu melihat gambar ini untuk menu di kategori ini yang belum punya foto. Tidak ditebak dari nama kategori.
        </p>
      </div>
    </>
  );
}
