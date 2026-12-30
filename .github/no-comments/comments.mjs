import { parse } from '@babel/parser';

const SCRIPT = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
export const CHECKED = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|cs|css|ps1)$/;

const ALLOWED = [
  /^\/\/\s*@ts-(expect-error|ignore|nocheck|check)\b/,
  /^\/\/\/\s*<(reference|amd-module)\b/,
  /^\/[/*]\s*eslint-(disable|enable)\b/,
  /^\/\*\s*@vite-ignore\s*\*\/$/,
  /^\/\*\s*[#@]__(PURE|NO_SIDE_EFFECTS)__\s*\*\/$/,
  /^\/[/*]!?\s*(@license|SPDX-License-Identifier)\b/,
  /^#requires\b/i,
];

export const isAllowed = (text) => ALLOWED.some((rule) => rule.test(text));

const STRINGS = {
  cs: [
    /\$*("{3,})[\s\S]*?\1"*/y,
    /(?:\$@|@\$|@)"(?:[^"]|"")*"/y,
    /\$?"(?:\\[\s\S]|[^"\\\n])*"/y,
    /'(?:\\[^\n]|[^'\\\n])+'/y,
  ],
  css: [
    /"(?:\\[\s\S]|[^"\\\n])*"/y,
    /'(?:\\[\s\S]|[^'\\\n])*'/y,
    /url\((?!\s*["'])[^)]*\)/iy,
  ],
  ps1: [
    /@"[^\S\n]*\r?\n[\s\S]*?\n"@/y,
    /@'[^\S\n]*\r?\n[\s\S]*?\n'@/y,
    /"(?:`[\s\S]|""|[^"`])*"/y,
    /'(?:''|[^'])*'/y,
    /`[\s\S]/y,
    /[^\s"'`#(){};,|&<>@]+[^\s"'`(){};,|&]*/y,
  ],
};

const COMMENTS = {
  cs: [/\/\/[^\r\n]*/y, /\/\*[\s\S]*?\*\//y],
  css: [/\/\*[\s\S]*?\*\//y],
  ps1: [/<#[\s\S]*?#>/y, /#[^\r\n]*/y],
};

function matchAt(patterns, source, index) {
  for (const pattern of patterns) {
    pattern.lastIndex = index;
    const match = pattern.exec(source);
    if (match) return match[0];
  }
  return null;
}

function scan(source, language) {
  const found = [];
  let line = 1;
  let index = 0;
  while (index < source.length) {
    const comment = matchAt(COMMENTS[language], source, index);
    const token = comment ?? matchAt(STRINGS[language], source, index) ?? source[index];
    const breaks = token.split('\n').length - 1;
    if (comment) found.push({ line, endLine: line + breaks, text: comment });
    line += breaks;
    index += token.length;
  }
  return found;
}

function parseScript(source, file) {
  const typed = /\.(ts|tsx|mts|cts)$/.test(file);
  const plugins = ['decorators'];
  if (typed) plugins.push('typescript');
  if (!typed || file.endsWith('x')) plugins.push('jsx');
  const { comments } = parse(source, { sourceType: 'unambiguous', errorRecovery: true, plugins });
  return comments
    .filter((comment) => comment.type !== 'InterpreterDirective')
    .map((comment) => ({
      line: comment.loc.start.line,
      endLine: comment.loc.end.line,
      text: source.slice(comment.start, comment.end),
    }));
}

export function findComments(source, file) {
  const all = SCRIPT.test(file) ? parseScript(source, file) : scan(source, file.split('.').pop());
  return all.filter((comment) => !isAllowed(comment.text));
}

export function addedLines(diff) {
  const files = new Map();
  let lines = null;
  for (const row of diff.split('\n')) {
    if (row.startsWith('+++ ')) {
      const name = row.slice(4).replace(/\t$/, '');
      lines = name === '/dev/null' ? null : new Set();
      if (lines) files.set(name.replace(/^b\//, ''), lines);
      continue;
    }
    const hunk = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/.exec(row);
    if (!hunk || !lines) continue;
    const start = Number(hunk[1]);
    const count = Number(hunk[2] ?? 1);
    for (let offset = 0; offset < count; offset += 1) lines.add(start + offset);
  }
  return files;
}

export function touches(comment, lines) {
  for (let line = comment.line; line <= comment.endLine; line += 1) if (lines.has(line)) return true;
  return false;
}
