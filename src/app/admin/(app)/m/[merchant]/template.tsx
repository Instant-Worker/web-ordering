/** Re-mounts on every navigation, so each page's sections rise in one after another. */
export default function MerchantTemplate({ children }: Readonly<{ children: React.ReactNode }>) {
  return <div className="studio-page">{children}</div>;
}
