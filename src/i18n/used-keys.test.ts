import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';
import messages from '@app-messages';

// A key that is not in the catalogue shows up as its own path, and neither
// TypeScript nor the build notices. This reads the source for the texts it
// asks for by name, `t('save')` after `useTranslations('Sales')`, and looks
// each one up. Keys put together at run time are left out. The other
// languages have the same keys as English: see messages.test.ts.

const SOURCE = join(process.cwd(), 'src');
const TRANSLATORS = ['useTranslations', 'getTranslations', 'getT'];
const VARIANTS = ['rich', 'markup', 'raw', 'has'];

interface Translator {
  name: string;
  namespace: string;
  scope: ts.Node;
}

/** `await getTranslations('Sales')` → "Sales"; null when it is no such call. */
function namespaceOf(node: ts.Expression | undefined): string | null {
  const call = node && ts.isAwaitExpression(node) ? node.expression : node;
  if (!call || !ts.isCallExpression(call)) return null;
  if (!TRANSLATORS.includes(call.expression.getText())) return null;
  const [argument] = call.arguments;
  if (!argument) return '';
  return ts.isStringLiteralLike(argument) ? argument.text : null;
}

/** `t(isNew ? 'add' : 'edit')` asks for both. */
function literalKeys(node: ts.Expression | undefined): string[] {
  if (!node) return [];
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isConditionalExpression(node)) {
    return [...literalKeys(node.whenTrue), ...literalKeys(node.whenFalse)];
  }
  return [];
}

function usedKeys(source: ts.SourceFile): string[] {
  const translators: Translator[] = [];
  const calls: ts.CallExpression[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const namespace = namespaceOf(node.initializer);
      if (namespace !== null) {
        const scope = ts.findAncestor(
          node,
          (one) => ts.isBlock(one) || ts.isSourceFile(one)
        )!;
        translators.push({ name: node.name.text, namespace, scope });
      }
    }
    if (ts.isCallExpression(node)) calls.push(node);
    ts.forEachChild(node, visit);
  };
  visit(source);

  return calls.flatMap((call) => {
    let callee = call.expression;
    if (
      ts.isPropertyAccessExpression(callee) &&
      VARIANTS.includes(callee.name.text)
    ) {
      callee = callee.expression;
    }
    // The innermost of that name, or `getT('Api')('error')`.
    const namespace = ts.isIdentifier(callee)
      ? translators.findLast(
          ({ name, scope }) =>
            name === callee.getText() &&
            scope.pos <= call.pos &&
            call.end <= scope.end
        )?.namespace
      : namespaceOf(callee);
    if (namespace === undefined || namespace === null) return [];
    return literalKeys(call.arguments[0]).map((key) =>
      namespace ? `${namespace}.${key}` : key
    );
  });
}

function hasText(key: string): boolean {
  const found = key
    .split('.')
    .reduce<unknown>(
      (node, part) => (node as Record<string, unknown> | undefined)?.[part],
      messages
    );
  return typeof found === 'string';
}

// It reads the whole source, which takes a while on a busy machine.
it('finds in the catalogue every text the code asks for by name', () => {
  const files = readdirSync(SOURCE, { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
    .map((file) => ({ file, text: readFileSync(join(SOURCE, file), 'utf8') }))
    .filter(({ text }) => TRANSLATORS.some((name) => text.includes(name)));
  const used = files.flatMap(({ file, text }) =>
    usedKeys(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)).map(
      (key) => ({ file, key })
    )
  );
  // Reading nothing would find nothing missing.
  expect(used.length).toBeGreaterThan(1500);
  expect(used.filter(({ key }) => !hasText(key))).toEqual([]);
}, 30_000);
