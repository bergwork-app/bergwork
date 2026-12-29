#!/usr/bin/env node
// Check translation keys and literal UI copy in the PDF editor and its app. No generated sources, fixtures or logs.
import ts from 'typescript';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import de from '../packages/pdf-editor/src/pdf-editor/i18n/de.js';
import host from '../apps/bergwork-pdf/web/src/de.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const uiAttribute = /^(?:aria-label|aria-valuetext|aria-description|label|placeholder|alt|title|data-tip|hint|tooltip|emptyText|tag|prefix|unit|aside|description|subtitle|caption|[a-z]+(?:Label|Title|Placeholder|Hint))$/;
const uiCall = /^(?:showToast|setError|setNotice|setMessage|setWarning|setFailure|alert|confirm|prompt|setUtilityStatus)$/;
const neutral = /^(?:OK|\{page\}|\d+ dpi|PDF(?:s|\/A(?:-[123]b)?)?|OCR|XFA|XFDF|A[0-9]|JPEG|PNG|JPG|TXT|ZIP|RGB|CSS|MB|KB|px|mm|cm|in|pt|ft|dpi|Esc|Ctrl|Alt|Tab|F\d+|Helvetica|Courier|Times(?: Roman)?|Legal|Letter|English|Deutsch|System|berg:work(?: PDF)?|bergwork\.app)$/;
// These particular object properties are persisted edit descriptions, bookmark titles or window IDs.
// Their values must remain byte-for-byte identical when the language changes.
const editLabels = new Set([
  'Delete object group', 'Delete object', 'selected objects', 'selected object', 'text box (FreeText)', 'annotation',
  'Insert pages', 'Append pages', 'Insert blank page', 'Fill in form field', 'Move', 'Detach path subpath',
  'Create native Form XObject group', 'Ungroup native Form XObject', 'Paste object', 'Duplicate Form child',
  'Reorder native PDF object', 'Reorder native PDF annotation', 'Rotate page', 'Delete page', 'Delete pages',
  'Move page', 'form field', 'Reorder page', 'Duplicate page', 'Make searchable',
]);
const slots = s => (s.match(/\{\w+\}/g) ?? []).sort().join(' ');

export function checkEntry(key, catalog) {
  if (!Object.hasOwn(catalog, key) || !catalog[key]?.trim()) return 'Missing German translation';
  if (slots(key) !== slots(catalog[key])) return 'Different placeholders';
  return '';
}

export function inspect(source, name, catalog, found = new Set()) {
  const tree = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true,
    name.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.TSX);
  const errors = [];
  function report(node, problem, key) {
    const { line } = tree.getLineAndCharacterOfPosition(node.getStart());
    errors.push(name + ':' + (line + 1) + ' ' + problem + ' — ' + key);
  }
  function literal(node, context) {
    if (!node) return;
    if (ts.isJsxExpression(node)) return literal(node.expression, context);
    if (ts.isParenthesizedExpression(node)) return literal(node.expression, context);
    if (ts.isConditionalExpression(node)) {
      // Existing bilingual copy in the app has both variants at the call site.
      if (/\b(?:de|locale|german|language|lang)\b/.test(node.condition.getText())) return;
      literal(node.whenTrue, context);
      literal(node.whenFalse, context);
      return;
    }
    if (ts.isBinaryExpression(node) && [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken,
      ts.SyntaxKind.AmpersandAmpersandToken].includes(node.operatorToken.kind)) return literal(node.right, context);
    const text = ts.isTemplateExpression(node)
      ? [node.head.text, ...node.templateSpans.map(span => span.literal.text)].join(' ')
      : ts.isStringLiteralLike(node) || ts.isJsxText(node) ? node.text : '';
    const key = text.trim().replace(/\s+/g, ' ');
    if (context === 'label' && name.endsWith('pdf-tools-shell.jsx') && editLabels.has(key)) return;
    if (context === 'title' && name.endsWith('pdf-tools-shell.jsx') && ['Bookmark', 'Redacted'].includes(key)) return;
    if (context === 'label' && name.endsWith('desktopDocuments.tsx') && key === 'doc-') return;
    if (context === 'notification' && ts.isStringLiteralLike(node) && Object.hasOwn(catalog, node.text)) {
      found.add(node.text);
      return;
    }
    if (/(?:[a-zA-Z]{2}|e\.g\.)/.test(key) && !neutral.test(key)) report(node, 'Untranslated interface text', key);
  }
  function walk(node) {
    if (ts.isCallExpression(node)) {
      const call = node.expression.getText();
      if (/^(?:tr|t)(?:\.plural)?$/.test(call)) {
        for (const arg of node.arguments.slice(0, call.endsWith('.plural') ? 2 : 1)) {
          if (!ts.isStringLiteralLike(arg)) continue;
          found.add(arg.text);
          const problem = checkEntry(arg.text, catalog);
          if (problem) report(arg, problem, arg.text);
        }
      }
      if (/(?:^|\.)PDF(?:Name|String|HexString)\.of$/.test(call)) {
        for (const arg of node.arguments) {
          if (ts.isCallExpression(arg) && /^(tr|t)$/.test(arg.expression.getText()))
            report(arg, 'Translation in a PDF object', arg.getText());
        }
      }
      if (uiCall.test(call)) {
        const value = node.arguments[call === 'setUtilityStatus' ? 1 : 0];
        // Static notifications are translated by the PDF notification adapter after resolving action persistence.
        literal(value, call === 'showToast' ? 'notification' : undefined);
      }
    }
    if (ts.isBindingElement(node) && /\.[jt]sx$/.test(name) && uiAttribute.test(node.name.getText())) literal(node.initializer);
    if (ts.isJsxAttribute(node) && uiAttribute.test(node.name.getText())) literal(node.initializer);
    if (ts.isJsxText(node)) literal(node);
    if (ts.isJsxExpression(node) && !ts.isJsxAttribute(node.parent)) literal(node.expression);
    if (ts.isPropertyAssignment(node) && /^(?:label|title|tooltip|hint|placeholder)$/.test(node.name.getText()) &&
        (name.endsWith('.jsx') || name.endsWith('.tsx'))) {
      const field = node.name.getText();
      const action = field === 'label' && ts.isPropertyAssignment(node.parent.parent) && node.parent.parent.name.getText() === 'action';
      literal(node.initializer, action ? 'notification' : field);
    }
    if (ts.isConditionalExpression(node) && /\b(?:de|locale|german|language|lang)\b/.test(node.condition.getText())) return;
    ts.forEachChild(node, walk);
  }
  walk(tree);
  return errors;
}

function checkArea(dir, catalog) {
  const found = new Set();
  const errors = [];
  for (const file of readdirSync(join(root, dir), { recursive: true })) {
    if (!/\.[jt]sx?$/.test(file) || /(?:^|\/)(?:gallery|i18n)\/|(?:^|\/)de\.js$|\.d\.ts$/.test(file)) continue;
    const path = join(root, dir, file);
    const source = readFileSync(path, 'utf8');
    errors.push(...inspect(source, relative(root, path), catalog, found));
  }
  for (const key of Object.keys(catalog)) {
    const problem = checkEntry(key, catalog);
    if (problem) errors.push(dir + ': ' + problem + ' — ' + key);
  }
  console.log(dir + ' — ' + found.size + ' static keys, ' + Object.keys(catalog).length + ' translations');
  return errors;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const errors = [...checkArea('packages/pdf-editor/src', de), ...checkArea('apps/bergwork-pdf/web/src', host)];
  for (const problem of errors) console.error(problem);
  if (errors.length) process.exitCode = 1;
}
