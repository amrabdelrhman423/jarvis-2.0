import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectPythonIssues,
  parseDartVersion,
  parseJavaVersion,
  parseNodeVersion,
  parseOllamaList,
  parsePyLauncherOutput,
} from '../electron/agent/envDetect.mjs';

test('envDetect parsers extract versions and flag broken Python launcher/stub', () => {
  assert.equal(parseNodeVersion('v24.15.0\n'), 'v24.15.0');
  assert.equal(parseJavaVersion('java version "18.0.2.1" 2022-08-18'), '18.0.2.1');
  assert.equal(parseDartVersion('Dart SDK version: 3.11.5 (stable)'), '3.11.5');

  const pyEntries = parsePyLauncherOutput(' -V:3.10 *        C:\\Python310\\python.exe\n');
  assert.equal(pyEntries.length, 1);
  assert.equal(pyEntries[0].version, '3.10');
  assert.equal(pyEntries[0].isDefault, true);
  assert.equal(pyEntries[0].path, 'C:\\Python310\\python.exe');

  const issues = detectPythonIssues({
    pyEntries,
    pythonOnPath: 'C:\\Users\\Dell\\AppData\\Local\\Microsoft\\WindowsApps\\python.exe',
    localPythons: [{ version: '3.11.1', path: 'C:\\Users\\Dell\\AppData\\Local\\Programs\\Python\\Python311\\python.exe' }],
    pathExistsFn: () => false,
  });
  assert.equal(issues.length, 3);
  assert.match(issues[0], /missing Python 3\.10/i);
  assert.match(issues[1], /Microsoft Store stub/i);
  assert.match(issues[2], /3\.11\.1/);

  const models = parseOllamaList(
    'NAME          ID      SIZE    MODIFIED\nqwen3.5:2b    0689    2.7 GB  2 weeks ago\nqwen2.5:3b    357c    1.9 GB  5 weeks ago\n',
  );
  assert.deepEqual(models, ['qwen3.5:2b', 'qwen2.5:3b']);
});
