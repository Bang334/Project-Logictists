const bcrypt = require('bcryptjs');
const { createInterface } = require('node:readline');
const { Writable } = require('node:stream');

async function main() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Run this script in an interactive terminal; do not supply passwords via command arguments or files.');
  const hiddenOutput = new Writable({ write(_chunk, _encoding, next) { next(); } });
  const terminal = createInterface({ input: process.stdin, output: hiddenOutput, terminal: true });
  const ask = prompt => new Promise(resolve => { process.stdout.write(prompt); terminal.question('', answer => { process.stdout.write('\n'); resolve(answer); }); });
  try {
    const password = await ask('Password (hidden): ');
    const confirm = await ask('Confirm password (hidden): ');
    const size = Buffer.byteLength(password, 'utf8');
    if (size < 12 || size > 72) throw new Error('Password must contain 12–72 UTF-8 bytes.');
    if (password !== confirm) throw new Error('Passwords do not match.');
    process.stdout.write('bcrypt hash (keep private; paste only into your local SQL input):\n' + await bcrypt.hash(password, 12) + '\n');
  } finally { terminal.close(); }
}
main().catch(error => { process.stderr.write(error.message + '\n'); process.exitCode = 1; });
