// Node loader hook for tests: resolves "./file.js" to "./file.ts" when only the TypeScript source
// exists. Vercel compiles each .ts file to .js, so API code imports with .js extensions; under
// node --experimental-strip-types the .ts source is what is on disk.
export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context);
  } catch (error) {
    if (/^\.{1,2}\//.test(specifier) && specifier.endsWith(".js")) return next(specifier.slice(0, -3) + ".ts", context);
    throw error;
  }
}
