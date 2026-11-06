/**
 * Servana's logo, concept 2 "Lengkung" (ORD2-17). "terang" is for light backgrounds, "gelap" for dark ones;
 * Studio and the site have no dark theme yet, so only the site footer uses "gelap". The mark needs at least
 * 16px of width and clear space as tall as its tomato dot; never recolour it. Guest pages show the
 * merchant's logo, not this one.
 */
export function ServanaLogo({
  kind = "horizontal",
  tone = "terang",
  height,
  alt = "Servana",
}: {
  kind?: "horizontal" | "lambang";
  tone?: "terang" | "gelap";
  height: number;
  alt?: string;
}) {
  const width = kind === "horizontal" ? Math.round((height * 171.3) / 40) : height;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={`/brand/servana-${kind}-${tone}.svg`} alt={alt} width={width} height={height} />;
}
