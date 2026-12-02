import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildInstallCommand,
  defaultPaths,
  parseLocalArgs,
  validateOfficialCompatibility,
} from '../scripts/install-local.mjs'

test('install-local parses the documented flags without touching the host', () => {
  const parsed = parseLocalArgs([
    '--app',
    '/tmp/app',
    '--suite-root',
    '/tmp/suite',
    '--home',
    '/tmp/home',
    '--restart',
    '--no-launch',
  ])
  assert.equal(parsed.app, '/tmp/app')
  assert.equal(parsed.restart, true)
  assert.equal(parsed['no-launch'], true)
})

test('install-local resolves platform defaults from an injected environment', () => {
  const paths = defaultPaths({ platform: 'darwin', homeDir: '/tmp/opl-home', env: {} })
  assert.equal(paths.app, '/tmp/opl-home/Applications/DeepSeek Harness.app')
  assert.equal(paths.suiteRoot, '/tmp/opl-home/Library/Application Support/OPL DSH Suite')
  assert.equal(paths.home, '/tmp/opl-home/.dsh')
})

test('install-local builds local-candidate and registry command variants', () => {
  assert.deepEqual(
    buildInstallCommand({
      executable: '/tmp/dsh',
      app: '/tmp/app',
      home: '/tmp/home',
      suiteRoot: '/tmp/suite',
      installerPath: '/tmp/installer',
      noLaunch: true,
    }),
    {
      command: '/tmp/dsh',
      args: [
        '/tmp/installer/install.mjs',
        '/tmp/app',
        '/tmp/suite',
        '/tmp/installer',
        '--local-candidate',
        '--no-launch',
      ],
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        NODE_USE_SYSTEM_CA: '1',
        OPL_DSH_HOME: '/tmp/home',
        DSH_HOME: '/tmp/home',
        OPL_LOCAL_INSTALL_OFFLINE: '1',
      },
    },
  )
  assert.deepEqual(
    buildInstallCommand({
      executable: '/tmp/dsh',
      app: '/tmp/app',
      home: '/tmp/home',
      suiteRoot: '/tmp/suite',
      installerPath: '/tmp/installer',
      registry: '@one-person-lab/dsh-opl@next',
    }),
    {
      command: '/tmp/dsh',
      args: [
        '/tmp/installer/install.mjs',
        '/tmp/app',
        '/tmp/suite',
        '/tmp/installer',
        '--registry-spec',
        '@one-person-lab/dsh-opl@next',
      ],
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        NODE_USE_SYSTEM_CA: '1',
        OPL_DSH_HOME: '/tmp/home',
        DSH_HOME: '/tmp/home',
        OPL_LOCAL_INSTALL_OFFLINE: '0',
      },
    },
  )
})

test('install-local includes prerelease versions when checking engines.dsh', () => {
  assert.equal(validateOfficialCompatibility('0.2.3-alpha.3', '>=0.2.3-alpha.3'), true)
  assert.throws(() => validateOfficialCompatibility('0.2.2', '>=0.2.3-alpha.3'), /请先升级官方桌面/)
})
