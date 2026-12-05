# The IZZY example

A home repository for izzy.agency's design system, built with izzy-ds: tokens, specs and an Astro app (`web/`) that
renders the site's services screen and 404 page with the site's own copy. The brand assets and copy are © IZZY Agency,
outside MIT: see [BRAND-LICENSE.md](BRAND-LICENSE.md).

## Missing pages

A static host answers a missing URL with `web/dist/404.html`, the 404 page in the source locale (English); a localized
404 for a missing URL under `/fr/` needs the host's own rewrite rules, sending `/fr/*` misses to `/fr/404/`.
