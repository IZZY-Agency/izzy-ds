// Test-only module hook for lock-child.mjs: the sources import each other as `./x.js`; under Node's type stripping the
// file on disk is `./x.ts`, so a relative `.js` import that doesn't resolve is tried as `.ts`.
export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context);
  } catch (e) {
    if (specifier.endsWith('.js') && (specifier.startsWith('.') || specifier.startsWith('file:'))) return next(`${specifier.slice(0, -3)}.ts`, context);
    throw e;
  }
}
