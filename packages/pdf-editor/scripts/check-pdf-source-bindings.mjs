#!/usr/bin/env node

import { existsSync, readdirSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sourceRoot = resolve(repoRoot, 'src');
const editorRoot = resolve(sourceRoot, 'pdf-editor');
const entryFiles = [
  resolve(sourceRoot, 'pdf-tools-shell.jsx'),
  resolve(sourceRoot, 'pdfium-worker.js'),
];

function sourceFiles(directory) {
  return readdirSync(directory, { withFileTypes: true })
    .sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0)
    .flatMap(entry => {
      const path = resolve(directory, entry.name);
      if (entry.isDirectory()) return sourceFiles(path);
      return entry.isFile() && /\.jsx?$/.test(entry.name) ? [path] : [];
    });
}

const missingSource = [...entryFiles, editorRoot].find(path => !existsSync(path));
if (missingSource) {
  const path = relative(repoRoot, missingSource).split('\\').join('/');
  process.stderr.write(`[pdf-source-bindings] required source file is missing: ${path}\n`);
  process.exit(1);
}
const rootNames = [...entryFiles, ...sourceFiles(editorRoot)].sort();
const checkedFiles = new Set(rootNames);
const bindingDiagnosticCodes = new Set([
  1117, // duplicate property in an object literal
  2300, // duplicate identifier
  2304, // cannot find name
  2393, // duplicate function implementation
  2451, // cannot redeclare block-scoped variable
  2503, // cannot find namespace
  2552, // cannot find name; did you mean ...
  18004, // shorthand property has no value in scope
]);

const program = ts.createProgram({
  rootNames,
  options: {
    allowJs: true,
    checkJs: true,
    noEmit: true,
    jsx: ts.JsxEmit.Preserve,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    skipLibCheck: true,
  },
});

function isCheckedSource(diagnostic) {
  return diagnostic.file && checkedFiles.has(resolve(diagnostic.file.fileName));
}

const diagnostics = [
  ...program.getSyntacticDiagnostics().filter(isCheckedSource),
  ...program.getSemanticDiagnostics().filter(diagnostic =>
    isCheckedSource(diagnostic) && bindingDiagnosticCodes.has(diagnostic.code)),
].sort((left, right) => {
  const leftPath = left.file?.fileName || '';
  const rightPath = right.file?.fileName || '';
  return (leftPath < rightPath ? -1 : leftPath > rightPath ? 1 : 0) ||
    (left.start ?? 0) - (right.start ?? 0) ||
    left.code - right.code;
});

const seen = new Set();
const failures = diagnostics.filter(diagnostic => {
  const key = [diagnostic.file?.fileName, diagnostic.start, diagnostic.code,
    ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')].join('\0');
  if (seen.has(key)) return false;
  seen.add(key);
  return true;
});

for (const diagnostic of failures) {
  const file = diagnostic.file;
  const position = file.getLineAndCharacterOfPosition(diagnostic.start ?? 0);
  const path = relative(repoRoot, file.fileName).split('\\').join('/');
  const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n');
  process.stderr.write(`${path}:${position.line + 1}:${position.character + 1} TS${diagnostic.code}: ${message}\n`);
}

if (failures.length) {
  process.stderr.write(
    `[pdf-source-bindings] failed with ${failures.length} source binding or syntax error(s) across ${rootNames.length} files.\n`,
  );
  process.exitCode = 1;
} else {
  process.stdout.write(`[pdf-source-bindings] checked ${rootNames.length} files; no source binding or syntax errors.\n`);
}
