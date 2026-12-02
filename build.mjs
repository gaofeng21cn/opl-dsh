/** Build a self-contained enhancement tarball; DSH services stay runtime peers. */
import { mkdir, readdir, readFile, writeFile, cp, rm } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { createHash } from 'node:crypto'
import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { valid } from 'semver'
import { generateRpc } from './scripts/generate-rpc.mjs'
import { buildNativeBridge } from './scripts/build-native-bridge.mjs'
const root = import.meta.dirname
const output = process.env.OPL_DIST_DIR ? resolve(process.env.OPL_DIST_DIR) : join(root, 'dist')
const project = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const version = project.version
const officialDependency = project.devDependencies?.['@deepseek-ai/dsh-agent']
const officialDshVersion = String(officialDependency ?? '').replace(/^[^0-9]*/u, '')
if (!valid(officialDshVersion))
  throw new Error(`无法从 @deepseek-ai/dsh-agent 解析官方版本：${officialDependency}`)
const suiteVersionDefine = {
  __OPL_SUITE_VERSION__: JSON.stringify(version),
}

/** Let Node write esbuild output so Windows endpoint policy cannot block the helper executable. */
async function bundle(options) {
  const result = await build({ ...options, write: false })
  for (const file of result.outputFiles ?? []) await writeFile(file.path, file.contents)
  return result
}
await generateRpc({ root, ifStale: true })
await rm(join(output, 'package'), { recursive: true, force: true })
await mkdir(join(output, 'package/lib'), { recursive: true })
const esmRequireBanner = {
  js: "import { createRequire as oplCreateRequire } from 'node:module'; import { fileURLToPath as oplFileURLToPath } from 'node:url'; import { dirname as oplDirname } from 'node:path'; const require = oplCreateRequire(import.meta.url); const __filename = oplFileURLToPath(import.meta.url); const __dirname = oplDirname(__filename);",
}
const hostBuild = await bundle({
  metafile: true,
  entryPoints: [join(root, 'src/suite/host.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  external: ['@deepseek-ai/*', 'zod'],
  banner: esmRequireBanner,
  define: suiteVersionDefine,
  tsconfig: join(root, 'tsconfig.host.json'),
  outfile: join(output, 'package/lib/index.js'),
})
await cp(
  join(root, 'src/execution/host/adapters/antigravity/google-settings.json'),
  join(output, 'package/lib/google-settings.json'),
)
await cp(
  join(root, 'src/execution/host/adapters/antigravity/gateway-settings.json'),
  join(output, 'package/lib/gateway-settings.json'),
)
await buildNativeBridge(root, output)
await bundle({
  entryPoints: [join(root, 'src/shell/host/git-bash.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  external: ['@deepseek-ai/*', 'zod'],
  banner: esmRequireBanner,
  outfile: join(output, 'package/lib/git-bash.js'),
})
for (const [entry, name] of [
  ['bridge-entry', 'antigravity-bridge'],
  ['shell-hook', 'antigravity-shell-hook'],
]) {
  await bundle({
    entryPoints: [join(root, `src/execution/host/adapters/antigravity/${entry}.ts`)],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    banner: esmRequireBanner,
    outfile: join(output, `package/lib/${name}.mjs`),
  })
}
for (const [directory, name] of [
  ['pi', 'pi-bridge'],
  ['kimi', 'kimi-error-bridge'],
  ['.', 'chat-tool-bridge'],
]) {
  await bundle({
    entryPoints: [join(root, `src/execution/host/adapters/${directory}/${name}.ts`)],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    banner: esmRequireBanner,
    outfile: join(output, `package/lib/${name}.mjs`),
  })
}
/** The official client loader materializes the protocol root, not its pure remote-info leaf. */
const officialClientRuntime = {
  name: 'official-client-runtime',
  setup(builder) {
    builder.onResolve({ filter: /^@deepseek-ai\// }, (args) =>
      args.path === '@deepseek-ai/dsh-typert-protocol/remote-info'
        ? undefined
        : { path: args.path, external: true },
    )
  },
}
const clientBuild = await bundle({
  metafile: true,
  entryPoints: [join(root, 'src/suite/client.tsx')],
  bundle: true,
  platform: 'browser',
  format: 'cjs',
  outfile: join(output, 'client.cjs'),
  external: ['react', 'react/*'],
  plugins: [officialClientRuntime],
  loader: { '.css': 'local-css', '.png': 'dataurl' },
  tsconfigRaw: { compilerOptions: { jsx: 'react-jsx' } },
})
const client = await readFile(join(output, 'client.cjs'), 'utf8')
const css = await readFile(join(output, 'client.css'), 'utf8')
await writeFile(
  join(output, 'package/lib/client.js'),
  `window.__ModuleLoader__.load({id:"@one-person-lab/dsh-opl",factory:(require)=>{const module={exports:{}};const exports=module.exports;${client}\nconst original=module.exports;return {...original,apply(ctx,...args){ctx.effect(()=>{const style=document.createElement('style');style.dataset.oplSuite='';style.textContent=${JSON.stringify(css)};document.head.append(style);return ()=>style.remove()});return original.apply(ctx,...args)}};}});\n`,
)
const externalImports = [
  ...Object.values(hostBuild.metafile.outputs),
  ...Object.values(clientBuild.metafile.outputs),
]
  .flatMap((output) => output.imports.filter((item) => item.external).map((item) => item.path))
  .filter((name) => !name.startsWith('node:'))
  .map((name) =>
    name.startsWith('@') ? name.split('/').slice(0, 2).join('/') : name.split('/')[0],
  )
const peers = Object.fromEntries(
  [...new Set(externalImports)]
    .filter((name) => name !== 'zod')
    .sort()
    .map((name) => [name, '*']),
)
for (const dep of [
  '@deepseek-ai/dsh-agent-instructions',
  '@deepseek-ai/dsh-agent-preset-registry',
  '@deepseek-ai/dsh-command-compact',
  '@deepseek-ai/dsh-compaction-basic',
  '@deepseek-ai/dsh-compaction-tool-result-pruner',
  '@deepseek-ai/dsh-persona',
  '@deepseek-ai/dsh-skill-filesystem',
  '@deepseek-ai/dsh-time-context',
  '@deepseek-ai/dsh-tool-ask-user',
  '@deepseek-ai/dsh-tool-bash',
  '@deepseek-ai/dsh-tool-fs',
  '@deepseek-ai/dsh-tool-fs-search',
  '@deepseek-ai/dsh-tool-jobs',
  '@deepseek-ai/dsh-tool-document',
  '@deepseek-ai/dsh-tool-present',
  '@deepseek-ai/dsh-tool-pwsh',
  '@deepseek-ai/dsh-tool-skill',
  '@deepseek-ai/dsh-tool-todo',
  '@deepseek-ai/dsh-tool-web',
]) {
  peers[dep] = '*'
}
await writeFile(
  join(output, 'package/package.json'),
  JSON.stringify(
    {
      name: '@one-person-lab/dsh-opl',
      version,
      publishConfig: { access: 'public' },
      engines: { dsh: `>=${officialDshVersion}` },
      type: 'module',
      license: project.license,
      description:
        'OPL Gateway accounts and models, setup, updates and shared Desktop enhancements',
      author: project.author,
      homepage: project.homepage,
      repository: { ...project.repository, url: 'git+' + project.repository.url },
      icon: './icon.png',
      main: './lib/index.js',
      exports: {
        '.': './lib/index.js',
        './git-bash': './lib/git-bash.js',
        './client': './lib/client.js',
        './typert': './lib/typert.host.js',
        './package.json': './package.json',
        './icon': './icon.png',
        './locale/*.json': './locale/*.json',
      },
      peerDependencies: peers,
      dependencies: { zod: project.devDependencies.zod },
      dsh: {
        bundle: { patch: './cordis.patch.yml' },
        client: {
          inject: [
            '@deepseek-ai/dsh-client-locale',
            '@deepseek-ai/dsh-client-ui-settings',
            '@deepseek-ai/dsh-client-ui-session',
            '@deepseek-ai/dsh-client-ui-session-status',
          ],
          platform: 'web',
        },
      },
    },
    null,
    2,
  ) + '\n',
)
await cp(join(root, 'src/suite/locale'), join(output, 'package/locale'), { recursive: true })
await cp(join(root, project.icon), join(output, 'package/icon.png'))
await cp(join(root, 'docs/plugins/opl-dsh.zh.md'), join(output, 'package/README.md'))
await cp(join(root, 'docs/plugins/opl-dsh.en.md'), join(output, 'package/README.en.md'))
/** Keep relative sibling imports external while bundling node_modules completely. */
const externalLocalInstallerImports = {
  name: 'external-local-installer-imports',
  setup(builder) {
    builder.onResolve({ filter: /^\.\.?\// }, (args) => {
      if (args.importer && !args.importer.includes('node_modules')) {
        return { path: args.path, external: true }
      }
      return undefined
    })
  },
}
await bundle({
  entryPoints: [join(root, 'installer/skill/harness-mcp.mjs')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  banner: esmRequireBanner,
  outfile: join(output, 'package/lib/harness-mcp.mjs'),
})
// The npm plugin carries a pure-text Skill copy for Host-side self-sync. Keep
// the three dependency-heavy entry points bundled while retaining the other
// coordinator modules as portable source files.
const skillOutput = join(output, 'package/skill')
await mkdir(skillOutput, { recursive: true })
const bundledSkillEntries = new Set(['harness-mcp.mjs', 'control.mjs', 'coordinator/cli.mjs'])
async function copySkillSources(directory, relativeDirectory = '') {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const relativePath = relativeDirectory ? join(relativeDirectory, entry.name) : entry.name
    if (entry.isDirectory()) {
      await mkdir(join(skillOutput, relativePath), { recursive: true })
      await copySkillSources(join(directory, entry.name), relativePath)
    } else if (
      entry.isFile() &&
      /\.(?:md|mjs|c)$/u.test(relativePath) &&
      !bundledSkillEntries.has(relativePath.replaceAll('\\', '/'))
    ) {
      await cp(join(directory, entry.name), join(skillOutput, relativePath))
    }
  }
}
await copySkillSources(join(root, 'installer/skill'))
for (const entry of ['harness-mcp.mjs', 'control.mjs', 'coordinator/cli.mjs']) {
  await bundle({
    entryPoints: [join(root, 'installer/skill', entry)],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    plugins: [externalLocalInstallerImports],
    banner: esmRequireBanner,
    outfile: join(skillOutput, entry),
  })
}
await cp(join(root, 'installer/windows-lifecycle.mjs'), join(skillOutput, 'windows-lifecycle.mjs'))
await cp(join(root, 'cordis.patch.yml'), join(output, 'package/cordis.patch.yml'))
await mkdir(join(output, 'package/licenses'), { recursive: true })
await cp(
  join(root, 'node_modules/@anthropic-ai/claude-agent-sdk/LICENSE.md'),
  join(output, 'package/licenses/claude-agent-sdk.md'),
)
await cp(
  join(root, 'licenses/opl-app-logo-apache-2.0.txt'),
  join(output, 'package/licenses/opl-app-logo-apache-2.0.txt'),
)
await cp(
  join(root, 'licenses/deepseek-harness-mit.txt'),
  join(output, 'package/licenses/deepseek-harness-mit.txt'),
)
for (const file of ['LICENSE', 'NOTICE']) await cp(join(root, file), join(output, 'package', file))
// Windows' bundled bsdtar accepts drive-qualified paths; Git Bash tar treats them as remote archives.
const tar =
  process.platform === 'win32'
    ? join(process.env.SystemRoot ?? 'C:/Windows', 'System32', 'tar.exe')
    : 'tar'
await bundle({
  entryPoints: [join(root, 'src/generated/host.mjs')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  external: ['@deepseek-ai/*', 'zod'],
  banner: esmRequireBanner,
  outfile: join(output, 'package/lib/typert.host.js'),
})
execFileSync(
  tar,
  ['-czf', join(output, `opl-dsh-enhancements-${version}.tgz`), '-C', output, 'package'],
  { env: { ...process.env, COPYFILE_DISABLE: '1' } },
)
const archive = join(output, `opl-dsh-enhancements-${version}.tgz`)
const digest = createHash('sha256')
  .update(await readFile(archive))
  .digest('hex')
const name = `opl-dsh-enhancements-${version}-${digest.slice(0, 12)}.tgz`
await cp(archive, join(output, name))
await writeFile(join(output, 'artifact.json'), JSON.stringify({ name, sha256: digest }) + '\n')
console.log(join(output, name))

const installer = join(output, 'OPL DSH 一键安装')
await rm(installer, { recursive: true, force: true })
await cp(join(root, 'installer'), installer, { recursive: true })
for (const entry of [
  'skill/harness-mcp.mjs',
  'skill/control.mjs',
  'skill/coordinator/cli.mjs',
  'desktop-update.mjs',
  'update.mjs',
  'update-transaction.mjs',
]) {
  await bundle({
    entryPoints: [join(root, 'installer', entry)],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    plugins: [externalLocalInstallerImports],
    banner: esmRequireBanner,
    outfile: join(installer, entry),
  })
}
for (const entry of [
  'compare.cjs',
  'ofm-desktop-admission.cjs',
  'model-plugins.cjs',
  'ofm-upgrade.cjs',
]) {
  await bundle({
    entryPoints: [join(root, 'installer', entry)],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node24',
    plugins: [externalLocalInstallerImports],
    outfile: join(installer, entry),
  })
}
await cp(join(output, name), join(installer, name))
// Git may materialize text files with CRLF on Windows. Normalize the POSIX
// bootstrap files before hashing the installer payload so a Mac build made on
// Windows remains executable and its manifest still matches the shipped bytes.
for (const file of ['install.command', 'official-feed.awk']) {
  const path = join(installer, file)
  const text = (await readFile(path, 'utf8')).replaceAll('\r\n', '\n')
  await writeFile(path, text)
}
const macProcess = 'skill/coordinator/macos-process'
if (process.platform === 'darwin')
  execFileSync(
    '/usr/bin/clang',
    [
      '-arch',
      'arm64',
      '-O2',
      '-Wall',
      '-Wextra',
      '-Werror',
      join(installer, macProcess + '.c'),
      '-o',
      join(installer, macProcess),
    ],
    { stdio: 'inherit' },
  )
const payloadFiles = {}
for (const file of [
  'official-feed.awk',
  'compare.cjs',
  'install.command',
  'install.cmd',
  'install.ps1',
  'install.mjs',
  'install-linux.mjs',
  'profile.cjs',
  'model-plugins.cjs',
  'queue-onboarding.cjs',
  'ofm-upgrade.cjs',
  'ofm-desktop-admission.cjs',
  'ofm-owner.cjs',
  'official-pnpm.cjs',
  'migrate.cjs',
  'setup.mjs',
  'native-shell-pending.cjs',
  'desktop-platform.mjs',
  'mac-desktop.mjs',
  'update.mjs',
  'update-discovery.mjs',
  'update-errors.mjs',
  'update-errors.d.mts',
  'update-runner.mjs',
  'post-exit-update.mjs',
  'update-transaction.mjs',
  'desktop-update.mjs',
  'release-manifest.mjs',
  'skill-install.mjs',
  'installation-paths.mjs',
  'installation-paths.d.mts',
  'skill/SKILL.md',
  'skill/control.mjs',
  'skill/windows-acl.mjs',
  'skill/harness-mcp.mjs',
  'skill/coordinator/cli.mjs',
  'skill/coordinator/dispatch-registration.mjs',
  'skill/coordinator/feedback.mjs',
  'skill/coordinator/hooks.mjs',
  'skill/coordinator/process.mjs',
  'skill/coordinator/macos-process.c',
  ...(process.platform === 'darwin' ? [macProcess] : []),
  'skill/coordinator/runtime.mjs',
  'skill/coordinator/state.mjs',
  'windows-lifecycle.mjs',
  'runtime-backups.mjs',
  name,
]) {
  payloadFiles[file] = createHash('sha256')
    .update(await readFile(join(installer, file)))
    .digest('hex')
}
async function listFiles(directory, prefix = '') {
  const found = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) found.push(...(await listFiles(join(directory, entry.name), relative)))
    else found.push(relative)
  }
  return found
}
const unlisted = (await listFiles(installer)).filter((file) => !Object.hasOwn(payloadFiles, file))
if (unlisted.length > 0)
  throw Error(`Unlisted installer payload files: ${unlisted.sort().join(', ')}`)
const suiteSha256 = createHash('sha256').update(JSON.stringify(payloadFiles)).digest('hex')
const sourceCommit = execFileSync('git', ['rev-parse', 'HEAD'], {
  cwd: root,
  encoding: 'utf8',
}).trim()
const sourceDirty =
  execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim().length > 0
// Published source identity follows Git's tracked set, so new runtime files cannot
// be omitted and local delivery evidence cannot enter the product source hash.
const sourceFiles = execFileSync('git', ['ls-files', '--cached', '-z'], {
  cwd: root,
  encoding: 'utf8',
})
  .split('\0')
  .filter(Boolean)
const sourceHash = createHash('sha256')
// Homebrew's formula contains the digest of the finished release asset. It is
// derived release metadata and must not create a source-hash/package cycle.
for (const file of [...new Set(sourceFiles)].filter((file) => file !== 'Casks/opl-dsh.rb').sort()) {
  try {
    const bytes = await readFile(join(root, file))
    sourceHash.update(file + '\0')
    sourceHash.update(bytes)
    sourceHash.update('\0')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}
const sourceTreeSha256 = sourceHash.digest('hex')
const officialVersion =
  process.env.OPL_OFFICIAL_VERSION ?? project.devDependencies['@deepseek-ai/dsh-agent']
// The public release identity follows the official desktop. The enhancement
// revision remains an internal rollback/update identity.
const artifact = {
  version: officialVersion,
  officialVersion,
  updateProtocolVersion: 2,
  unattendedUpdateProtocolVersion: 1,
  enhancementVersion: version,
  sourceCommit,
  sourceDirty,
  sourceTreeSha256,
  name,
  sha256: digest,
  suiteSha256,
  payloadFiles,
}
await writeFile(join(output, 'artifact.json'), JSON.stringify(artifact, null, 2) + '\n')
await writeFile(join(installer, 'artifact.json'), JSON.stringify(artifact, null, 2) + '\n')
console.log(installer)
