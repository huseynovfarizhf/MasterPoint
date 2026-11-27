import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { URL } from 'node:url';
import ts from 'typescript';
import { languages, localizedPlace, translate, translationKeys } from '../src/i18n';

function placeholders(text: string) {
  return [...new Set(Array.from(text.matchAll(/\{(\w+)\}/g), (match) => match[1]))].sort();
}

test('each dictionary key has all five locales and consistent interpolation placeholders', () => {
  assert.deepEqual(languages.map(({ id }) => id).sort(), ['az', 'en', 'ru', 'tr', 'zh-Hans']);
  for (const key of translationKeys) {
    const expectedPlaceholders = placeholders(translate('en', key));
    for (const { id } of languages) {
      const value = translate(id, key);
      assert.ok(value.trim() && value !== key, id + ' missing ' + key);
      assert.deepEqual(placeholders(value), expectedPlaceholders, id + ': ' + key);
    }
  }
});

test('literal UI translation keys are defined', () => {
  const sourceDir = new URL('../src/', import.meta.url);
  const sourceNames = readdirSync(sourceDir).filter((name) => /\.tsx?$/.test(name) && name !== 'i18n.ts');
  const knownKeys = new Set<string>(translationKeys);
  const missing: string[] = [];
  for (const name of sourceNames) {
    const content = readFileSync(new URL(name, sourceDir), 'utf8');
    const source = ts.createSourceFile(name, content, ts.ScriptTarget.Latest, true);
    function inspect(node: ts.Node) {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        const method = node.expression.text;
        const key = method === 't' ? node.arguments[0] : method === 'translate' ? node.arguments[1] : undefined;
        if (key && ts.isStringLiteralLike(key) && !knownKeys.has(key.text)) missing.push(name + ': ' + key.text);
      }
      ts.forEachChild(node, inspect);
    }
    inspect(source);
  }
  assert.deepEqual(missing, []);
});

test('localization preserves unknown place names and formats translated content', () => {
  const selector = (key: string) => translate('zh-Hans', key);
  assert.deepEqual(localizedPlace({ id: 'baku', name: 'Bakı', localities: [] }, selector),
    { id: 'baku', name: '巴库', localities: [] });
  const newPlace = { id: 'custom', name: 'Yeni kənd' };
  assert.equal(localizedPlace(newPlace, selector), newPlace);
  assert.equal(translate('en', 'profileReviewCount', { count: 1 }), '1 review');
  assert.equal(translate('en', 'profileReviewCount', { count: 1250 }), '1,250 reviews');
  assert.equal(translate('zh-Hans', 'profilePhotoOf', { current: 2, total: 5 }), '第 2 张，共 5 张照片');
});
