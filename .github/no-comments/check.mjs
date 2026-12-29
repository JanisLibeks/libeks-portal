import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { CHECKED, addedLines, findComments, touches } from './comments.mjs';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 28 });
const exists = (ref) => {
  try {
    git('rev-parse', '--verify', '--quiet', `${ref}^{commit}`);
    return true;
  } catch {
    return false;
  }
};

process.chdir(git('rev-parse', '--show-toplevel').trim());
const everything = process.argv.includes('--all');
const wanted = process.argv.slice(2).find((arg) => !arg.startsWith('--'));
const base = [wanted, 'HEAD^1'].find((ref) => ref && !/^0+$/.test(ref) && exists(ref));
if (!everything && !base) throw new Error('No earlier commit to compare with. Check out the full history, or use --all.');

const changed = everything
  ? new Map(git('ls-files', '-z').split('\0').map((file) => [file, null]))
  : addedLines(git('-c', 'core.quotePath=false', 'diff', '--unified=0', '--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', '--diff-filter=d', '-M', base, 'HEAD'));

let files = 0;
let total = 0;
for (const [file, lines] of changed) {
  if (!CHECKED.test(file)) continue;
  files += 1;
  const source = everything ? readFileSync(file, 'utf8') : git('show', `HEAD:${file}`);
  for (const comment of findComments(source, file)) {
    if (lines && !touches(comment, lines)) continue;
    total += 1;
    const text = comment.text.split(/\r?\n/)[0].slice(0, 100);
    console.log(process.env.GITHUB_ACTIONS
      ? `::error file=${file},line=${comment.line}::Code comment not allowed: ${text}`
      : `${file}:${comment.line}  ${text}`);
  }
}
console.log(`${files} code files checked, ${total} comments ${everything ? 'found' : 'in new or changed lines'}.`);
if (total > 0) {
  console.log('Use clear names and small functions instead. Put reasons that must be kept in docs/ or the commit message.');
  process.exitCode = 1;
}
