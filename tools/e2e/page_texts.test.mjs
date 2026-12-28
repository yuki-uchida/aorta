// Checks that each page's static HTML texts and its translation table hold the same texts,
// in both directions: a table entry the page doesn't have, or a page text missing from the table,
// fails the test.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const LETTER = /[A-Za-z]/;

function decodeEntities(text) {
  return text.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}

function staticTexts(html) {
  const withoutComments = html.replace(/<!--[\s\S]*?-->/g, '');
  const withoutBlocks = withoutComments.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  const texts = new Set();
  for (const piece of withoutBlocks.split(/<[^>]*>/)) {
    const text = decodeEntities(piece).replace(/\s+/g, ' ').trim();
    if (text && LETTER.test(text)) texts.add(text);
  }
  const attrRe = /\b(title|aria-label|placeholder)\s*=\s*"([^"]*)"/g;
  let m;
  while ((m = attrRe.exec(withoutBlocks)) !== null) {
    const value = decodeEntities(m[2]).trim();
    if (value && LETTER.test(value)) texts.add(value);
  }
  return texts;
}

function loadTable(file) {
  const source = fs.readFileSync(file, 'utf8');
  return vm.runInNewContext(`${source}\n;({ HTML_JA })`, { navigator: { language: 'en-US' } }).HTML_JA;
}

function checkPage(name, htmlFile, tableFile) {
  const html = fs.readFileSync(htmlFile, 'utf8');
  const table = loadTable(tableFile);
  const texts = staticTexts(html);
  const keys = new Set(Object.keys(table));
  const missingFromTable = [...texts].filter((text) => !keys.has(text)).sort();
  const missingFromPage = [...keys].filter((key) => !texts.has(key)).sort();
  assert.deepEqual(missingFromTable, [], `${name}: page texts missing from the table`);
  assert.deepEqual(missingFromPage, [], `${name}: table entries not found on the page`);
  for (const [en, ja] of Object.entries(table)) {
    assert.ok(en.length > 0 && ja.length > 0, `${name}: empty table entry for ${JSON.stringify(en)}`);
  }
}

test('the builder page and its table have the same static texts', () => {
  checkPage('editor', path.join(REPO_ROOT, 'lib/studio/editor/index.html'), path.join(REPO_ROOT, 'lib/studio/editor/js/language.js'));
});

test('the parrot page and its table have the same static texts', () => {
  checkPage('parrot', path.join(REPO_ROOT, 'apps/parrot/page/index.html'), path.join(REPO_ROOT, 'apps/parrot/page/js/language.js'));
});
