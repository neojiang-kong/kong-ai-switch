import Foundation

/// Runs the `kong-ai-switch` CLI and decodes its `--json` output.
///
/// A menu bar app launched from Finder does not inherit the shell's PATH, so
/// a plain `Process` with "kong-ai-switch" would fail for most users even
/// though the command works in their terminal. Locating the CLI is therefore
/// the bridge's main job, and the reason it is worth testing on its own.
public protocol CommandRunner: Sendable {
    /// Run a command, returning its exit status and captured output.
    func run(executable: URL, arguments: [String], environment: [String: String]) throws
        -> (status: Int32, stdout: Data, stderr: Data)
}

public struct ProcessRunner: CommandRunner {
    public init() {}

    public func run(executable: URL, arguments: [String], environment: [String: String]) throws
        -> (status: Int32, stdout: Data, stderr: Data)
    {
        let process = Process()
        process.executableURL = executable
        process.arguments = arguments
        process.environment = environment

        let out = Pipe()
        let err = Pipe()
        process.standardOutput = out
        process.standardError = err

        try process.run()

        // Read before waiting: a full pipe buffer would otherwise deadlock
        // the child against a parent that is waiting for it to exit.
        let stdout = out.fileHandleForReading.readDataToEndOfFile()
        let stderr = err.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()

        return (process.terminationStatus, stdout, stderr)
    }
}

public struct CLILocation: Sendable, Equatable {
    public let node: URL
    public let script: URL

    public init(node: URL, script: URL) {
        self.node = node
        self.script = script
    }
}

public enum CLIDiscovery {
    /// Directories to search for `node`, in order.
    ///
    /// A GUI app gets a minimal PATH, so the usual install locations are
    /// checked explicitly: Homebrew on Apple Silicon and Intel, the system
    /// path, and the common version managers.
    public static func nodeSearchPaths(home: String) -> [String] {
        var paths = [
            "/opt/homebrew/bin/node",
            "/usr/local/bin/node",
            "/usr/bin/node",
            "\(home)/.nvm/versions/node/current/bin/node",
            "\(home)/.volta/bin/node",
            "\(home)/.asdf/shims/node",
            "\(home)/.fnm/current/bin/node",
            "\(home)/.local/bin/node",
        ]
        // nvm rarely keeps a `current` symlink; pick the newest installed version.
        let nvmRoot = "\(home)/.nvm/versions/node"
        if let versions = try? FileManager.default.contentsOfDirectory(atPath: nvmRoot) {
            for version in versions.sorted(by: >) {
                paths.append("\(nvmRoot)/\(version)/bin/node")
            }
        }
        return paths
    }

    /// Where the CLI's entry script might live.
    ///
    /// Downloadable builds ship the CLI inside the .app at
    /// `Contents/Resources/cli/`. Application Support is still checked for
    /// developers who rebuild with `build-app.sh`.
    public static func scriptCandidates(
        appSupport: String,
        home: String,
        bundleResourcePath: String? = Bundle.main.resourcePath
    ) -> [String] {
        var paths: [String] = []
        if let bundleResourcePath {
            paths.append("\(bundleResourcePath)/cli/src/cli/index.js")
        }
        paths += [
            "\(appSupport)/KongAISwitch/cli/src/cli/index.js",
            "/opt/homebrew/lib/node_modules/kong-ai-switch/src/cli/index.js",
            "/usr/local/lib/node_modules/kong-ai-switch/src/cli/index.js",
            "\(home)/.npm-global/lib/node_modules/kong-ai-switch/src/cli/index.js",
            "\(home)/kong-ai-switch/src/cli/index.js",
            "\(home)/src/kong-ai-switch/src/cli/index.js",
        ]
        return paths
    }

    public enum Failure: Error, Equatable, Sendable {
        case missingNode
        case missingScript
    }

    /// Find a usable node + CLI pair, or nil when either is missing.
    public static func locate(
        fileExists: (String) -> Bool = { FileManager.default.isExecutableFile(atPath: $0) },
        scriptExists: (String) -> Bool = { FileManager.default.fileExists(atPath: $0) },
        home: String = NSHomeDirectory(),
        appSupport: String = NSSearchPathForDirectoriesInDomains(
            .applicationSupportDirectory, .userDomainMask, true
        ).first ?? "",
        bundleResourcePath: String? = Bundle.main.resourcePath,
        overrideScript: String? = nil
    ) -> CLILocation? {
        switch diagnose(
            fileExists: fileExists,
            scriptExists: scriptExists,
            home: home,
            appSupport: appSupport,
            bundleResourcePath: bundleResourcePath,
            overrideScript: overrideScript
        ) {
        case .success(let location):
            return location
        case .failure:
            return nil
        }
    }

    /// Same search as `locate`, but reports whether Node or the CLI script is missing.
    public static func diagnose(
        fileExists: (String) -> Bool = { FileManager.default.isExecutableFile(atPath: $0) },
        scriptExists: (String) -> Bool = { FileManager.default.fileExists(atPath: $0) },
        home: String = NSHomeDirectory(),
        appSupport: String = NSSearchPathForDirectoriesInDomains(
            .applicationSupportDirectory, .userDomainMask, true
        ).first ?? "",
        bundleResourcePath: String? = Bundle.main.resourcePath,
        overrideScript: String? = nil
    ) -> Result<CLILocation, Failure> {
        guard let nodePath = nodeSearchPaths(home: home).first(where: fileExists) else {
            return .failure(.missingNode)
        }

        if let overrideScript, scriptExists(overrideScript) {
            return .success(
                CLILocation(
                    node: URL(fileURLWithPath: nodePath),
                    script: URL(fileURLWithPath: overrideScript)
                ))
        }

        guard
            let script = scriptCandidates(
                appSupport: appSupport, home: home, bundleResourcePath: bundleResourcePath
            )
            .first(where: scriptExists)
        else {
            return .failure(.missingScript)
        }

        return .success(
            CLILocation(
                node: URL(fileURLWithPath: nodePath), script: URL(fileURLWithPath: script)))
    }
}

/// Options forwarded to `use` for Claude Desktop configLibrary writes.
public struct DesktopWriterOptions: Sendable, Equatable {
    public var credentialMode: String?
    public var modelDiscovery: Bool?
    public var trailingSlash: Bool?
    public var labelOverride: Bool?
    public var oidcClientId: String?
    public var oidcScopes: String?
    public var oidcRedirectPort: Int?
    public var oidcBearerTokenType: String?
    public var oidcAppendOfflineAccess: Bool?
    public var oidcAuthFlow: String?

    public init(
        credentialMode: String? = nil,
        modelDiscovery: Bool? = nil,
        trailingSlash: Bool? = nil,
        labelOverride: Bool? = nil,
        oidcClientId: String? = nil,
        oidcScopes: String? = nil,
        oidcRedirectPort: Int? = nil,
        oidcBearerTokenType: String? = nil,
        oidcAppendOfflineAccess: Bool? = nil,
        oidcAuthFlow: String? = nil
    ) {
        self.credentialMode = credentialMode
        self.modelDiscovery = modelDiscovery
        self.trailingSlash = trailingSlash
        self.labelOverride = labelOverride
        self.oidcClientId = oidcClientId
        self.oidcScopes = oidcScopes
        self.oidcRedirectPort = oidcRedirectPort
        self.oidcBearerTokenType = oidcBearerTokenType
        self.oidcAppendOfflineAccess = oidcAppendOfflineAccess
        self.oidcAuthFlow = oidcAuthFlow
    }
}

public struct KongCLI: Sendable {
    let location: CLILocation
    let runner: any CommandRunner

    public init(location: CLILocation, runner: any CommandRunner = ProcessRunner()) {
        self.location = location
        self.runner = runner
    }

    /// Environment passed to the CLI.
    ///
    /// HOME must be forwarded or the CLI would look for config in the wrong
    /// place; PATH is set so `security` is reachable for keychain access.
    var childEnvironment: [String: String] {
        var env = ProcessInfo.processInfo.environment
        env["PATH"] = "/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin"
        return env
    }

    /// Run a subcommand and decode its JSON payload.
    public func run<T: Decodable>(_ arguments: [String], as type: T.Type) throws -> T {
        let result = try runner.run(
            executable: location.node,
            arguments: [location.script.path] + arguments + ["--json"],
            environment: childEnvironment
        )

        guard !result.stdout.isEmpty else {
            let stderr = String(data: result.stderr, encoding: .utf8) ?? ""

            // macOS protects ~/Documents, ~/Desktop and ~/Downloads from
            // unsigned apps. A CLI checkout in one of those reads fine from a
            // terminal but not from the .app, and Node reports it as a raw
            // EPERM stack trace that explains nothing to the user.
            if stderr.contains("EPERM") || stderr.contains("operation not permitted") {
                throw CLIError(
                    "macOS blocked this app from reading the CLI at \(location.script.path).\n\n"
                        + "Folders like Documents and Desktop are protected from unsigned apps. "
                        + "Re-run build-app.sh, which installs a copy to Application Support "
                        + "where the app can read it."
                )
            }

            throw CLIError(
                stderr.isEmpty
                    ? "kong-ai-switch produced no output (exit \(result.status))."
                    : stderr.trimmingCharacters(in: .whitespacesAndNewlines))
        }

        // A failing command still emits JSON, so prefer its message over the
        // decode error the caller would otherwise see.
        if let envelope = try? JSONDecoder().decode(ErrorEnvelope.self, from: result.stdout),
            envelope.ok == false
        {
            throw CLIError(envelope.error)
        }

        do {
            return try JSONDecoder().decode(type, from: result.stdout)
        } catch {
            let text = String(data: result.stdout, encoding: .utf8) ?? "(unreadable)"
            throw CLIError("Could not read the CLI's response: \(text.prefix(200))")
        }
    }

    public func listEnvironments() throws -> [KongEnvironment] {
        try run(["env", "list"], as: EnvironmentList.self).environments
    }

    /// Models an agent can call. Usability is per agent: an openai-format
    /// model is unreachable from Claude Code but is what Codex needs.
    public func listModels(environment: String?, agent: String? = nil) throws -> ModelList {
        var args = ["list"]
        if let environment { args += ["--env", environment] }
        if let agent { args += ["--agent", agent] }
        return try run(args, as: ModelList.self)
    }

    /// The coding agents this tool can configure, and where each points.
    public func listAgents() throws -> [Agent] {
        try run(["agents"], as: AgentList.self).agents
    }

    public func sync(environment: String?, proxyUrl: String? = nil) throws -> SyncResult {
        var args = ["sync"]
        if let environment { args += ["--env", environment] }
        if let proxyUrl, !proxyUrl.isEmpty { args += ["--proxy-url", proxyUrl] }
        return try run(args, as: SyncResult.self)
    }

    /// Write Claude Code `/model` rows from synced anthropic-format models.
    public func publishModelPicker(
        environment: String?,
        replaceBuiltin: Bool = true
    ) throws -> ModelPickerPublishResult {
        var args = ["model-picker", "publish"]
        if let environment { args += ["--env", environment] }
        args += ["--replace-builtin", replaceBuiltin ? "true" : "false"]
        return try run(args, as: ModelPickerPublishResult.self)
    }

    /// Clear Switch-owned Claude Code gateway keys so official Anthropic works again.
    public func disconnect(agent: String = "claude-code") throws -> DisconnectResult {
        try run(["disconnect", "--agent", agent], as: DisconnectResult.self)
    }

    /// Point one or more agents at a model.
    public func use(
        model: String,
        environment: String?,
        agents: [String] = [],
        credential: String? = nil,
        save: Bool = true,
        authKind: String? = nil,
        oidcClientId: String? = nil,
        desktop: DesktopWriterOptions? = nil
    ) throws -> SwitchResult {
        var args = ["use", model]
        if let environment { args += ["--env", environment] }
        if !agents.isEmpty { args += ["--agent", agents.joined(separator: ",")] }
        if let credential, !credential.isEmpty { args += ["--token", credential] }
        if !save { args += ["--save", "false"] }
        if let authKind, !authKind.isEmpty { args += ["--auth", authKind] }
        let clientId = oidcClientId ?? desktop?.oidcClientId
        if let clientId, !clientId.isEmpty {
            args += ["--oidc-client-id", clientId]
        }
        if let desktop {
            if let mode = desktop.credentialMode, !mode.isEmpty {
                args += ["--desktop-credential-mode", mode]
            }
            if let v = desktop.modelDiscovery {
                args += ["--desktop-model-discovery", v ? "true" : "false"]
            }
            if let v = desktop.trailingSlash {
                args += ["--desktop-trailing-slash", v ? "true" : "false"]
            }
            if let v = desktop.labelOverride {
                args += ["--desktop-label-override", v ? "true" : "false"]
            }
            if let scopes = desktop.oidcScopes, !scopes.isEmpty {
                args += ["--oidc-scopes", scopes]
            }
            if let port = desktop.oidcRedirectPort, port > 0 {
                args += ["--oidc-redirect-port", String(port)]
            }
            if let bearer = desktop.oidcBearerTokenType, !bearer.isEmpty {
                args += ["--oidc-bearer-token-type", bearer]
            }
            if let v = desktop.oidcAppendOfflineAccess {
                args += ["--oidc-append-offline-access", v ? "true" : "false"]
            }
            if let flow = desktop.oidcAuthFlow, !flow.isEmpty {
                args += ["--oidc-auth-flow", flow]
            }
        }
        return try run(args, as: SwitchResult.self)
    }

    /// Cost-attribution headers stored for one environment and agent.
    public func showAttribution(
        environment: String?, agent: AttributionAgent = .claudeCode
    ) throws -> AttributionResult {
        var args = ["attribution", "show", "--agent", agent.rawValue]
        if let environment { args += ["--env", environment] }
        return try run(args, as: AttributionResult.self)
    }

    /// Replace one agent's attribution. The CLI also rewrites that agent's
    /// config right away when it already points at this environment.
    public func setAttribution(
        environment: String?, settings: AttributionSettings, agent: AttributionAgent = .claudeCode
    ) throws -> AttributionResult {
        try run(
            Attribution.setArguments(environment: environment, settings: settings, agent: agent),
            as: AttributionResult.self)
    }

    public func clearAttribution(
        environment: String?, agent: AttributionAgent = .claudeCode
    ) throws -> AttributionResult {
        var args = ["attribution", "clear", "--agent", agent.rawValue]
        if let environment { args += ["--env", environment] }
        return try run(args, as: AttributionResult.self)
    }

    /// Save a long-lived API key without switching agents.
    ///
    /// - `asDefault`: environment-wide key used by every model that has no override.
    /// - `clearOverrides`: with `asDefault`, also drop per-model keys so the new default wins everywhere.
    public func setCredential(
        model: String?,
        environment: String?,
        token: String,
        asDefault: Bool = false,
        clearOverrides: Bool = false
    ) throws {
        var args = [location.script.path, "credential"]
        if asDefault {
            args += ["set-default", "--token", token]
            if clearOverrides { args += ["--clear-overrides"] }
        } else {
            guard let model, !model.isEmpty else {
                throw CLIError("A model name is required unless saving the default key.")
            }
            args += ["set", model, "--token", token]
        }
        if let environment { args += ["--env", environment] }
        let result = try runner.run(
            executable: location.node, arguments: args, environment: childEnvironment)
        if result.status != 0 {
            let stderr = String(data: result.stderr, encoding: .utf8) ?? ""
            throw CLIError(stderr.isEmpty ? "Could not save credential." : stderr.trimmingCharacters(in: .whitespacesAndNewlines))
        }
    }

    /// Remove a stored API key for one model, or the environment default.
    public func clearCredential(
        model: String?,
        environment: String?,
        clearDefault: Bool = false
    ) throws {
        var args = [location.script.path, "credential"]
        if clearDefault {
            args += ["clear-default"]
        } else {
            guard let model, !model.isEmpty else {
                throw CLIError("A model name is required unless clearing the default key.")
            }
            args += ["clear", model]
        }
        if let environment { args += ["--env", environment] }
        let result = try runner.run(
            executable: location.node, arguments: args, environment: childEnvironment)
        if result.status != 0 {
            let stderr = String(data: result.stderr, encoding: .utf8) ?? ""
            throw CLIError(stderr.isEmpty ? "Could not clear credential." : stderr.trimmingCharacters(in: .whitespacesAndNewlines))
        }
    }

    public func status() throws -> StatusResult {
        try run(["status"], as: StatusResult.self)
    }

    /// Probe Konnect with only a token and report the gateways it finds.
    ///
    /// Searches every region unless one is named, since an engineer rarely
    /// knows offhand which region a customer's org lives in.
    public func discover(token: String, region: String?) throws -> DiscoverResult {
        var args = ["discover", "--token", token]
        if let region, !region.isEmpty { args += ["--region", region] }
        return try run(args, as: DiscoverResult.self)
    }

    /// Create or update an environment.
    ///
    /// `env add`/`env set` have no JSON mode, so success is judged by exit
    /// status and stderr carries the message worth showing.
    public func saveEnvironment(
        name: String, region: String, proxyUrl: String?, token: String?,
        organizationName: String? = nil, isEditing: Bool
    ) throws {
        var args = [location.script.path, "env", isEditing ? "set" : "add", name, "--region", region]
        if let proxyUrl, !proxyUrl.isEmpty { args += ["--proxy-url", proxyUrl] }
        if let token, !token.isEmpty { args += ["--token", token] }
        if let organizationName, !organizationName.isEmpty {
            args += ["--organization-name", organizationName]
        }

        let result = try runner.run(
            executable: location.node, arguments: args, environment: childEnvironment)

        if result.status != 0 {
            let stderr = String(data: result.stderr, encoding: .utf8) ?? ""
            let stdout = String(data: result.stdout, encoding: .utf8) ?? ""
            let detail = stderr.isEmpty ? stdout : stderr
            throw CLIError(
                detail.isEmpty
                    ? "Could not save \"\(name)\"."
                    : detail.trimmingCharacters(in: .whitespacesAndNewlines))
        }
    }

    /// Remove an environment, its token and its cached models.
    public func removeEnvironment(_ name: String) throws {
        let result = try runner.run(
            executable: location.node,
            arguments: [location.script.path, "env", "remove", name],
            environment: childEnvironment
        )
        if result.status != 0 {
            let stderr = String(data: result.stderr, encoding: .utf8) ?? ""
            throw CLIError(
                stderr.isEmpty
                    ? "Could not remove \"\(name)\"."
                    : stderr.trimmingCharacters(in: .whitespacesAndNewlines))
        }
    }

    /// Switch the active environment. This command has no JSON mode, so
    /// success is judged by exit status.
    public func useEnvironment(_ name: String) throws {
        let result = try runner.run(
            executable: location.node,
            arguments: [location.script.path, "env", "use", name],
            environment: childEnvironment
        )
        if result.status != 0 {
            let stderr = String(data: result.stderr, encoding: .utf8) ?? ""
            throw CLIError(
                stderr.isEmpty
                    ? "Could not switch to \"\(name)\"." : stderr.trimmingCharacters(in: .whitespacesAndNewlines)
            )
        }
    }
}
