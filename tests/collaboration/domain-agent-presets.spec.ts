import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { PresetDefinition } from '@deepseek-ai/dsh-agent-preset-registry'
import {
  DomainAgentPresetService,
  domainAgentPresetDefinition,
  domainAgentPresetId,
  parseDomainAgentProjection,
  readDomainAgentDefinitions,
  resolveDomainAgentSkills,
  type DomainAgentDefinition,
} from '../../src/collaboration/host/domain-agent-presets.ts'

const carrierDirectory = resolve('fixtures', 'opl', 'plugins', 'med-autoscience')
const skillsDirectory = join(carrierDirectory, 'skills')
const skillFile = (directory: string) => join(directory, 'SKILL.md')

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!()
})

function projection(overrides: Record<string, unknown> = {}): any {
  const entry = {
    package_id: 'mas',
    package_role: 'standard_agent',
    display_name: 'Med Auto Science',
    display_name_i18n: { 'zh-CN': 'Med Auto Science' },
    description_i18n: { 'zh-CN': '医学研究与论文工作。' },
    installed: true,
    activated: true,
    codex_visible: true,
    readiness: { launch_allowed: true, operational_ready: true },
    capability_metadata: { required_skill_ids: ['med-autoscience'] },
    configured_carrier: {
      carrier: {
        plugin_id: 'med-autoscience@med-autoscience',
        observed_sources: [
          {
            plugin_id: 'med-autoscience@med-autoscience',
            enabled: true,
            plugin_source_path: carrierDirectory,
          },
        ],
      },
    },
    home_shortcuts: [
      {
        shortcut_id: 'research',
        default_visible: true,
        route: {
          route_kind: 'agent_package_shortcut',
          executor: 'codex_cli',
          codex_visible_entry: 'med-autoscience',
        },
      },
    ],
    ...overrides,
  }
  return {
    app_state: {
      agent_packages: {
        directory: { entries: [entry] },
        status_index: {
          packages: {
            mas: { package_id: 'mas', launch_state: 'ready', home_shortcut_preferences: [] },
          },
        },
      },
    },
  }
}

function v2Projection(overrides: Record<string, unknown> = {}): any {
  return projection({ configured_carrier: null, capability_metadata: {}, ...overrides })
}

describe('OPL domain Agent projection', () => {
  it('reads only ready, visible standard Agents and their exact Skill route', () => {
    expect(parseDomainAgentProjection(projection())).toEqual([
      {
        packageId: 'mas',
        name: 'Med Auto Science',
        description: '医学研究与论文工作。',
        shortcutId: 'research',
        visibleEntry: 'med-autoscience',
        requiredSkillIds: ['med-autoscience'],
        installRoot: carrierDirectory,
        skillsDirectory,
        skillDirectories: [skillsDirectory],
        skills: [],
      },
    ])
  })

  it('accepts the exact local carrier identity returned by the native readback', () => {
    const value = projection()
    const [entry] = value.app_state.agent_packages.directory.entries
    entry.configured_carrier.carrier.observed_sources[0].plugin_id =
      'med-autoscience@med-autoscience-local'
    entry.installed_carrier_readback = { identity: 'med-autoscience@med-autoscience-local' }
    expect(parseDomainAgentProjection(value)).toHaveLength(1)
  })

  it('reads the verified active carrier installation in the current App projection', () => {
    const value = projection()
    const [entry] = value.app_state.agent_packages.directory.entries
    const identity = 'med-autoscience@med-autoscience-local'
    entry.configured_carrier = null
    entry.installed_carrier_readback = { identity }
    entry.active_installation_id = `carrier:${identity}`
    entry.active_installation_status = 'active'
    entry.installations = [
      {
        installation_id: `carrier:${identity}`,
        manager: 'codex_plugin_manager',
        mode: 'installed',
        location: carrierDirectory,
        active: true,
        entrypoint_verified: true,
      },
    ]
    expect(parseDomainAgentProjection(value)).toEqual([
      expect.objectContaining({
        packageId: 'mas',
        skillsDirectory,
      }),
    ])
    entry.installations[0].active = false
    expect(parseDomainAgentProjection(value)).toEqual([])
  })

  it('resolves Framework v2 pack.list install_path and plugin:skill visible entry', () => {
    const value = projection({
      configured_carrier: null,
      capability_metadata: {},
      home_shortcuts: [
        {
          shortcut_id: 'research',
          default_visible: true,
          route: {
            route_kind: 'agent_package_shortcut',
            executor: 'codex_cli',
            codex_visible_entry: 'med-autoscience:med-autoscience',
          },
        },
      ],
    })
    const packages = [
      {
        package_id: 'mas',
        enabled: true,
        install_path: carrierDirectory,
        provides: { skills: [{ id: 'med-autoscience', path: './skills/med-autoscience' }] },
      },
    ]
    expect(parseDomainAgentProjection(value, packages)).toEqual([
      {
        packageId: 'mas',
        name: 'Med Auto Science',
        description: '医学研究与论文工作。',
        shortcutId: 'research',
        visibleEntry: 'med-autoscience:med-autoscience',
        requiredSkillIds: ['med-autoscience'],
        installRoot: carrierDirectory,
        skillsDirectory,
        skillDirectories: [skillsDirectory],
        skills: [
          {
            id: 'med-autoscience',
            kind: 'bundle',
            instructionFile: skillFile(join(skillsDirectory, 'med-autoscience')),
            root: skillsDirectory,
          },
        ],
      },
    ])
  })

  it('reads domain agents over opld handshake + app.state.get + pack.list IPC', async () => {
    if (process.platform === 'win32') return
    const stateDir = await mkdtemp('/tmp/opld-dsh-test-')
    const prevStateDir = process.env.OPL_STATE_DIR
    cleanups.push(async () => {
      if (prevStateDir === undefined) delete process.env.OPL_STATE_DIR
      else process.env.OPL_STATE_DIR = prevStateDir
      await rm(stateDir, { recursive: true, force: true })
    })
    const runDir = join(stateDir, 'run')
    await mkdir(runDir, { recursive: true })
    const socketPath = join(runDir, 'opld.sock')
    const token = 'test-opld-token'
    const methods: string[] = []
    const server = createServer((conn) => {
      let buf = ''
      conn.on('data', (chunk) => {
        buf += chunk.toString('utf8')
        let idx: number
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trim()
          buf = buf.slice(idx + 1)
          if (!line) continue
          const req = JSON.parse(line) as {
            id: number
            method: string
            params?: Record<string, unknown>
          }
          methods.push(req.method)
          if (req.method === 'daemon.handshake') {
            expect(req.params?.token).toBe(token)
            conn.write(
              `${JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { api_version: '2.0' } })}\n`,
            )
          } else if (req.method === 'app.state.get') {
            const v2State = projection({ configured_carrier: null, capability_metadata: {} })
            v2State.app_state.agent_packages.directory.entries[0].home_shortcuts[0].route.codex_visible_entry =
              'med-autoscience:med-autoscience'
            conn.write(`${JSON.stringify({ jsonrpc: '2.0', id: req.id, result: v2State })}\n`)
          } else if (req.method === 'pack.list') {
            conn.write(
              `${JSON.stringify({
                jsonrpc: '2.0',
                id: req.id,
                result: {
                  packages: [
                    {
                      package_id: 'mas',
                      enabled: true,
                      install_path: carrierDirectory,
                      provides: {
                        skills: [{ id: 'med-autoscience', path: './skills/med-autoscience' }],
                      },
                    },
                  ],
                },
              })}\n`,
            )
          }
        }
      })
    })
    await new Promise<void>((resolveListen) => server.listen(socketPath, resolveListen))
    cleanups.push(() => new Promise<void>((resolveClose) => server.close(() => resolveClose())))
    await writeFile(
      join(runDir, 'opld.session.json'),
      JSON.stringify({ pid: process.pid, socket_path: socketPath, token }),
    )
    process.env.OPL_STATE_DIR = stateDir
    const agents = await readDomainAgentDefinitions()
    expect(methods).toEqual(['daemon.handshake', 'app.state.get', 'pack.list'])
    expect(agents).toEqual([
      {
        packageId: 'mas',
        name: 'Med Auto Science',
        description: '医学研究与论文工作。',
        shortcutId: 'research',
        visibleEntry: 'med-autoscience:med-autoscience',
        requiredSkillIds: ['med-autoscience'],
        installRoot: carrierDirectory,
        skillsDirectory,
        skillDirectories: [skillsDirectory],
        skills: [
          {
            id: 'med-autoscience',
            kind: 'bundle',
            instructionFile: skillFile(join(skillsDirectory, 'med-autoscience')),
            root: skillsDirectory,
          },
        ],
      },
    ])
  })

  it.each([
    ['inactive', { activated: false }],
    ['not installed', { installed: false }],
    ['not launchable', { readiness: { launch_allowed: false, operational_ready: true } }],
    ['not operational', { readiness: { launch_allowed: true, operational_ready: false } }],
    ['not Codex visible', { codex_visible: false }],
  ])('does not expose %s Packages', (_label, patch) => {
    expect(parseDomainAgentProjection(projection(patch))).toEqual([])
  })

  it('fails closed without authoritative visibility and readiness fields', () => {
    const missingVisibility = projection()
    delete missingVisibility.app_state.agent_packages.directory.entries[0].codex_visible
    missingVisibility.app_state.agent_packages.directory.entries[0].readiness = {
      status: 'installed',
    }
    expect(parseDomainAgentProjection(missingVisibility)).toEqual([])

    const callableOnly = projection()
    const entry = callableOnly.app_state.agent_packages.directory.entries[0]
    delete entry.codex_visible
    delete entry.readiness
    entry.presence = { present: true, callable: true }
    expect(parseDomainAgentProjection(callableOnly)).toEqual([])

    const statusOnly = projection()
    const statusEntry = statusOnly.app_state.agent_packages.directory.entries[0]
    delete statusEntry.readiness
    statusOnly.app_state.agent_packages.status_index.packages.mas.launch_allowed = true
    statusOnly.app_state.agent_packages.status_index.packages.mas.operational_ready = true
    expect(parseDomainAgentProjection(statusOnly)).toHaveLength(1)

    const nestedStatus = projection()
    delete nestedStatus.app_state.agent_packages.directory.entries[0].readiness
    nestedStatus.app_state.agent_packages.status_index.packages.mas.readiness = {
      launch_allowed: true,
      operational_ready: true,
    }
    expect(parseDomainAgentProjection(nestedStatus)).toHaveLength(1)
  })

  it.each([
    ['missing dependencies', { status: 'missing', missing_package_ids: ['dep'] }],
    ['ready status with a missing id', { status: 'ready', missing_package_ids: ['dep'] }],
    ['an empty object', {}],
    ['null', null],
    ['a string', 'ready'],
    ['an array', []],
    ['no status', { missing_package_ids: [] }],
    ['no missing list', { status: 'ready' }],
    ['a non-array missing list', { status: 'ready', missing_package_ids: 'none' }],
    ['undefined', undefined],
  ])('excludes an Agent whose dependency_readiness is %s', (_label, value) => {
    expect(parseDomainAgentProjection(projection({ dependency_readiness: value }))).toEqual([])
  })

  it('keeps v1 compatibility when dependency_readiness is absent', () => {
    expect(parseDomainAgentProjection(projection())).toHaveLength(1)
    expect(
      parseDomainAgentProjection(
        projection({ dependency_readiness: { status: 'ready', missing_package_ids: [] } }),
      ),
    ).toHaveLength(1)
  })

  it('rejects escaping or missing declared Skill paths', () => {
    const packages = (path: string) => [
      {
        package_id: 'mas',
        enabled: true,
        install_path: carrierDirectory,
        provides: { skills: [{ id: 'med-autoscience', path }] },
      },
    ]
    for (const path of ['../outside', './skills/../../outside', '/etc/skills', '']) {
      expect(parseDomainAgentProjection(v2Projection(), packages(path))).toEqual([])
    }
    expect(() =>
      resolveDomainAgentSkills('relative/root', { skills: [{ id: 'x', path: './skills/x' }] }),
    ).toThrow('安装路径无效')
  })

  it('resolves the agent/primary_skill layout into its scan root and exact SKILL.md', () => {
    const [agent] = parseDomainAgentProjection(v2Projection(), [
      {
        package_id: 'mas',
        enabled: true,
        install_path: carrierDirectory,
        provides: { skills: [{ id: 'med-autoscience', path: './agent/primary_skill' }] },
      },
    ])
    expect(agent).toEqual(
      expect.objectContaining({
        installRoot: carrierDirectory,
        skillsDirectory: join(carrierDirectory, 'agent'),
        skillDirectories: [join(carrierDirectory, 'agent')],
        skills: [
          {
            id: 'med-autoscience',
            kind: 'bundle',
            instructionFile: join(carrierDirectory, 'agent', 'primary_skill', 'SKILL.md'),
            root: join(carrierDirectory, 'agent'),
          },
        ],
      }),
    )
  })

  it('resolves every declared Skill and deduplicates their scan roots', () => {
    const [agent] = parseDomainAgentProjection(v2Projection(), [
      {
        package_id: 'mas',
        enabled: true,
        install_path: carrierDirectory,
        provides: {
          skills: [
            { id: 'med-autoscience', path: './skills/med-autoscience' },
            { id: 'medical-writing', path: './skills/medical-writing' },
            { id: 'primary', path: './agent/primary_skill' },
          ],
        },
      },
    ])
    expect(agent?.requiredSkillIds).toEqual(['med-autoscience', 'medical-writing', 'primary'])
    expect(agent?.skillDirectories).toEqual([skillsDirectory, join(carrierDirectory, 'agent')])
    expect(agent?.skills).toHaveLength(3)
  })

  it('never exposes an extension Package as a standard-agent preset', () => {
    expect(parseDomainAgentProjection(projection({ package_role: 'extension' }))).toEqual([])
    expect(
      parseDomainAgentProjection(
        projection({
          package_role: 'extension',
          codex_visible: true,
          readiness: { launch_allowed: true, operational_ready: true },
        }),
      ),
    ).toEqual([])
  })

  it('respects the canonical home shortcut visibility preference', () => {
    const value = projection()
    value.app_state.agent_packages.status_index.packages.mas.home_shortcut_preferences = [
      { shortcut_id: 'research', visible: false },
    ]
    expect(parseDomainAgentProjection(value)).toEqual([])
  })

  it('builds an official preset with the primary Skill and no Package mutation authority', () => {
    const [agent] = parseDomainAgentProjection(projection())
    const definition = domainAgentPresetDefinition(agent!)
    expect(definition.id).toBe('opl-agent-mas')
    expect(definition.name).toBe('Med Auto Science')
    expect(definition.plugins).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'tool-skill', name: '@deepseek-ai/dsh-tool-skill' }),
        expect.objectContaining({
          id: 'skill-filesystem',
          config: { customSkillDirs: [skillsDirectory] },
        }),
      ]),
    )
    const persona = definition.plugins.find((row) => row.id === 'persona')
    expect(JSON.stringify(persona)).toContain('med-autoscience')
    expect(JSON.stringify(persona)).toContain('Do not install, activate, update, repair')
    expect(JSON.stringify(persona)).not.toContain('{{')
  })

  it('composes official session tools without mounting profile management', () => {
    const [agent] = parseDomainAgentProjection(projection())
    const { plugins } = domainAgentPresetDefinition(agent!)
    expect(plugins).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'command-goal', name: '@deepseek-ai/dsh-command-goal' }),
        expect.objectContaining({ id: 'tool-goal', name: '@deepseek-ai/dsh-tool-goal' }),
        expect.objectContaining({
          id: 'planning',
          isolate: { planMode: true },
          config: [expect.objectContaining({ id: 'plan-mode' })],
        }),
        expect.objectContaining({
          id: 'delegation',
          isolate: { workflowEngine: true },
          config: [
            expect.objectContaining({ id: 'tool-subagent-control', config: { interrupt: false } }),
            expect.objectContaining({
              id: 'tool-subagent',
              config: {
                provider: 'spawn',
                toolName: 'subagent',
                modelSelection: true,
                modelDiscovery: true,
              },
            }),
            expect.objectContaining({
              id: 'tool-subagent-fork',
              config: { provider: 'fork', toolName: 'subagent_fork' },
            }),
            expect.objectContaining({ id: 'workflow-ptc', config: { provider: 'spawn' } }),
            expect.objectContaining({ id: 'tool-workflow' }),
          ],
        }),
      ]),
    )
    for (const id of ['tool-schedule', 'tool-plugin-manager', 'tool-plugin-market']) {
      expect(plugins.some((plugin) => plugin.id === id)).toBe(false)
    }
  })
})

describe('DomainAgentPresetService', () => {
  function fixture(): {
    ctx: Context
    registered: Map<string, PresetDefinition>
    disposed: string[]
  } {
    const registered = new Map<string, PresetDefinition>()
    const disposed: string[] = []
    const ctx = {
      agentPresets: {
        list: async () => [...registered.values()].map((item) => ({ id: item.id })),
        register: async (definition: PresetDefinition) => {
          if (registered.has(definition.id)) throw Error('duplicate')
          registered.set(definition.id, definition)
          return async () => {
            disposed.push(definition.id)
            registered.delete(definition.id)
          }
        },
      },
      on: () => undefined,
      effect: () => undefined,
    } as unknown as Context
    return { ctx, registered, disposed }
  }

  async function agent(): Promise<DomainAgentDefinition> {
    const directory = await mkdtemp(join(tmpdir(), 'opl-domain-agent-'))
    cleanups.push(() => rm(directory, { recursive: true, force: true }))
    return {
      packageId: 'mas',
      name: 'Med Auto Science',
      description: '医学研究。',
      shortcutId: 'research',
      visibleEntry: 'med-autoscience',
      requiredSkillIds: ['med-autoscience'],
      installRoot: directory,
      skillsDirectory: directory,
      skillDirectories: [directory],
      skills: [],
    }
  }

  it('registers once, preserves existing user declarations, and disposes removed Agents', async () => {
    const { ctx, registered, disposed } = fixture()
    const service = new DomainAgentPresetService(ctx)
    const definition = await agent()
    await service.refresh(async () => [definition])
    await service.refresh(async () => [definition])
    expect([...registered.keys()]).toEqual(['opl-agent-mas'])
    await service.refresh(async () => [])
    expect(disposed).toEqual(['opl-agent-mas'])
    expect(registered.size).toBe(0)
    expect(domainAgentPresetId('mas')).toBe('opl-agent-mas')
  })

  it('replaces an owned preset when its carrier or Skill definition changes', async () => {
    const { ctx, registered, disposed } = fixture()
    const service = new DomainAgentPresetService(ctx)
    const initial = await agent()
    await service.refresh(async () => [initial])
    const changed = {
      ...initial,
      name: 'Renamed MAS',
      skillsDirectory: await agent().then((row) => row.skillsDirectory),
    }
    await service.refresh(async () => [changed])
    expect(disposed).toEqual(['opl-agent-mas'])
    expect(registered.get('opl-agent-mas')?.name).toBe('Renamed MAS')
  })

  it('does not register presets after the owning plugin is disabled', async () => {
    const { ctx, registered } = fixture()
    let disposeEffect: (() => Promise<void>) | undefined
    ctx.effect = ((callback: () => () => Promise<void>) => {
      disposeEffect = callback()
    }) as Context['effect']
    const service = new DomainAgentPresetService(ctx)
    let resolveRead!: (agents: DomainAgentDefinition[]) => void
    const refreshing = service.refresh(
      () =>
        new Promise<DomainAgentDefinition[]>((resolve) => {
          resolveRead = resolve
        }),
    )
    const disposing = disposeEffect!()
    resolveRead([await agent()])
    await Promise.all([refreshing, disposing])
    expect(registered.size).toBe(0)
  })

  async function v2Install(): Promise<string> {
    const directory = await mkdtemp(join(tmpdir(), 'opl-domain-v2-'))
    cleanups.push(() => rm(directory, { recursive: true, force: true }))
    return directory
  }

  async function writeSkill(directory: string): Promise<void> {
    await mkdir(directory, { recursive: true })
    await writeFile(
      skillFile(directory),
      '---\nname: med-autoscience\ndescription: test skill\n---\n\nBody.\n',
    )
  }

  function v2Agent(install: string, path: string): DomainAgentDefinition {
    const [definition] = parseDomainAgentProjection(v2Projection(), [
      {
        package_id: 'mas',
        enabled: true,
        install_path: install,
        provides: { skills: [{ id: 'med-autoscience', path }] },
      },
    ])
    expect(definition).toBeDefined()
    return definition!
  }

  it('registers a Framework v2 Agent from its declared Skill locations', async () => {
    const install = await v2Install()
    await writeSkill(join(install, 'skills', 'med-autoscience'))
    const definition = v2Agent(install, './skills/med-autoscience')
    const preset = domainAgentPresetDefinition(definition)
    expect(preset.plugins).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'skill-filesystem',
          config: { customSkillDirs: [join(install, 'skills')] },
        }),
      ]),
    )
    const { ctx, registered } = fixture()
    await new DomainAgentPresetService(ctx).refresh(async () => [definition])
    expect(registered.get('opl-agent-mas')).toBeDefined()
  })

  it('registers the agent/primary_skill layout and rejects a missing Skill file', async () => {
    const install = await v2Install()
    await writeSkill(join(install, 'agent', 'primary_skill'))
    const definition = v2Agent(install, './agent/primary_skill')
    expect(definition.skillDirectories).toEqual([join(install, 'agent')])
    const first = fixture()
    await new DomainAgentPresetService(first.ctx).refresh(async () => [definition])
    expect(first.registered.get('opl-agent-mas')).toBeDefined()

    await rm(skillFile(join(install, 'agent', 'primary_skill')))
    const second = fixture()
    await new DomainAgentPresetService(second.ctx).refresh(async () => [definition])
    expect(second.registered.size).toBe(0)
  })

  it('resolves the Skill of a real opl.package.v2 manifest from its declared layout', async () => {
    const install = resolve('tests', 'collaboration', 'fixtures', 'opl-meta-agent')
    const manifest = JSON.parse(await readFile(join(install, 'opl-package.json'), 'utf8')) as {
      provides: unknown
    }
    const identity = 'opl-meta-agent@opl-meta-agent'
    const [definition] = parseDomainAgentProjection(
      v2Projection({
        package_id: 'oma',
        dependency_readiness: { status: 'ready', missing_package_ids: [] },
        installed_carrier_readback: { identity },
        active_installation_id: `carrier:${identity}`,
        active_installation_status: 'active',
        installations: [
          {
            installation_id: `carrier:${identity}`,
            manager: 'codex_plugin_manager',
            mode: 'installed',
            location: install,
            active: true,
            entrypoint_verified: true,
          },
        ],
        home_shortcuts: [
          {
            shortcut_id: 'engineer-agent',
            default_visible: true,
            route: {
              route_kind: 'agent_package_shortcut',
              executor: 'codex_cli',
              codex_visible_entry: 'opl-meta-agent',
            },
          },
        ],
      }),
      [{ package_id: 'oma', enabled: true, install_path: install, provides: manifest.provides }],
    )
    expect(definition).toMatchObject({
      packageId: 'oma',
      requiredSkillIds: ['opl-meta-agent'],
      installRoot: install,
      skillsDirectory: join(install, 'agent'),
      skillDirectories: [join(install, 'agent')],
      skills: [
        {
          id: 'opl-meta-agent',
          kind: 'bundle',
          instructionFile: join(install, 'agent', 'primary_skill', 'SKILL.md'),
          root: join(install, 'agent'),
        },
      ],
    })
    const { ctx, registered } = fixture()
    await new DomainAgentPresetService(ctx).refresh(async () => [definition!])
    expect(registered.get('opl-agent-oma')).toBeDefined()
  })

  it('requires every declared Skill before registering a multi-Skill Agent', async () => {
    const install = await v2Install()
    await writeSkill(join(install, 'skills', 'med-autoscience'))
    await writeSkill(join(install, 'skills', 'medical-writing'))
    const [definition] = parseDomainAgentProjection(v2Projection(), [
      {
        package_id: 'mas',
        enabled: true,
        install_path: install,
        provides: {
          skills: [
            { id: 'med-autoscience', path: './skills/med-autoscience' },
            { id: 'medical-writing', path: './skills/medical-writing' },
          ],
        },
      },
    ])
    expect(definition?.skills).toHaveLength(2)
    const first = fixture()
    await new DomainAgentPresetService(first.ctx).refresh(async () => [definition!])
    expect(first.registered.get('opl-agent-mas')).toBeDefined()

    await rm(skillFile(join(install, 'skills', 'medical-writing')), { force: true })
    const second = fixture()
    await new DomainAgentPresetService(second.ctx).refresh(async () => [definition!])
    expect(second.registered.size).toBe(0)
  })

  it('rejects a declared Skill that escapes the install root through a symlink', async () => {
    const install = await v2Install()
    const outside = await v2Install()
    await writeSkill(join(outside, 'med-autoscience'))
    await mkdir(join(install, 'skills'), { recursive: true })
    await symlink(join(outside, 'med-autoscience'), join(install, 'skills', 'med-autoscience'))
    const definition = v2Agent(install, './skills/med-autoscience')
    const { ctx, registered } = fixture()
    await new DomainAgentPresetService(ctx).refresh(async () => [definition])
    expect(registered.size).toBe(0)
  })

  it('rejects a symlinked scan root outside the install root even when the Skill file links back', async () => {
    const install = await v2Install()
    const outside = await v2Install()
    await writeSkill(join(install, 'real'))
    await writeSkill(join(outside, 'evil'))
    await symlink(outside, join(install, 'skills'))
    await mkdir(join(outside, 'med-autoscience'), { recursive: true })
    await symlink(skillFile(join(install, 'real')), skillFile(join(outside, 'med-autoscience')))
    const definition = v2Agent(install, './skills/med-autoscience')
    const { ctx, registered } = fixture()
    await new DomainAgentPresetService(ctx).refresh(async () => [definition])
    expect(registered.size).toBe(0)
  })

  it('allows a symlinked scan root that resolves inside the install root', async () => {
    const install = await v2Install()
    await writeSkill(join(install, 'real-skills', 'med-autoscience'))
    await symlink(join(install, 'real-skills'), join(install, 'skills'))
    const definition = v2Agent(install, './skills/med-autoscience')
    const { ctx, registered } = fixture()
    await new DomainAgentPresetService(ctx).refresh(async () => [definition])
    expect(registered.get('opl-agent-mas')).toBeDefined()
  })

  it('rejects a v1 skills root that is a symlink outside the carrier root', async () => {
    const install = await v2Install()
    const outside = await v2Install()
    await writeSkill(join(outside, 'med-autoscience'))
    await symlink(outside, join(install, 'skills'))
    const definition: DomainAgentDefinition = {
      ...(await agent()),
      installRoot: install,
      skillsDirectory: join(install, 'skills'),
      skillDirectories: [join(install, 'skills')],
    }
    const { ctx, registered } = fixture()
    await new DomainAgentPresetService(ctx).refresh(async () => [definition])
    expect(registered.size).toBe(0)
  })

  it('still registers a v1 Agent from the conventional skills root', async () => {
    const definition = await agent()
    await writeSkill(join(definition.skillsDirectory, 'med-autoscience'))
    const { ctx, registered } = fixture()
    await new DomainAgentPresetService(ctx).refresh(async () => [definition])
    expect(registered.get('opl-agent-mas')).toBeDefined()
  })
})
