import { ServingLoader } from "@/components/motion/ServingLoader";

/** Shown while a Studio page loads: the dish comes out under its lid, over the shape of the page. */
export default function MerchantLoading() {
  return (
    <div className="studio-loading">
      <ServingLoader scene="cloche" label="Menyiapkan halaman…" />
      <div className="studio-skeleton" aria-hidden="true">
        <span />
        <span />
        <span />
        <span />
      </div>
    </div>
  );
}
