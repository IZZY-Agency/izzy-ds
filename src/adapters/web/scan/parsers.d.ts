// Types for postcss-less 6.0.0, which ships none (its lib/index.js exports { parse, stringify, nodeToString }).
declare module 'postcss-less' {
  import type { Parser, Root } from 'postcss';
  const syntax: { parse: Parser<Root> };
  export default syntax;
}
