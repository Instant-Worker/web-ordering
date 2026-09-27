import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ProductPage } from "@/components/marketing/ProductPage";
import { products, siteCopy } from "@/lib/marketing/content";
import { siteMetadata } from "@/lib/marketing/metadata";
import { isProductSlug, PRODUCT_SLUGS } from "@/lib/marketing/routes";

type Props = { params: Promise<{ product: string }> };

export const dynamicParams = false;

export function generateStaticParams() {
  return PRODUCT_SLUGS.map((product) => ({ product }));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { product } = await params;
  if (!isProductSlug(product)) return {};
  const copy = products.en[product];
  return siteMetadata("en", { kind: "product", slug: product }, siteCopy.en.product.metaTitle(copy.name), copy.heroBody);
}

export default async function Page({ params }: Props) {
  const { product } = await params;
  if (!isProductSlug(product)) notFound();
  return <ProductPage locale="en" slug={product} />;
}
