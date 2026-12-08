// The page query the rendered stage opens a route with (?brand=…&theme=…&dir=…), applied to <html>. Brand and
// direction apply on their own; an appearance the helper doesn't know (it throws) leaves the default appearance.
export interface AttributeTarget {
  setAttribute(name: string, value: string): void;
}

export function applyPageQuery(html: AttributeTarget, query: URLSearchParams, appearanceAttributes: (appearance: string) => Record<string, string>): void {
  const brand = query.get('brand');
  if (brand !== null) html.setAttribute('data-brand', brand);
  const dir = query.get('dir');
  if (dir === 'ltr' || dir === 'rtl') html.setAttribute('dir', dir);
  const theme = query.get('theme');
  if (theme === null) return;
  let attributes: Record<string, string>;
  try {
    attributes = appearanceAttributes(theme);
  } catch {
    return; // an unsupported appearance: the default appearance stays
  }
  for (const [name, value] of Object.entries(attributes)) html.setAttribute(name, value);
}
