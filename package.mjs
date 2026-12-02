/** Package only an installer and OPL enhancement code, never an official desktop fork. */
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { rmSync, mkdirSync, cpSync, writeFileSync, readFileSync } from 'node:fs'
const root = import.meta.dirname,
  dist = join(root, 'dist'),
  payload = join(dist, 'OPL DSH 一键安装')
const artifact = JSON.parse(readFileSync(join(payload, 'artifact.json'), 'utf8'))
const archive = join(dist, 'OPL-DSH-Enhancements.zip')
rmSync(archive, { force: true })
const pythonCommand = process.platform === 'win32' ? 'py' : 'python3'
const pythonArgs = process.platform === 'win32' ? ['-3'] : []
execFileSync(pythonCommand, [
  ...pythonArgs,
  '-c',
  `import pathlib,sys,zipfile
source=pathlib.Path(sys.argv[1])
with zipfile.ZipFile(sys.argv[2],'w',compression=zipfile.ZIP_DEFLATED) as archive:
 for path in sorted(source.rglob('*')):
  if path.is_file():archive.write(path,str(path.relative_to(source)))
`,
  payload,
  archive,
])
const stage = join(dist, 'dmg-stage')
rmSync(stage, { recursive: true, force: true })
mkdirSync(stage, { recursive: true })
const app = join(stage, '安装 OPL DSH.app')
const contents = join(app, 'Contents')
const macOSDir = join(contents, 'MacOS')
const resourcesDir = join(contents, 'Resources')
mkdirSync(macOSDir, { recursive: true })
mkdirSync(resourcesDir, { recursive: true })
execFileSync(
  '/usr/bin/xcrun',
  [
    'swiftc',
    '-O',
    '-parse-as-library',
    '-swift-version',
    '5',
    '-target',
    'arm64-apple-macosx13.0',
    '-framework',
    'AppKit',
    '-framework',
    'Foundation',
    '-o',
    join(macOSDir, 'OPLDSHInstaller'),
    join(root, 'packaging/installer-mac.swift'),
  ],
  { stdio: 'inherit' },
)
const bundleVersion = artifact.enhancementVersion ?? artifact.version
const escapeXml = (value) =>
  String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
writeFileSync(
  join(contents, 'Info.plist'),
  `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>zh_CN</string>
  <key>CFBundleDisplayName</key>
  <string>安装 OPL DSH</string>
  <key>CFBundleExecutable</key>
  <string>OPLDSHInstaller</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundleIdentifier</key>
  <string>com.onepersonlab.opl-dsh.installer</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>安装 OPL DSH</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${escapeXml(bundleVersion)}</string>
  <key>CFBundleVersion</key>
  <string>${escapeXml(bundleVersion)}</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSRequiresAquaSystemAppearance</key>
  <false/>
</dict>
</plist>
`,
)
cpSync(join(root, 'packaging/installer.icns'), join(resourcesDir, 'AppIcon.icns'))
cpSync(payload, join(resourcesDir, 'payload'), { recursive: true })
// Seal the outer app bundle only (never --deep, which would mutate payload/skill/coordinator/macos-process).
execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', app])
// This small app is only the installer. The downloaded desktop keeps DeepSeek's identity/signature.
writeFileSync(
  join(stage, '安装说明.txt'),
  '打开“安装 OPL DSH”即可联网安装最新官方桌面及 OPL 增强。首次需要下载约 300 MB。\n安装后从用户“应用程序”目录打开 DeepSeek Harness。\n若 macOS 阻止未签名安装器，请在系统设置 → 隐私与安全性允许本次打开。\n',
)
execFileSync('/usr/bin/hdiutil', [
  'create',
  '-quiet',
  '-volname',
  'OPL DSH',
  '-srcfolder',
  stage,
  '-format',
  'UDZO',
  '-ov',
  join(dist, 'OPL-DSH-Installer-mac-arm64.dmg'),
])
execFileSync('makensis', [
  '-V2',
  `-DNUMERIC_VERSION=${artifact.officialVersion.split('-')[0]}.0`,
  `-DOFFICIAL_VERSION=${artifact.officialVersion}`,
  `-DICON=${join(root, 'packaging/installer.ico')}`,
  `-DPAYLOAD=${payload}`,
  `-DOUTPUT=${join(dist, 'OPL-DSH-Installer-windows-x64.exe')}`,
  join(root, 'packaging/installer.nsi'),
])
for (const name of [
  'OPL-DSH-Installer-mac-arm64.dmg',
  'OPL-DSH-Installer-windows-x64.exe',
  'OPL-DSH-Enhancements.zip',
])
  console.log(join(dist, name))
