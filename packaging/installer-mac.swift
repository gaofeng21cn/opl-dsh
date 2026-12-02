import AppKit
import Darwin
import Foundation

// MARK: - Stream Line Splitter

final class StreamLineSplitter {
    private var buffer = Data()
    private var pendingTrailingCR = false

    func append(_ chunk: Data, handler: (String, Bool) -> Void) {
        guard !chunk.isEmpty else { return }
        var startOffset = 0
        if pendingTrailingCR {
            pendingTrailingCR = false
            if chunk.first == 0x0A {
                startOffset = 1
            }
        }
        if startOffset < chunk.count {
            buffer.append(chunk.subdata(in: startOffset..<chunk.count))
        }

        var cursor = 0
        while cursor < buffer.count {
            let byte = buffer[cursor]
            if byte == 0x0A {
                let lineData = buffer.subdata(in: 0..<cursor)
                let line = String(decoding: lineData, as: UTF8.self)
                buffer.removeSubrange(0..<(cursor + 1))
                cursor = 0
                handler(line, false)
            } else if byte == 0x0D {
                let lineData = buffer.subdata(in: 0..<cursor)
                let line = String(decoding: lineData, as: UTF8.self)
                let nextIndex = cursor + 1
                if nextIndex < buffer.count {
                    let isCRLF = buffer[nextIndex] == 0x0A
                    buffer.removeSubrange(0..<(isCRLF ? nextIndex + 1 : nextIndex))
                    cursor = 0
                    handler(line, !isCRLF)
                } else {
                    buffer.removeAll(keepingCapacity: true)
                    pendingTrailingCR = true
                    cursor = 0
                    handler(line, true)
                    break
                }
            } else {
                cursor += 1
            }
        }
    }

    func finish(handler: (String, Bool) -> Void) {
        pendingTrailingCR = false
        guard !buffer.isEmpty else { return }
        let line = String(decoding: buffer, as: UTF8.self)
        buffer.removeAll(keepingCapacity: false)
        handler(line, false)
    }
}

// MARK: - Progress & Error Parser

struct InstallProgressSnapshot: Equatable {
    var stepIndex: Int
    var totalSteps: Int
    var headline: String
    var stageText: String
    var detailText: String
    var percent: Double?
    var percentText: String
    var isCompleted: Bool

    static let initial = InstallProgressSnapshot(
        stepIndex: 1,
        totalSteps: 5,
        headline: "正在安装 OPL DSH",
        stageText: "正在准备安装环境…",
        detailText: "检查官方最新桌面、下载并安装增强。首次下载可能需要几分钟。",
        percent: nil,
        percentText: "",
        isCompleted: false
    )
}

final class InstallProgressParser {
    private(set) var snapshot: InstallProgressSnapshot = .initial
    private var recentNonProgressLines: [String] = []
    private var lastLoggedMilestone: Int = -1

    @discardableResult
    func consume(line rawLine: String, isCarriageReturn: Bool) -> (snapshot: InstallProgressSnapshot, shouldLogToFile: Bool) {
        let trimmed = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            return (snapshot, false)
        }

        if Self.isCurlHeader(trimmed) {
            return (snapshot, false)
        }

        if let curlUpdate = Self.parseCurlProgressLine(trimmed) {
            if snapshot.stepIndex < 2 {
                snapshot.stepIndex = 2
                snapshot.stageText = "正在下载官方 DeepSeek Harness…"
            }
            snapshot.percent = curlUpdate.percent
            snapshot.percentText = curlUpdate.percentText
            snapshot.detailText = curlUpdate.detailText

            var shouldLog = false
            if let pct = curlUpdate.percent {
                let intPct = Int(pct.rounded(.down))
                let bucket = intPct >= 100 ? 100 : (intPct / 25) * 25
                if bucket > lastLoggedMilestone && bucket > 0 {
                    lastLoggedMilestone = bucket
                    shouldLog = true
                }
            }
            return (snapshot, shouldLog)
        }

        if !isCarriageReturn {
            recentNonProgressLines.append(trimmed)
            if recentNonProgressLines.count > 24 {
                recentNonProgressLines.removeFirst(recentNonProgressLines.count - 24)
            }
        }

        applyStageLine(trimmed)
        return (snapshot, !isCarriageReturn)
    }

    func errorSummary() -> String {
        let priorityTokens = [
            "请先退出",
            "另一个安装过程",
            "Apple Silicon",
            "无效",
            "校验失败",
            "不符",
            "缺少",
            "失败",
            "无法",
            "警告",
            "Error:",
            "error:",
            "curl:",
            "hdiutil:",
            "codesign",
            "spctl",
            "ditto:",
        ]
        let stageInfoPrefixes = [
            "正在检查 DeepSeek",
            "已安装官方 DeepSeek",
            "已命中本地缓存",
            "正在下载官方 DeepSeek",
            "正在校验官方安装包完整性",
            "正在解压官方 DeepSeek",
            "正在验证官方应用签名并安装桌面",
            "正在安装 OPL 增强与配置",
            "官方桌面和 OPL 增强已安装",
        ]

        let candidates = recentNonProgressLines.filter { line in
            !stageInfoPrefixes.contains { prefix in line.contains(prefix) }
        }
        let matched = candidates.filter { line in
            priorityTokens.contains { token in line.contains(token) }
        }
        let chosen = (matched.isEmpty ? candidates : matched).suffix(2)
        if !chosen.isEmpty {
            return chosen.joined(separator: "\n")
        }
        return "安装未完成。请先退出已打开的 DeepSeek Harness，再检查网络连接后重试。"
    }

    private func applyStageLine(_ line: String) {
        if line.contains("正在检查 DeepSeek 官方桌面更新") {
            snapshot.stepIndex = 1
            snapshot.stageText = line
            snapshot.detailText = "正在读取官方更新清单并验证安全信息…"
            snapshot.percent = nil
            snapshot.percentText = ""
        } else if line.contains("已安装官方 DeepSeek Harness") {
            snapshot.stepIndex = 2
            snapshot.stageText = "已安装最新官方桌面，跳过下载"
            snapshot.detailText = line
            snapshot.percent = nil
            snapshot.percentText = ""
        } else if line.contains("已命中本地缓存") {
            snapshot.stepIndex = 2
            snapshot.stageText = "已命中本地安装包缓存"
            snapshot.detailText = line
            snapshot.percent = nil
            snapshot.percentText = ""
        } else if line.contains("正在下载官方 DeepSeek Harness") {
            snapshot.stepIndex = 2
            snapshot.stageText = line
            snapshot.detailText = "正在连接下载服务器…"
            snapshot.percent = nil
            snapshot.percentText = ""
            lastLoggedMilestone = -1
        } else if line.contains("正在校验官方安装包完整性") {
            snapshot.stepIndex = 3
            snapshot.stageText = "正在校验官方安装包完整性…"
            snapshot.detailText = "正在核验官方安装包 SHA-512 摘要…"
            snapshot.percent = nil
            snapshot.percentText = ""
        } else if line.contains("正在解压官方 DeepSeek Harness") {
            snapshot.stepIndex = 3
            snapshot.stageText = "正在解压官方 DeepSeek Harness…"
            snapshot.detailText = "正在挂载并复制官方应用，请稍候…"
            snapshot.percent = nil
            snapshot.percentText = ""
        } else if line.contains("正在验证官方应用签名并安装桌面") {
            snapshot.stepIndex = 4
            snapshot.stageText = "正在验证官方应用签名并安装桌面…"
            snapshot.detailText = "正在验证 DeepSeek 官方代码签名与系统信任…"
            snapshot.percent = nil
            snapshot.percentText = ""
        } else if line.contains("正在安装 OPL 增强与配置") {
            snapshot.stepIndex = 5
            snapshot.stageText = "正在安装 OPL 增强与配置…"
            snapshot.detailText = "正在配置 OPL Gateway 插件与 Codex 协作环境…"
            snapshot.percent = nil
            snapshot.percentText = ""
        } else if line.contains("官方桌面和 OPL 增强已安装") {
            snapshot.stepIndex = 5
            snapshot.headline = "OPL DSH 安装完成"
            snapshot.stageText = line
            snapshot.detailText = "OPL DSH 已安装就绪。"
            snapshot.percent = 100.0
            snapshot.percentText = "100%"
            snapshot.isCompleted = true
        }
    }

    private struct CurlUpdate {
        let percent: Double?
        let percentText: String
        let detailText: String
    }

    private static func isCurlHeader(_ line: String) -> Bool {
        if line.contains("% Total") && line.contains("% Received") {
            return true
        }
        if line.contains("Dload") && line.contains("Upload") && line.contains("Speed") {
            return true
        }
        return false
    }

    private static func parseCurlProgressLine(_ line: String) -> CurlUpdate? {
        let tokens = line.split(whereSeparator: { $0 == " " || $0 == "\t" }).map(String.init)
        guard tokens.count == 12 else { return nil }
        guard let pct = Int(tokens[0]), (0...100).contains(pct) else { return nil }
        guard isSizeToken(tokens[1]), isSizeToken(tokens[3]), isSizeToken(tokens[6]), isSizeToken(tokens[11]) else {
            return nil
        }

        let totalRaw = tokens[1]
        let receivedRaw = tokens[3]
        let avgSpeedRaw = tokens[6]
        let timeLeftRaw = tokens[10]
        let curSpeedRaw = tokens[11]

        if totalRaw == "0" {
            if receivedRaw != "0" {
                let receivedText = formatCurlSize(receivedRaw)
                let speedToken = (curSpeedRaw == "0" || curSpeedRaw == "0.0") ? avgSpeedRaw : curSpeedRaw
                let speedText = (speedToken == "0" || speedToken == "0.0")
                    ? "计算速率中…"
                    : "\(formatCurlSize(speedToken))/s"
                return CurlUpdate(
                    percent: nil,
                    percentText: "",
                    detailText: "已下载 \(receivedText) · \(speedText)"
                )
            }
            return CurlUpdate(
                percent: nil,
                percentText: "",
                detailText: "正在连接下载服务器…"
            )
        }

        let receivedText = formatCurlSize(receivedRaw)
        let totalText = formatCurlSize(totalRaw)
        let speedToken = (curSpeedRaw == "0" || curSpeedRaw == "0.0") ? avgSpeedRaw : curSpeedRaw
        let speedText = (speedToken == "0" || speedToken == "0.0")
            ? "计算速率中…"
            : "\(formatCurlSize(speedToken))/s"

        var detail = "已下载 \(receivedText) / \(totalText) · \(speedText)"
        if timeLeftRaw != "--:--:--" && timeLeftRaw != "0:00:00" && !timeLeftRaw.isEmpty {
            detail += " · 剩余 \(timeLeftRaw)"
        }

        return CurlUpdate(
            percent: Double(pct),
            percentText: "\(pct)%",
            detailText: detail
        )
    }

    private static func isSizeToken(_ token: String) -> Bool {
        if token == "0" { return true }
        guard !token.isEmpty else { return false }
        var body = Substring(token)
        if let last = body.last, "kKMGT".contains(last) {
            body = body.dropLast()
        }
        guard !body.isEmpty else { return false }
        var seenDot = false
        for ch in body {
            if ch == "." {
                if seenDot { return false }
                seenDot = true
            } else if !ch.isASCII || !ch.isNumber {
                return false
            }
        }
        return true
    }

    static func formatCurlSize(_ raw: String) -> String {
        guard !raw.isEmpty else { return "0 B" }
        if let suffix = raw.last, "kKMGT".contains(suffix) {
            let numberPart = String(raw.dropLast())
            switch suffix {
            case "k", "K": return "\(numberPart) KB"
            case "M": return "\(numberPart) MB"
            case "G": return "\(numberPart) GB"
            case "T": return "\(numberPart) TB"
            default: break
            }
        }
        if let bytes = Double(raw) {
            if bytes < 1024 {
                return "\(Int(bytes)) B"
            } else if bytes < 1024 * 1024 {
                return String(format: "%.1f KB", bytes / 1024.0)
            } else if bytes < 1024 * 1024 * 1024 {
                return String(format: "%.1f MB", bytes / (1024.0 * 1024.0))
            } else {
                return String(format: "%.2f GB", bytes / (1024.0 * 1024.0 * 1024.0))
            }
        }
        return raw
    }
}

// MARK: - Process Group Runner

final class ProcessGroupRunner {
    struct LaunchResult {
        let exitCode: Int32
    }

    private let stateLock = NSLock()
    private let exitSemaphore = DispatchSemaphore(value: 0)
    private let readQueue = DispatchQueue(label: "com.onepersonlab.opl-dsh.installer.read")
    private let waitQueue = DispatchQueue(label: "com.onepersonlab.opl-dsh.installer.wait")

    private var childPid: pid_t = 0
    private var pgid: pid_t = 0
    private var hasExited = false
    private var terminateRequested = false
    private var logHandle: FileHandle?

    var isRunning: Bool {
        stateLock.lock()
        defer { stateLock.unlock() }
        return childPid > 0 && !hasExited
    }

    func start(
        executable: String,
        arguments: [String],
        environment: [String: String]? = nil,
        logPath: String?,
        onLine: @escaping (String, Bool) -> Void,
        onExit: @escaping (Int32) -> Void
    ) throws {
        var pipeFds: [Int32] = [0, 0]
        guard Darwin.pipe(&pipeFds) == 0 else {
            throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
        }
        let readFd = pipeFds[0]
        let writeFd = pipeFds[1]
        _ = fcntl(readFd, F_SETFD, FD_CLOEXEC)

        var fileActions: posix_spawn_file_actions_t?
        posix_spawn_file_actions_init(&fileActions)
        defer { posix_spawn_file_actions_destroy(&fileActions) }
        posix_spawn_file_actions_addopen(&fileActions, STDIN_FILENO, "/dev/null", O_RDONLY, 0)
        posix_spawn_file_actions_addclose(&fileActions, readFd)
        posix_spawn_file_actions_adddup2(&fileActions, writeFd, STDOUT_FILENO)
        posix_spawn_file_actions_adddup2(&fileActions, writeFd, STDERR_FILENO)
        if writeFd > STDERR_FILENO {
            posix_spawn_file_actions_addclose(&fileActions, writeFd)
        }

        var attr: posix_spawnattr_t?
        posix_spawnattr_init(&attr)
        defer { posix_spawnattr_destroy(&attr) }
        var defaultSignals = sigset_t()
        sigfillset(&defaultSignals)
        var emptyMask = sigset_t()
        sigemptyset(&emptyMask)
        posix_spawnattr_setflags(
            &attr,
            Int16(POSIX_SPAWN_SETPGROUP | POSIX_SPAWN_SETSIGDEF | POSIX_SPAWN_SETSIGMASK)
        )
        posix_spawnattr_setpgroup(&attr, 0)
        posix_spawnattr_setsigdefault(&attr, &defaultSignals)
        posix_spawnattr_setsigmask(&attr, &emptyMask)

        var envMap = environment ?? ProcessInfo.processInfo.environment
        if envMap["PATH"] == nil || envMap["PATH"]?.isEmpty == true {
            envMap["PATH"] = "/usr/bin:/bin:/usr/sbin:/sbin"
        }
        envMap["TERM"] = envMap["TERM"] ?? "dumb"

        let argvStrings = [executable] + arguments
        let envStrings = envMap.map { "\($0.key)=\($0.value)" }

        var cArgv: [UnsafeMutablePointer<CChar>?] = argvStrings.map { strdup($0) }
        cArgv.append(nil)
        var cEnvp: [UnsafeMutablePointer<CChar>?] = envStrings.map { strdup($0) }
        cEnvp.append(nil)

        defer {
            for ptr in cArgv { free(ptr) }
            for ptr in cEnvp { free(ptr) }
        }

        var spawnedPid: pid_t = 0
        let spawnStatus = cArgv.withUnsafeMutableBufferPointer { argvBuf in
            cEnvp.withUnsafeMutableBufferPointer { envpBuf in
                posix_spawn(
                    &spawnedPid,
                    executable,
                    &fileActions,
                    &attr,
                    argvBuf.baseAddress,
                    envpBuf.baseAddress
                )
            }
        }

        Darwin.close(writeFd)

        guard spawnStatus == 0, spawnedPid > 0 else {
            Darwin.close(readFd)
            throw NSError(domain: NSPOSIXErrorDomain, code: Int(spawnStatus))
        }

        stateLock.lock()
        childPid = spawnedPid
        pgid = spawnedPid
        hasExited = false
        if let logPath {
            let logURL = URL(fileURLWithPath: logPath)
            try? FileManager.default.createDirectory(
                at: logURL.deletingLastPathComponent(),
                withIntermediateDirectories: true
            )
            if !FileManager.default.fileExists(atPath: logPath) {
                FileManager.default.createFile(atPath: logPath, contents: nil)
            }
            if let handle = try? FileHandle(forWritingTo: logURL) {
                _ = try? handle.seekToEnd()
                let header = "\n=== OPL DSH Install (\(ISO8601DateFormatter().string(from: Date()))) ===\n"
                if let data = header.data(using: .utf8) {
                    try? handle.write(contentsOf: data)
                }
                logHandle = handle
            }
        }
        stateLock.unlock()

        let readerDone = DispatchGroup()
        readerDone.enter()

        readQueue.async { [weak self] in
            let splitter = StreamLineSplitter()
            var buffer = [UInt8](repeating: 0, count: 8192)
            while true {
                let count = Darwin.read(readFd, &buffer, buffer.count)
                if count > 0 {
                    let data = Data(buffer[0..<count])
                    splitter.append(data) { line, isCR in
                        onLine(line, isCR)
                    }
                } else if count == 0 {
                    break
                } else {
                    if errno == EINTR { continue }
                    break
                }
            }
            Darwin.close(readFd)
            splitter.finish { line, isCR in
                onLine(line, isCR)
            }
            self?.closeLogHandle()
            readerDone.leave()
        }

        waitQueue.async { [weak self] in
            guard let self else { return }
            var status: Int32 = 0
            while true {
                let waited = Darwin.waitpid(spawnedPid, &status, 0)
                if waited == -1 && errno == EINTR { continue }
                break
            }

            let exitCode: Int32
            if Self.wifexited(status) {
                exitCode = Self.wexitstatus(status)
            } else if Self.wifsignaled(status) {
                exitCode = 128 + Self.wtermsig(status)
            } else {
                exitCode = 1
            }

            self.stateLock.lock()
            self.hasExited = true
            self.stateLock.unlock()
            self.exitSemaphore.signal()

            // Wait for pipe EOF so UI/logs see every final line before exit callback runs.
            readerDone.wait()
            onExit(exitCode)
        }
    }

    func appendLog(_ line: String) {
        stateLock.lock()
        defer { stateLock.unlock() }
        guard let logHandle, let data = (line + "\n").data(using: .utf8) else { return }
        try? logHandle.write(contentsOf: data)
    }

    private func closeLogHandle() {
        stateLock.lock()
        let handle = logHandle
        logHandle = nil
        stateLock.unlock()
        try? handle?.close()
    }

    func terminateGroupAndWait(gracePeriod: TimeInterval = 2.0) {
        stateLock.lock()
        let targetPgid = pgid
        let pid = childPid
        let alreadyExited = hasExited
        if pid <= 0 {
            stateLock.unlock()
            return
        }
        let alreadyRequested = terminateRequested
        terminateRequested = true
        stateLock.unlock()

        if !alreadyExited && !alreadyRequested {
            _ = Darwin.kill(-targetPgid, SIGTERM)
        } else if Self.isProcessGroupAlive(targetPgid) {
            _ = Darwin.kill(-targetPgid, SIGTERM)
        }

        let deadline = Date().addingTimeInterval(gracePeriod)
        while Date() < deadline {
            stateLock.lock()
            let exitedNow = hasExited
            stateLock.unlock()
            if exitedNow && !Self.isProcessGroupAlive(targetPgid) {
                return
            }
            _ = exitSemaphore.wait(timeout: .now() + 0.05)
        }

        if Self.isProcessGroupAlive(targetPgid) || !isExited() {
            _ = Darwin.kill(-targetPgid, SIGKILL)
            let killDeadline = Date().addingTimeInterval(0.6)
            while Date() < killDeadline {
                if isExited() && !Self.isProcessGroupAlive(targetPgid) {
                    break
                }
                _ = exitSemaphore.wait(timeout: .now() + 0.05)
            }
        }
    }

    private func isExited() -> Bool {
        stateLock.lock()
        defer { stateLock.unlock() }
        return hasExited
    }

    static func isProcessGroupAlive(_ pgid: pid_t) -> Bool {
        guard pgid > 0 else { return false }
        if Darwin.kill(-pgid, 0) == 0 {
            return true
        }
        return errno != ESRCH
    }

    private static func wifexited(_ status: Int32) -> Bool {
        (status & 0x7f) == 0
    }

    private static func wexitstatus(_ status: Int32) -> Int32 {
        (status >> 8) & 0xff
    }

    private static func wifsignaled(_ status: Int32) -> Bool {
        let low = status & 0x7f
        return low != 0 && low != 0x7f
    }

    private static func wtermsig(_ status: Int32) -> Int32 {
        status & 0x7f
    }
}

// MARK: - AppKit Single-Window UI Controller

#if !OPL_INSTALLER_TESTING
final class InstallerWindow: NSWindow {
    var onCancelRequested: (() -> Void)?

    override func cancelOperation(_ sender: Any?) {
        onCancelRequested?()
    }
}

final class InstallerWindowController: NSObject, NSApplicationDelegate, NSWindowDelegate {
    private let runner = ProcessGroupRunner()
    private let parser = InstallProgressParser()
    private let logPath: String
    private let scriptPath: String

    private var window: InstallerWindow!
    private var iconView: NSImageView!
    private var headlineLabel: NSTextField!
    private var stepBadgeLabel: NSTextField!
    private var stageLabel: NSTextField!
    private var progressIndicator: NSProgressIndicator!
    private var detailLabel: NSTextField!
    private var percentLabel: NSTextField!
    private var secondaryButton: NSButton!
    private var primaryButton: NSButton!

    private var isInErrorState = false
    private var isStopping = false
    private var isFinished = false
    private var sigintSource: DispatchSourceSignal?
    private var sigtermSource: DispatchSourceSignal?

    override init() {
        let env = ProcessInfo.processInfo.environment
        if let customLog = env["OPL_INSTALLER_LOG"], !customLog.isEmpty {
            self.logPath = customLog
        } else if let homeEnv = env["HOME"], !homeEnv.isEmpty {
            self.logPath = URL(fileURLWithPath: homeEnv)
                .appendingPathComponent("Library/Logs/OPL-DSH-Install.log").path
        } else {
            self.logPath = FileManager.default.homeDirectoryForCurrentUser
                .appendingPathComponent("Library/Logs/OPL-DSH-Install.log").path
        }

        if let resPath = Bundle.main.resourcePath {
            self.scriptPath = URL(fileURLWithPath: resPath)
                .appendingPathComponent("payload/install.command").path
        } else {
            self.scriptPath = ""
        }
        super.init()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        signal(SIGPIPE, SIG_IGN)
        setupMenu()
        buildWindow()
        installSignalHandlers()
        NSApp.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
        startInstallation()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if runner.isRunning && !isStopping {
            isStopping = true
            updateStoppingUI()
            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                self?.runner.terminateGroupAndWait()
                DispatchQueue.main.async {
                    NSApp.reply(toApplicationShouldTerminate: true)
                }
            }
            return .terminateLater
        }
        return .terminateNow
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        if isInErrorState || isFinished {
            terminateCleanly()
            return true
        }
        if runner.isRunning {
            stopAndExit()
            return false
        }
        terminateCleanly()
        return true
    }

    private func setupMenu() {
        let mainMenu = NSMenu()
        let appItem = NSMenuItem()
        mainMenu.addItem(appItem)
        let appMenu = NSMenu()
        appMenu.addItem(
            withTitle: "退出 OPL DSH 安装器",
            action: #selector(NSApplication.terminate(_:)),
            keyEquivalent: "q"
        )
        appItem.submenu = appMenu
        NSApp.mainMenu = mainMenu
    }

    private func buildWindow() {
        window = InstallerWindow(
            contentRect: NSRect(x: 0, y: 0, width: 472, height: 170),
            styleMask: [.titled, .closable, .miniaturizable],
            backing: .buffered,
            defer: false
        )
        window.title = "OPL DSH"
        window.isReleasedWhenClosed = false
        window.delegate = self
        window.onCancelRequested = { [weak self] in
            guard let self else { return }
            if self.isInErrorState || self.isFinished {
                self.terminateCleanly()
            }
        }
        window.center()

        let contentView = NSView()
        contentView.translatesAutoresizingMaskIntoConstraints = false
        window.contentView = contentView

        iconView = NSImageView()
        iconView.translatesAutoresizingMaskIntoConstraints = false
        iconView.imageScaling = .scaleProportionallyUpOrDown
        iconView.image = NSApp.applicationIconImage

        headlineLabel = NSTextField(labelWithString: InstallProgressSnapshot.initial.headline)
        headlineLabel.translatesAutoresizingMaskIntoConstraints = false
        headlineLabel.font = NSFont.systemFont(ofSize: 14, weight: .semibold)
        headlineLabel.textColor = .labelColor

        stepBadgeLabel = NSTextField(labelWithString: "步骤 1/5")
        stepBadgeLabel.translatesAutoresizingMaskIntoConstraints = false
        stepBadgeLabel.font = NSFont.monospacedDigitSystemFont(ofSize: 11, weight: .medium)
        stepBadgeLabel.textColor = .secondaryLabelColor
        stepBadgeLabel.alignment = .right
        stepBadgeLabel.setContentHuggingPriority(.required, for: .horizontal)

        let titleRow = NSStackView(views: [headlineLabel, stepBadgeLabel])
        titleRow.translatesAutoresizingMaskIntoConstraints = false
        titleRow.orientation = .horizontal
        titleRow.alignment = .firstBaseline
        titleRow.distribution = .fill

        stageLabel = NSTextField(wrappingLabelWithString: InstallProgressSnapshot.initial.stageText)
        stageLabel.translatesAutoresizingMaskIntoConstraints = false
        stageLabel.font = NSFont.systemFont(ofSize: 12, weight: .regular)
        stageLabel.textColor = .secondaryLabelColor
        stageLabel.maximumNumberOfLines = 4
        stageLabel.isSelectable = true

        progressIndicator = NSProgressIndicator()
        progressIndicator.translatesAutoresizingMaskIntoConstraints = false
        progressIndicator.style = .bar
        progressIndicator.minValue = 0
        progressIndicator.maxValue = 100
        progressIndicator.isIndeterminate = true
        progressIndicator.startAnimation(nil)

        detailLabel = NSTextField(wrappingLabelWithString: InstallProgressSnapshot.initial.detailText)
        detailLabel.translatesAutoresizingMaskIntoConstraints = false
        detailLabel.font = NSFont.monospacedDigitSystemFont(ofSize: 11, weight: .regular)
        detailLabel.textColor = .tertiaryLabelColor
        detailLabel.maximumNumberOfLines = 2
        detailLabel.isSelectable = true

        percentLabel = NSTextField(labelWithString: "")
        percentLabel.translatesAutoresizingMaskIntoConstraints = false
        percentLabel.font = NSFont.monospacedDigitSystemFont(ofSize: 11, weight: .medium)
        percentLabel.textColor = .secondaryLabelColor
        percentLabel.alignment = .right
        percentLabel.setContentHuggingPriority(.required, for: .horizontal)
        percentLabel.setContentCompressionResistancePriority(.required, for: .horizontal)

        let detailRow = NSStackView(views: [detailLabel, percentLabel])
        detailRow.translatesAutoresizingMaskIntoConstraints = false
        detailRow.orientation = .horizontal
        detailRow.alignment = .top
        detailRow.spacing = 8

        secondaryButton = NSButton(title: "查看日志", target: self, action: #selector(revealLog))
        secondaryButton.translatesAutoresizingMaskIntoConstraints = false
        secondaryButton.bezelStyle = .rounded
        secondaryButton.isHidden = true

        primaryButton = NSButton(title: "停止", target: self, action: #selector(primaryActionPressed))
        primaryButton.translatesAutoresizingMaskIntoConstraints = false
        primaryButton.bezelStyle = .rounded

        let buttonRow = NSStackView(views: [NSView(), secondaryButton, primaryButton])
        buttonRow.translatesAutoresizingMaskIntoConstraints = false
        buttonRow.orientation = .horizontal
        buttonRow.alignment = .centerY
        buttonRow.spacing = 8

        let rightColumn = NSStackView(views: [
            titleRow,
            stageLabel,
            progressIndicator,
            detailRow,
            buttonRow,
        ])
        rightColumn.translatesAutoresizingMaskIntoConstraints = false
        rightColumn.orientation = .vertical
        rightColumn.alignment = .leading
        rightColumn.spacing = 8
        rightColumn.setCustomSpacing(10, after: detailRow)

        contentView.addSubview(iconView)
        contentView.addSubview(rightColumn)

        NSLayoutConstraint.activate([
            contentView.widthAnchor.constraint(equalToConstant: 472),

            iconView.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: 20),
            iconView.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 20),
            iconView.widthAnchor.constraint(equalToConstant: 56),
            iconView.heightAnchor.constraint(equalToConstant: 56),

            rightColumn.leadingAnchor.constraint(equalTo: iconView.trailingAnchor, constant: 16),
            rightColumn.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -20),
            rightColumn.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 18),
            rightColumn.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -18),

            titleRow.widthAnchor.constraint(equalTo: rightColumn.widthAnchor),
            stageLabel.widthAnchor.constraint(equalTo: rightColumn.widthAnchor),
            progressIndicator.widthAnchor.constraint(equalTo: rightColumn.widthAnchor),
            detailRow.widthAnchor.constraint(equalTo: rightColumn.widthAnchor),
            buttonRow.widthAnchor.constraint(equalTo: rightColumn.widthAnchor),
        ])
    }

    private func installSignalHandlers() {
        Darwin.signal(SIGINT, SIG_IGN)
        Darwin.signal(SIGTERM, SIG_IGN)

        let intSrc = DispatchSource.makeSignalSource(signal: SIGINT, queue: .global(qos: .userInitiated))
        intSrc.setEventHandler { [weak self] in
            self?.terminateFromSignal()
        }
        intSrc.resume()
        sigintSource = intSrc

        let termSrc = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .global(qos: .userInitiated))
        termSrc.setEventHandler { [weak self] in
            self?.terminateFromSignal()
        }
        termSrc.resume()
        sigtermSource = termSrc
    }

    private func terminateFromSignal() {
        DispatchQueue.main.async { [weak self] in
            guard let self, !self.isStopping else { return }
            self.isStopping = true
            self.updateStoppingUI()
        }
        runner.terminateGroupAndWait()
        DispatchQueue.main.async { [weak self] in
            self?.terminateCleanly()
        }
    }

    private func startInstallation() {
        guard !scriptPath.isEmpty, FileManager.default.isExecutableFile(atPath: scriptPath) || FileManager.default.fileExists(atPath: scriptPath) else {
            showErrorState(summary: "安装包缺少启动脚本 install.command。")
            return
        }

        do {
            try runner.start(
                executable: "/bin/bash",
                arguments: [scriptPath],
                logPath: logPath,
                onLine: { [weak self] line, isCR in
                    guard let self else { return }
                    DispatchQueue.main.async {
                        guard !self.isStopping && !self.isInErrorState else { return }
                        let result = self.parser.consume(line: line, isCarriageReturn: isCR)
                        if result.shouldLogToFile {
                            self.runner.appendLog(line.trimmingCharacters(in: .whitespacesAndNewlines))
                        }
                        self.applySnapshot(result.snapshot)
                    }
                },
                onExit: { [weak self] exitCode in
                    guard let self else { return }
                    DispatchQueue.global(qos: .userInitiated).async {
                        if exitCode != 0 {
                            self.runner.terminateGroupAndWait()
                        }
                        DispatchQueue.main.async {
                            if self.isStopping {
                                self.terminateCleanly()
                                return
                            }
                            if exitCode == 0 {
                                self.handleSuccess()
                            } else {
                                self.showErrorState(summary: self.parser.errorSummary())
                            }
                        }
                    }
                }
            )
        } catch {
            showErrorState(summary: "无法启动安装进程：\(error.localizedDescription)")
        }
    }

    private func applySnapshot(_ snap: InstallProgressSnapshot) {
        headlineLabel.stringValue = snap.headline
        stepBadgeLabel.stringValue = "步骤 \(snap.stepIndex)/\(snap.totalSteps)"
        stageLabel.stringValue = snap.stageText
        detailLabel.stringValue = snap.detailText
        percentLabel.stringValue = snap.percentText

        if let pct = snap.percent {
            if progressIndicator.isIndeterminate {
                progressIndicator.stopAnimation(nil)
                progressIndicator.isIndeterminate = false
            }
            progressIndicator.doubleValue = pct
        } else {
            if !progressIndicator.isIndeterminate {
                progressIndicator.isIndeterminate = true
                progressIndicator.startAnimation(nil)
            }
        }
    }

    private func updateStoppingUI() {
        headlineLabel.stringValue = "正在停止安装"
        stageLabel.stringValue = "正在停止安装并清理临时文件…"
        detailLabel.stringValue = "正在退出子进程并释放锁文件。"
        percentLabel.stringValue = ""
        primaryButton.isEnabled = false
        if !progressIndicator.isIndeterminate {
            progressIndicator.isIndeterminate = true
            progressIndicator.startAnimation(nil)
        }
    }

    private func handleSuccess() {
        isFinished = true
        var doneSnap = parser.snapshot
        doneSnap.stepIndex = doneSnap.totalSteps
        doneSnap.headline = "OPL DSH 安装完成"
        doneSnap.stageText = "官方桌面和 OPL 增强已安装。"
        doneSnap.detailText = "正在退出安装器…"
        doneSnap.percent = 100.0
        doneSnap.percentText = "100%"
        doneSnap.isCompleted = true
        applySnapshot(doneSnap)
        primaryButton.isEnabled = false

        let envDelay = Double(ProcessInfo.processInfo.environment["OPL_INSTALLER_SUCCESS_EXIT_DELAY_MS"] ?? "") ?? 600.0
        let delay = max(0.05, envDelay / 1000.0)
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
            self?.terminateCleanly()
        }
    }

    private func showErrorState(summary: String) {
        isInErrorState = true
        progressIndicator.stopAnimation(nil)
        progressIndicator.isHidden = true
        percentLabel.isHidden = true
        stepBadgeLabel.stringValue = "未完成"

        headlineLabel.stringValue = "安装未完成"
        stageLabel.textColor = .labelColor
        stageLabel.stringValue = summary
        detailLabel.stringValue = "安装日志：\(logPath)"

        secondaryButton.isHidden = false
        primaryButton.isEnabled = true
        primaryButton.title = "好"
        primaryButton.keyEquivalent = "\r"
        window.makeFirstResponder(primaryButton)
        NSApp.activate(ignoringOtherApps: true)
    }

    @objc private func primaryActionPressed() {
        if isInErrorState || isFinished {
            terminateCleanly()
        } else {
            stopAndExit()
        }
    }

    @objc private func revealLog() {
        let logURL = URL(fileURLWithPath: logPath)
        if FileManager.default.fileExists(atPath: logPath) {
            NSWorkspace.shared.activateFileViewerSelecting([logURL])
        } else {
            NSWorkspace.shared.selectFile(nil, inFileViewerRootedAtPath: logURL.deletingLastPathComponent().path)
        }
    }

    private func stopAndExit() {
        guard !isStopping else { return }
        isStopping = true
        updateStoppingUI()
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            self?.runner.terminateGroupAndWait()
            DispatchQueue.main.async {
                self?.terminateCleanly()
            }
        }
    }

    private func terminateCleanly() {
        window?.orderOut(nil)
        NSApp.terminate(nil)
    }
}

@main
enum OPLInstallerEntry {
    static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        let delegate = InstallerWindowController()
        app.delegate = delegate
        app.run()
    }
}
#endif
