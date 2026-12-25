// Packs the package, installs it in a clean folder and uses it from CommonJS,
// ES modules and TypeScript. Needs a running MongoDB in MONGO_URI.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const require = createRequire(import.meta.url);

if (!process.env.MONGO_URI) {
  throw new Error('Set MONGO_URI to a running MongoDB');
}

const usage = `
const uri = process.env.MONGO_URI ?? '';
const database = 'package_check_' + process.pid;
const run = async () => {
  const adapter = await MongoAdapter.newAdapter({
    uri,
    database,
    collection: 'rules',
  });
  const open = () => {
    const m = newModel();
    m.addDef('r', 'r', 'sub, obj, act');
    m.addDef('p', 'p', 'sub, obj, act');
    m.addDef('e', 'e', 'some(where (p.eft == allow))');
    m.addDef('m', 'm', 'r.sub == p.sub && r.obj == p.obj && r.act == p.act');
    return newEnforcer(m, adapter);
  };
  const e = await open();
  await e.addPolicy('alice', 'data1', 'read');
  await e.updatePolicy(['alice', 'data1', 'read'], ['alice', 'data1', 'write']);
  await e.savePolicy();
  const reloaded = await open();
  const ok =
    (await reloaded.enforce('alice', 'data1', 'write')) &&
    !(await reloaded.enforce('alice', 'data1', 'read'));
  await reloaded.removePolicy('alice', 'data1', 'write');
  const left = await (await open()).getPolicy();
  await adapter.close();
  const client = await new MongoClient(uri).connect();
  await client.db(database).dropDatabase();
  await client.close();
  if (!ok || left.length > 0) throw new Error('wrong result');
};
run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
`;
const imports = `import { newEnforcer, newModel } from 'casbin';
import { MongoAdapter } from 'casbin-mongodb-adapter';
import { MongoClient } from 'mongodb';
`;
const typeImport = `import type { CasbinRule, MongoAdapterOptions } from 'casbin-mongodb-adapter';
export type Types = [CasbinRule, MongoAdapterOptions];
`;
const files = {
  'use.cjs': `const { newEnforcer, newModel } = require('casbin');
const { MongoAdapter } = require('casbin-mongodb-adapter');
const { MongoClient } = require('mongodb');
${usage}`,
  'use.mjs': imports + usage,
  'types.cts': imports + typeImport + usage,
  'types.mts': imports + typeImport + usage,
};

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'package-check-'));
const run = (command, args, options) =>
  execFileSync(command, args, {
    cwd: folder,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    ...options,
  });

try {
  run('npm', ['pack', '--pack-destination', folder], { cwd: root });
  const tarball = fs.readdirSync(folder).find((name) => name.endsWith('.tgz'));

  fs.writeFileSync(path.join(folder, 'package.json'), '{"private":true}');
  const installed = (name) =>
    `${name}@${require(path.join(root, 'node_modules', name, 'package.json')).version}`;
  const versions = ['casbin', 'mongodb', '@types/node'].map(installed);
  run('npm', ['install', '--no-audit', '--no-fund', tarball, ...versions]);

  const contents = fs
    .readdirSync(path.join(folder, 'node_modules/casbin-mongodb-adapter'), {
      recursive: true,
    })
    .sort();
  console.log(contents.join('\n'));
  if (contents.some((name) => /spec|test-server/.test(name))) {
    throw new Error('The package contains test files');
  }

  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(folder, name), content);
  }
  run(process.execPath, ['use.cjs']);
  run(process.execPath, ['use.mjs']);
  run(process.execPath, [
    path.join(root, 'node_modules/typescript/bin/tsc'),
    ...['--noEmit', '--strict', '--skipLibCheck'],
    ...['--module', 'nodenext', '--types', 'node', 'types.cts', 'types.mts'],
  ]);
  console.log(
    `CommonJS, ES modules and types work with ${versions.join(', ')}`,
  );
} finally {
  fs.rmSync(folder, { recursive: true, force: true });
}
