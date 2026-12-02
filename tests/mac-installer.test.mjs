import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const swiftSource = join(repoRoot, 'packaging/installer-mac.swift')
const legacyAppleScript = join(repoRoot, 'packaging/installer.applescript')
const macIconPath = join(repoRoot, 'packaging/installer.icns')
const winIconPath = join(repoRoot, 'packaging/installer.ico')
const nsiPath = join(repoRoot, 'packaging/installer.nsi')
const ps1Path = join(repoRoot, 'installer/install.ps1')

const macSwiftMissing =
  process.platform === 'darwin' && process.arch === 'arm64' && existsSync('/usr/bin/xcrun')
    ? false
    : 'requires macOS arm64 with xcrun swiftc'

test('packaging removes legacy AppleScript and ships valid macOS/Windows installer assets', () => {
  assert.equal(existsSync(legacyAppleScript), false)
  assert.equal(existsSync(swiftSource), true)
  assert.equal(existsSync(macIconPath), true)
  assert.equal(existsSync(winIconPath), true)

  const icns = readFileSync(macIconPath)
  assert.equal(icns.subarray(0, 4).toString('ascii'), 'icns')
  assert.ok(icns.readUInt32BE(4) === icns.length)
  assert.ok(icns.length > 10_000)

  const ico = readFileSync(winIconPath)
  assert.equal(ico.readUInt16LE(0), 0)
  assert.equal(ico.readUInt16LE(2), 1)
  const frameCount = ico.readUInt16LE(4)
  assert.ok(frameCount >= 6, `expected at least 6 icon frames, got ${frameCount}`)

  let seenBmp = 0
  let seenPng256 = false
  for (let i = 0; i < frameCount; i++) {
    const entryOffset = 6 + i * 16
    const rawW = ico.readUInt8(entryOffset)
    const rawH = ico.readUInt8(entryOffset + 1)
    const width = rawW === 0 ? 256 : rawW
    const height = rawH === 0 ? 256 : rawH
    const bytesInRes = ico.readUInt32LE(entryOffset + 8)
    const imageOffset = ico.readUInt32LE(entryOffset + 12)
    assert.ok(imageOffset + bytesInRes <= ico.length)
    const slice = ico.subarray(imageOffset, imageOffset + bytesInRes)
    if (slice.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) {
      if (width === 256 && height === 256) seenPng256 = true
    } else {
      assert.equal(slice.readUInt32LE(0), 40, 'DIB header must be 40-byte BITMAPINFOHEADER')
      assert.equal(slice.readInt32LE(4), width)
      assert.equal(slice.readInt32LE(8), height * 2)
      assert.equal(slice.readUInt16LE(14), 32)
      seenBmp += 1
    }
  }
  assert.ok(seenBmp >= 5, 'expected standard 32-bit BMP DIB frames for NSIS MUI_ICON')
  assert.equal(seenPng256, true, 'expected 256x256 PNG frame in installer.ico')

  const nsi = readFileSync(nsiPath, 'utf8')
  const iconDefIdx = nsi.indexOf('!define MUI_ICON "${ICON}"')
  const welcomeIdx = nsi.indexOf('!insertmacro MUI_PAGE_WELCOME')
  assert.ok(iconDefIdx > 0, 'MUI_ICON must be defined in installer.nsi')
  assert.ok(iconDefIdx < welcomeIdx, 'MUI_ICON must precede MUI_PAGE_WELCOME')
  assert.match(nsi, /nsExec::ExecToLog/)
  assert.match(nsi, /-UnicodeOutput/)

  const ps1 = readFileSync(ps1Path, 'utf8')
  assert.match(ps1, /\[switch\]\$UnicodeOutput/)
  assert.match(ps1, /function Download-OfficialInstaller/)
})

test(
  'Swift parser handles UTF-8 stream splits, stages, curl progress, and kills process groups without leaks',
  { skip: macSwiftMissing },
  () => {
    const scratch = mkdtempSync(join(tmpdir(), 'opl-swift-installer-test-'))
    try {
      const driverPath = join(scratch, 'driver.swift')
      const binaryPath = join(scratch, 'driver')
      writeFileSync(
        driverPath,
        `import Darwin
import Foundation

func assertTrue(_ cond: @autoclosure () -> Bool, _ message: String) {
    if !cond() {
        fputs("ASSERTION FAILED: \\(message)\\n", stderr)
        exit(1)
    }
}

@main
enum OPLInstallerTestDriver {
    static func main() throws {
// 1. StreamLineSplitter: CR, LF, CRLF across chunk boundaries + multi-byte UTF-8 split
do {
    let splitter = StreamLineSplitter()
    var received: [(String, Bool)] = []
    let full = "正在检查\\r\\n第一帧进度\\r第二帧\\n"
    let bytes = Array(full.utf8)
    // Split at odd byte boundaries inside multi-byte UTF-8 and right between CR and LF
    let crIndex = bytes.firstIndex(of: 0x0D)!
    let chunk1 = Data(bytes[0...crIndex])
    let chunk2 = Data(bytes[(crIndex + 1)..<(crIndex + 5)])
    let chunk3 = Data(bytes[(crIndex + 5)..<bytes.count])
    splitter.append(chunk1) { line, isCR in received.append((line, isCR)) }
    splitter.append(chunk2) { line, isCR in received.append((line, isCR)) }
    splitter.append(chunk3) { line, isCR in received.append((line, isCR)) }
    splitter.finish { line, isCR in received.append((line, isCR)) }

    assertTrue(received.count == 3, "expected 3 split lines, got \\(received)")
    assertTrue(received[0].0 == "正在检查" && received[0].1 == true, "chunk1 trailing CR")
    assertTrue(received[1].0 == "第一帧进度" && received[1].1 == true, "inline CR")
    assertTrue(received[2].0 == "第二帧" && received[2].1 == false, "trailing LF")
}

// 2. InstallProgressParser: stage transitions + curl 12-column progress + error summary
do {
    let parser = InstallProgressParser()
    var out = parser.consume(line: "正在检查 DeepSeek 官方桌面更新…", isCarriageReturn: false)
    assertTrue(out.snapshot.stepIndex == 1 && out.snapshot.percent == nil, "step 1")

    out = parser.consume(line: "正在下载官方 DeepSeek Harness 0.2.3-alpha.3…", isCarriageReturn: false)
    assertTrue(out.snapshot.stepIndex == 2 && out.snapshot.percent == nil, "step 2 download init")

    // Curl header should be ignored
    out = parser.consume(line: "  % Total    % Received % Xferd  Average Speed   Time    Time     Time  Current", isCarriageReturn: false)
    assertTrue(out.snapshot.percent == nil && !out.shouldLogToFile, "ignore curl header")

    // Zero-total connecting frame
    out = parser.consume(line: "  0     0    0     0    0     0      0      0 --:--:-- --:--:-- --:--:--     0", isCarriageReturn: true)
    assertTrue(out.snapshot.percent == nil && out.snapshot.detailText.contains("连接"), "curl total=0")

    // Unknown total with received bytes
    out = parser.consume(line: "  0     0    0  512k    0     0   256k      0 --:--:--  0:00:02 --:--:--  256k", isCarriageReturn: true)
    assertTrue(out.snapshot.percent == nil && out.snapshot.detailText.contains("512 KB"), "curl unknown total received")

    // Real progress with ETA and current speed
    out = parser.consume(line: " 42  312M   42  131M    0     0  18.5M      0  0:00:16  0:00:07  0:00:09 20.1M", isCarriageReturn: true)
    assertTrue(out.snapshot.percent == 42.0 && out.snapshot.percentText == "42%", "curl 42%")
    assertTrue(out.snapshot.detailText == "已下载 131 MB / 312 MB · 20.1 MB/s · 剩余 0:00:09", "curl detail: \\(out.snapshot.detailText)")
    assertTrue(out.shouldLogToFile, "25% milestone logged")

    // Current speed = 0 falls back to average speed
    out = parser.consume(line: " 45  312M   45  140M    0     0  17.2M      0  0:00:18  0:00:08  0:00:10     0", isCarriageReturn: true)
    assertTrue(out.snapshot.detailText.contains("17.2 MB/s"), "fallback avg speed")
    assertTrue(!out.shouldLogToFile, "same 25% bucket not duplicated")

    // Checksum resets indeterminate so progress bar does not jump backwards from 100%
    out = parser.consume(line: "正在校验官方安装包完整性…", isCarriageReturn: false)
    assertTrue(out.snapshot.stepIndex == 3 && out.snapshot.percent == nil && out.snapshot.percentText.isEmpty, "step 3 checksum")

    out = parser.consume(line: "正在解压官方 DeepSeek Harness…", isCarriageReturn: false)
    assertTrue(out.snapshot.stepIndex == 3, "step 3 extract")

    out = parser.consume(line: "正在验证官方应用签名并安装桌面…", isCarriageReturn: false)
    assertTrue(out.snapshot.stepIndex == 4, "step 4 codesign")

    out = parser.consume(line: "正在安装 OPL 增强与配置…", isCarriageReturn: false)
    assertTrue(out.snapshot.stepIndex == 5, "step 5 enhancement")

    out = parser.consume(line: "官方安装包校验失败，请删除缓存后重试。", isCarriageReturn: false)
    assertTrue(parser.errorSummary().contains("官方安装包校验失败"), "error summary extracts diagnostic")
}

// 3. ProcessGroupRunner: terminateGroupAndWait kills parent shell + grandchild sleep 60 and runs EXIT trap even when parent ignores SIGTERM
do {
    let previousTerm = Darwin.signal(SIGTERM, SIG_IGN)
    let previousInt = Darwin.signal(SIGINT, SIG_IGN)
    defer {
        _ = Darwin.signal(SIGTERM, previousTerm)
        _ = Darwin.signal(SIGINT, previousInt)
    }

    let tempDir = FileManager.default.temporaryDirectory.appendingPathComponent("pg-test-\\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: tempDir) }

    let pidFile = tempDir.appendingPathComponent("pids.txt").path
    let trapFile = tempDir.appendingPathComponent("cleaned.txt").path
    let logFile = tempDir.appendingPathComponent("install.log").path
    let scriptFile = tempDir.appendingPathComponent("spawn-tree.sh").path

    let script = """
    #!/bin/bash
    cleanup() { echo "CLEANED" > "\\(trapFile)"; }
    trap cleanup EXIT
    trap 'exit 143' TERM
    sleep 60 &
    G1=$!
    (sleep 60) &
    G2=$!
    printf "%s\\n%s\\n%s\\n" "$$" "$G1" "$G2" > "\\(pidFile)"
    echo "TREE_READY"
    wait
    """
    try script.write(toFile: scriptFile, atomically: true, encoding: .utf8)

    let runner = ProcessGroupRunner()
    let readySem = DispatchSemaphore(value: 0)
    let exitSem = DispatchSemaphore(value: 0)
    var exitCode: Int32 = -1

    try runner.start(
        executable: "/bin/bash",
        arguments: [scriptFile],
        logPath: logFile,
        onLine: { line, _ in
            if line.contains("TREE_READY") {
                readySem.signal()
            }
        },
        onExit: { code in
            exitCode = code
            exitSem.signal()
        }
    )

    assertTrue(readySem.wait(timeout: .now() + 5.0) == .success, "tree ready signal")
    let pidText = try String(contentsOfFile: pidFile, encoding: .utf8)
    let pids = pidText.split(separator: "\\n").compactMap { pid_t($0.trimmingCharacters(in: .whitespaces)) }
    assertTrue(pids.count == 3, "expected 3 pids (shell + 2 grandchildren), got \\(pids)")
    for pid in pids {
        assertTrue(Darwin.kill(pid, 0) == 0, "expected pid \\(pid) alive before terminate")
    }

    runner.terminateGroupAndWait(gracePeriod: 1.5)
    assertTrue(exitSem.wait(timeout: .now() + 2.0) == .success, "exit callback after terminate")
    assertTrue(exitCode != 0, "terminated child must have non-zero exit code")
    assertTrue(FileManager.default.fileExists(atPath: trapFile), "child EXIT trap must run even if parent set SIG_IGN")

    for pid in pids {
        let rc = Darwin.kill(pid, 0)
        assertTrue(rc == -1 && errno == ESRCH, "pid \\(pid) must be dead (rc=\\(rc), errno=\\(errno))")
    }
    assertTrue(FileManager.default.fileExists(atPath: logFile), "log file written")
}

// 4. ProcessGroupRunner: SIGKILL escalation kills stubborn SIGTERM-ignoring process
do {
    let tempDir = FileManager.default.temporaryDirectory.appendingPathComponent("pg-kill-\\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: tempDir) }

    let pidFile = tempDir.appendingPathComponent("pid.txt").path
    let scriptFile = tempDir.appendingPathComponent("stubborn.sh").path
    let script = """
    #!/bin/bash
    trap '' TERM
    echo "$$" > "\\(pidFile)"
    echo "STUBBORN_READY"
    while true; do sleep 1; done
    """
    try script.write(toFile: scriptFile, atomically: true, encoding: .utf8)

    let runner = ProcessGroupRunner()
    let readySem = DispatchSemaphore(value: 0)
    let exitSem = DispatchSemaphore(value: 0)
    try runner.start(
        executable: "/bin/bash",
        arguments: [scriptFile],
        logPath: nil,
        onLine: { line, _ in
            if line.contains("STUBBORN_READY") { readySem.signal() }
        },
        onExit: { _ in exitSem.signal() }
    )
    assertTrue(readySem.wait(timeout: .now() + 5.0) == .success, "stubborn ready")
    let pid = pid_t(try String(contentsOfFile: pidFile, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines))!
    runner.terminateGroupAndWait(gracePeriod: 0.4)
    assertTrue(exitSem.wait(timeout: .now() + 2.0) == .success, "stubborn exit callback")
    let rc = Darwin.kill(pid, 0)
    assertTrue(rc == -1 && errno == ESRCH, "stubborn pid must be SIGKILLed")
}

print("ALL_SWIFT_INSTALLER_TESTS_PASSED")
    }
}
`,
      )

      execFileSync(
        '/usr/bin/xcrun',
        [
          'swiftc',
          '-parse-as-library',
          '-swift-version',
          '5',
          '-D',
          'OPL_INSTALLER_TESTING',
          '-framework',
          'AppKit',
          '-framework',
          'Foundation',
          '-o',
          binaryPath,
          swiftSource,
          driverPath,
        ],
        { encoding: 'utf8', stdio: 'pipe' },
      )

      const run = execFileSync(binaryPath, [], { encoding: 'utf8', timeout: 30_000 })
      assert.match(run, /ALL_SWIFT_INSTALLER_TESTS_PASSED/)
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  },
)
