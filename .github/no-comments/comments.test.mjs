import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addedLines, findComments, touches } from './comments.mjs';

const lines = (source, file) => findComments(source, file).map((comment) => comment.line);

test('finds TypeScript line, block and JSX comments', () => {
  assert.deepEqual(lines('const a = 1; // x\n/** y */\nconst b = 2;', 'a.ts'), [1, 2]);
  assert.deepEqual(lines('const a = (\n<p>\n{/* x */}\n</p>);', 'a.tsx'), [3]);
});

test('ignores comment marks in strings, templates, regexes and JSX text', () => {
  assert.deepEqual(lines('const a = "http://x"; const b = `/* ${a} // */`; const c = /\\/\\/[/*]/;', 'a.ts'), []);
  assert.deepEqual(lines('const a = <p>https://libeks.eu /* text */</p>;', 'a.tsx'), []);
});

test('keeps tool directives and the shebang', () => {
  assert.deepEqual(lines('#!/usr/bin/env node\n// @ts-expect-error\nf(1);\n// eslint-disable-next-line x\nf(2);', 'a.mts'), []);
  assert.deepEqual(lines('/// <reference types="vite/client" />', 'a.d.ts'), []);
  assert.deepEqual(lines('/// Explains\nlet a = 1;', 'a.ts'), [1]);
});

test('reads C# strings correctly', () => {
  assert.deepEqual(lines('var a = "//"; var b = @"C:\\"; // x\nvar c = \'"\'; /* y */', 'a.cs'), [1, 2]);
  assert.deepEqual(lines('var a = """\n// text "quoted"\n""";\nvar b = $"{a}//";\n/// <summary>', 'a.cs'), [5]);
  assert.deepEqual(lines('#pragma warning disable CS0618\n#nullable enable', 'a.cs'), []);
});

test('reads CSS and PowerShell correctly', () => {
  assert.deepEqual(lines('a{background:url(data:x/*y*/z)}\n/* x */\nb{content:"/*"}', 'a.css'), [2]);
  assert.deepEqual(lines('$a = "# no"\n$b = \'#\' # yes\n<#\n help\n#>\nWrite-Host a#b\n#Requires -Version 5', 'a.ps1'), [2, 3]);
  assert.deepEqual(lines('$a = @"\n# text\n"@\n# yes', 'a.ps1'), [4]);
});

test('counts lines the same with CRLF', () => {
  assert.deepEqual(lines('var a = 1;\r\n// x\r\n', 'a.cs'), [2]);
  assert.deepEqual(lines('let a = 1;\r\n// x\r\n', 'a.ts'), [2]);
});

test('reads added lines from a diff', () => {
  const diff = '--- a/x y.ts\n+++ b/x y.ts\t\n@@ -1,0 +2,2 @@\n+a\n+b\n@@ -9 +11 @@\n-c\n+d\n@@ -20,3 +21,0 @@\n-e\n--- a/z.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-f';
  assert.deepEqual([...addedLines(diff)].map(([file, set]) => [file, [...set]]), [['x y.ts', [2, 3, 11]]]);
  assert.equal(touches({ line: 1, endLine: 2 }, new Set([2])), true);
  assert.equal(touches({ line: 5, endLine: 6 }, new Set([2])), false);
});
