import { build } from "esbuild";

const NODE_BUILTINS = new Set([
  "assert",
  "buffer",
  "crypto",
  "dns",
  "events",
  "fs",
  "net",
  "os",
  "path",
  "stream",
  "string_decoder",
  "tls",
  "url",
  "util",
  "util/types",
]);

await build({
  entryPoints: ["src/index.ts"],
  bundle: true,
  minify: true,
  format: "esm",
  platform: "node",
  target: "es2022",
  conditions: ["workerd", "worker"],
  external: ["cloudflare:*", "node:*"],
  outfile: "dist/worker.js",
  banner: {
    js: 'import { createRequire as __cfCreateRequire } from "node:module"; const require = __cfCreateRequire(import.meta.url);',
  },
  plugins: [
    {
      name: "workerd-pg-compat",
      setup(pluginBuild) {
        pluginBuild.onResolve({ filter: /^pg-native$/ }, () => ({
          path: "pg-native",
          namespace: "pg-native-stub",
        }));
        pluginBuild.onLoad({ filter: /.*/, namespace: "pg-native-stub" }, () => ({
          contents: "module.exports = null;",
          loader: "js",
        }));
        pluginBuild.onResolve({ filter: /^[^./].*/ }, (args) => {
          if (NODE_BUILTINS.has(args.path)) {
            return { path: `node:${args.path}`, external: true };
          }
          return undefined;
        });
      },
    },
  ],
});
