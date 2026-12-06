// Compatibility entry point: use the unified main Docker login page.
// Do not seed a second database or launch another frontend/API here.
const { spawn } = require('node:child_process');
const { resolve } = require('node:path');
const launcher = spawn('powershell.exe', [
  '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
  resolve(__dirname, '../../start_tms.ps1'),
], { stdio: 'inherit' });
launcher.once('error', () => {
  console.error('Cannot start launcher. Open start_tms.bat in the project root.');
  process.exitCode = 1;
});
launcher.once('exit', code => { process.exitCode = code ?? 1; });
