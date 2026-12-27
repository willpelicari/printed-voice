// Compiles the package to ES modules and CommonJS, and packs reader.html, a page
// that works on its own, with no network, for whoever just wants to listen.
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { config } = ts.readConfigFile(join(root, 'tsconfig.json'), p =>
  readFileSync(p, 'utf8'),
);
function compile(changes) {
  const { options, fileNames } = ts.parseJsonConfigFileContent(
    { ...config, compilerOptions: { ...config.compilerOptions, ...changes } },
    ts.sys,
    root,
  );
  const program = ts.createProgram(fileNames, options);
  const problems = [
    ...ts.getPreEmitDiagnostics(program),
    ...program.emit().diagnostics,
  ];
  if (problems.length) {
    console.error(
      ts.formatDiagnostics(problems, {
        getCanonicalFileName: f => f,
        getCurrentDirectory: () => root,
        getNewLine: () => '\n',
      }),
    );
    process.exit(1);
  }
}

rmSync(join(root, 'dist'), { recursive: true, force: true });
compile({});
compile({
  module: 'commonjs',
  verbatimModuleSyntax: false,
  outDir: 'dist/cjs',
});
writeFileSync(join(root, 'dist/cjs/package.json'), '{ "type": "commonjs" }\n');

// The page runs the CommonJS files, each inside its own function.
const files = [
  'errors',
  'format',
  'reed-solomon',
  'voice',
  'opus',
  'wav',
  'write',
  'read',
  'index',
];
const code = files
  .map(
    name =>
      `all['./${name}.js'] = {};\n((exports, require) => {\n${readFileSync(
        join(root, `dist/cjs/${name}.js`),
        'utf8',
      )}\n})(all['./${name}.js'], id => all[id]);`,
  )
  .join('\n');
const page = readFileSync(join(root, 'reader/page.html'), 'utf8')
  .replace(
    '/* PACKAGE */',
    () => `const all = {};\n${code}\nconst voice = all['./index.js'];`,
  )
  .replace('/* PAGE */', () =>
    readFileSync(join(root, 'reader/page.js'), 'utf8'),
  );
writeFileSync(join(root, 'reader.html'), page);
