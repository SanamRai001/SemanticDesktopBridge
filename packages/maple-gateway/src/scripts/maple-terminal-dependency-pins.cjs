'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

// File-tree digests from npm's integrity-checked node-pty 1.1.0 and node-addon-api 7.1.1 tarballs.
// Use a clean, script-free staging install. The caller controls access to the staging directory.
const pins = {
  'node-addon-api': '3f34bc739e86ef32204db7c4ed1e497bd0310e898c3b8f390648f4c820d19cf4',
  'node-pty': '1bae94d84ea4c196767a002a354ecd937f27503de4820630f8ecdf7395829527',
};

function verifyTerminalDependencies(root) {
  const modules = path.resolve(root, 'node_modules');
  if (path.relative(modules, fs.realpathSync.native(modules)) !== '') {
    throw new Error('Dependency root redirected');
  }

  for (const entry of fs.readdirSync(modules, { withFileTypes: true })) {
    if (entry.name === '.package-lock.json' && entry.isFile()) continue;
    if (!Object.hasOwn(pins, entry.name) || !entry.isDirectory()) {
      throw new Error('Unexpected dependency entry');
    }
  }

  for (const [name, expected] of Object.entries(pins)) {
    const files = [];
    function visit(directory, prefix) {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const relative = prefix + entry.name;
        const absolute = path.join(directory, entry.name);
        if (entry.isDirectory()) visit(absolute, relative + '/');
        else if (entry.isFile()) {
          const digest = createHash('sha256').update(fs.readFileSync(absolute)).digest('hex');
          files.push([relative, digest]);
        } else throw new Error('Unexpected dependency file type');
      }
    }
    visit(path.join(modules, name), '');
    files.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    const tree = createHash('sha256');
    for (const [relative, digest] of files) tree.update(relative + '\0' + digest + '\n');
    if (tree.digest('hex') !== expected) throw new Error('Dependency contents differ: ' + name);
  }
}

module.exports = { verifyTerminalDependencies };
if (require.main === module) {
  if (process.argv.length !== 3) throw new Error('Expected one staged runtime directory');
  verifyTerminalDependencies(process.argv[2]);
  console.log('Terminal dependency contents verified');
}
