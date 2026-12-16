import Foundation

/// Types mirroring the CLI's `--json` envelope.
///
/// The app deliberately does not reimplement the Kong logic. It drives the
/// `kong-ai-switch` CLI, which is already covered by tests, and decodes these
/// shapes. That keeps one implementation of anything that touches Konnect or
/// the user's settings file.

/// Konnect region keys, matching `KONNECT_REGIONS` in `src/kong/client.js`.
public let konnectRegions = ["us", "eu", "au", "me", "in", "sg"]

public struct KongEnvironment: Codable, Identifiable, Hashable, Sendable {
    public let name: String
    /// Human label for the Konnect organization, when known.
    public let organizationName: String?
    /// Prefer the org name in the UI; fall back to description, then the slug.
    public let displayName: String?
    public let region: String
    public let proxyUrl: String?
    public let gateway: String?
    public let description: String?
    public let active: Bool
    public let tokenSource: String
    public let hasToken: Bool
    public let modelCount: Int
    public let syncedAt: String?

    public var id: String { name }

    /// What the ENVIRONMENT picker should show — org name, not a gateway slug.
    public var label: String {
        if let organizationName, !organizationName.isEmpty { return organizationName }
        if let displayName, !displayName.isEmpty { return displayName }
        if let description, !description.isEmpty { return description }
        return name
    }

    /// How to describe where this environment's token lives, in the UI's words.
    public var tokenLabel: String {
        switch tokenSource {
        case "keychain": return "Keychain"
        case "file": return "Config file"
        case "KONNECT_TOKEN": return "Environment variable"
        default: return "Not set"
        }
    }

    public init(
        name: String, organizationName: String? = nil, displayName: String? = nil,
        region: String, proxyUrl: String?, gateway: String?,
        description: String?, active: Bool, tokenSource: String, hasToken: Bool,
        modelCount: Int, syncedAt: String?
    ) {
        self.name = name
        self.organizationName = organizationName
        self.displayName = displayName
        self.region = region
        self.proxyUrl = proxyUrl
        self.gateway = gateway
        self.description = description
        self.active = active
        self.tokenSource = tokenSource
        self.hasToken = hasToken
        self.modelCount = modelCount
        self.syncedAt = syncedAt
    }
}

public struct EnvironmentList: Codable, Sendable {
    public let ok: Bool
    public let active: String?
    public let environments: [KongEnvironment]
}

public struct Target: Codable, Hashable, Sendable {
    public let model: String?
    public let provider: String?

    public init(model: String?, provider: String?) {
        self.model = model
        self.provider = provider
    }
}

public struct ClaudeCodeCompatibility: Codable, Hashable, Sendable {
    public let ok: Bool
    public let reason: String?

    public init(ok: Bool, reason: String?) {
        self.ok = ok
        self.reason = reason
    }
}

/// One AI Auth Strategy a model accepts.
public struct AuthStrategy: Codable, Hashable, Sendable {
    public let name: String?
    public let displayName: String?
    public let type: String?
    public let kind: String
    public let issuer: String?
    public let header: String?
    /// True for a long-lived key worth keeping in the Keychain. False for an
    /// OIDC bearer token, which expires and would fail mid-session if stored.
    public let storable: Bool
    public let hint: String?

    public var isKeyAuth: Bool { kind == "key-auth" }
    public var isOIDC: Bool { kind == "openid-connect" }
    public var label: String { displayName ?? name ?? kind }
}

/// How a client authenticates to a model.
public struct ModelAuth: Codable, Hashable, Sendable {
    public let required: Bool
    public let kind: String?
    public let strategies: [AuthStrategy]
    public let preferred: AuthStrategy?
    public let hasChoice: Bool?

    /// A credential this tool can store, so the UI can offer to remember it.
    public var acceptsStorableKey: Bool {
        strategies.contains { $0.storable }
    }

    public var keyAuth: AuthStrategy? { strategies.first { $0.isKeyAuth } }
    public var oidc: AuthStrategy? { strategies.first { $0.isOIDC } }
}

public struct ModelProfile: Codable, Identifiable, Hashable, Sendable {
    public let id: String
    public let name: String
    public let displayName: String
    public let gatewayId: String?
    public let gatewayName: String
    public let format: String
    /// Every client format Kong exposes. Older CLIs omit this; fall back to `format`.
    public let formats: [String]
    public let baseUrl: String
    public let clientModelId: String
    public let targets: [Target]
    public let requiresAuth: Bool
    public let auth: ModelAuth?
    public let claudeCode: ClaudeCodeCompatibility?
    public let active: Bool?
    /// True when a storable key-auth credential exists in the Keychain.
    public let hasCredential: Bool?

    public enum CodingKeys: String, CodingKey {
        case id, name, displayName, gatewayId, gatewayName, format, formats
        case baseUrl, clientModelId, targets, requiresAuth, auth, claudeCode
        case active, hasCredential
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        displayName = try c.decode(String.self, forKey: .displayName)
        gatewayId = try c.decodeIfPresent(String.self, forKey: .gatewayId)
        gatewayName = try c.decode(String.self, forKey: .gatewayName)
        format = try c.decode(String.self, forKey: .format)
        let decodedFormats = try c.decodeIfPresent([String].self, forKey: .formats) ?? []
        formats = decodedFormats.isEmpty ? [format] : decodedFormats
        baseUrl = try c.decode(String.self, forKey: .baseUrl)
        clientModelId = try c.decode(String.self, forKey: .clientModelId)
        targets = try c.decode([Target].self, forKey: .targets)
        requiresAuth = try c.decode(Bool.self, forKey: .requiresAuth)
        auth = try c.decodeIfPresent(ModelAuth.self, forKey: .auth)
        claudeCode = try c.decodeIfPresent(ClaudeCodeCompatibility.self, forKey: .claudeCode)
        active = try c.decodeIfPresent(Bool.self, forKey: .active)
        hasCredential = try c.decodeIfPresent(Bool.self, forKey: .hasCredential)
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(name, forKey: .name)
        try c.encode(displayName, forKey: .displayName)
        try c.encodeIfPresent(gatewayId, forKey: .gatewayId)
        try c.encode(gatewayName, forKey: .gatewayName)
        try c.encode(format, forKey: .format)
        try c.encode(formats, forKey: .formats)
        try c.encode(baseUrl, forKey: .baseUrl)
        try c.encode(clientModelId, forKey: .clientModelId)
        try c.encode(targets, forKey: .targets)
        try c.encode(requiresAuth, forKey: .requiresAuth)
        try c.encodeIfPresent(auth, forKey: .auth)
        try c.encodeIfPresent(claudeCode, forKey: .claudeCode)
        try c.encodeIfPresent(active, forKey: .active)
        try c.encodeIfPresent(hasCredential, forKey: .hasCredential)
    }

    /// Upstream vendor models behind this virtual model, for display.
    public var upstreamSummary: String {
        let names = targets.compactMap(\.model)
        return names.isEmpty ? "—" : names.joined(separator: ", ")
    }

    /// Whether Claude Code can actually call this model.
    public var isUsable: Bool { claudeCode?.ok ?? true }

    /// True when any of this model's formats is in the agent's spoken set.
    public func matches(agentFormats: [String]) -> Bool {
        let wanted = Set(agentFormats.map { $0.lowercased() })
        return formats.contains { wanted.contains($0.lowercased()) }
    }

    /// Antigravity prefers openai, so only gemini-without-openai uses the genai wire.
    public var antigravityUsesGenai: Bool {
        let lower = formats.map { $0.lowercased() }
        return lower.contains("gemini") && !lower.contains("openai")
    }
}

/// A gateway cached from the last sync, for the in-app picker.
public struct SyncedGateway: Codable, Identifiable, Hashable, Sendable {
    public let id: String
    public let name: String
    public let displayName: String
    public let deploymentType: String?
    /// Data plane origin resolved for this gateway on the last sync.
    public let proxyUrl: String?

    public init(
        id: String, name: String, displayName: String, deploymentType: String?,
        proxyUrl: String? = nil
    ) {
        self.id = id
        self.name = name
        self.displayName = displayName
        self.deploymentType = deploymentType
        self.proxyUrl = proxyUrl
    }
}

public struct ModelList: Codable, Sendable {
    public let ok: Bool
    public let environment: String
    public let syncedAt: String?
    public let totalCount: Int?
    public let hiddenCount: Int?
    public let gateways: [SyncedGateway]?
    public let profiles: [ModelProfile]
}

public struct SyncResult: Codable, Sendable {
    public struct Skipped: Codable, Sendable {
        public let name: String
        public let reason: String
    }
    public let ok: Bool
    public let environment: String
    public let gatewayCount: Int
    public let modelCount: Int
    public let skipped: [Skipped]
}

/// Result of publishing synced models into Claude Code's `/model` picker.
public struct ModelPickerPublishResult: Codable, Sendable {
    public struct Option: Codable, Sendable {
        public let model: String
        public let label: String?
        public let description: String?
    }

    public struct SkippedGroup: Codable, Sendable {
        public let baseUrl: String
        public let count: Int
    }

    public let ok: Bool
    public let environment: String?
    public let file: String
    public let baseUrl: String
    public let replaceBuiltInOptions: Bool?
    public let count: Int?
    public let options: [Option]?
    public let skippedGroups: [SkippedGroup]?
}

public struct SwitchResult: Codable, Sendable {
    public let ok: Bool
    public let environment: String
    public let model: String
    public let displayName: String
    public let baseUrl: String
    public let clientModelId: String
    public let gateway: String
    public let settingsFile: String
    public let created: Bool
    /// Present when Claude Code or Codex was switched; nil for other agents.
    public let attribution: SwitchAttribution?
    /// Set when kong-harnesses is also installed. The switch still succeeds.
    public let harnessesWarning: String?
}

/// What a Claude Code or Codex switch did with the environment's cost attribution.
public struct SwitchAttribution: Codable, Sendable {
    /// Absent from pre-0.2.9 CLIs, which only attributed Claude Code.
    public let agent: String?
    public let enabled: Bool
    public let hintHeaders: Bool
    public let preview: String
    public let needsWrapper: Bool
    public let wrapperFile: String
    public let sourceLine: String?
}

public struct StatusResult: Codable, Sendable {
    public let ok: Bool
    public let configured: Bool
    public let settingsFile: String
    public let baseUrl: String?
    public let model: String?
    public let hasToken: Bool
    public let environment: String?
    public let gateway: String?
}

/// Result of `profile use official`. Switch-owned Claude Code keys are cleared.
public struct OfficialProfileResult: Codable, Sendable {
    public let ok: Bool
    public let agent: String
    public let file: String
    public let existed: Bool
    public let cleared: Bool
    public let clearedKeys: [String]
    public let modelPickerCleared: Bool
    public let wrapperFile: String?
    public let wrapperActive: Bool?
    /// Set when kong-harnesses is also installed. The profile switch still succeeds.
    public let harnessesWarning: String?
}

/// A coding agent the menu can show. Switchable agents can be pointed at a
/// Kong AI Gateway. Hermes and OpenClaw are detected only.
public struct Agent: Codable, Identifiable, Hashable, Sendable {
    public let id: String
    public let name: String
    /// Brand key for logos: anthropic, openai, github, kong, …
    public let vendor: String?
    /// Kong model formats this agent can call.
    public let formats: [String]
    public let file: String
    public let configured: Bool
    public let model: String?
    public let baseUrl: String?
    /// Set when this agent writes the same file as another one.
    public let sharesConfigWith: String?
    /// Extra env file Copilot needs sourced before launch.
    public let envFile: String?
    /// False when the product itself is not on this Mac.
    /// Missing from older CLI JSON, which is treated as installed so those stubs still decode.
    public let installed: Bool
    /// Path of the binary or app that counted as an install, when there is one.
    public let foundAt: String?
    /// False for detected-only agents. Missing from older CLI JSON, which stays switchable.
    public let switchable: Bool

    public var statusLabel: String {
        if !switchable {
            return installed ? "installed · not switchable yet" : "not installed"
        }
        if !installed {
            return "not installed"
        }
        return configured ? (model ?? "configured") : "not set"
    }

    private enum CodingKeys: String, CodingKey {
        case id, name, vendor, formats, file, configured, model, baseUrl
        case sharesConfigWith, envFile, installed, foundAt, switchable
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        vendor = try c.decodeIfPresent(String.self, forKey: .vendor)
        formats = try c.decode([String].self, forKey: .formats)
        file = try c.decode(String.self, forKey: .file)
        configured = try c.decode(Bool.self, forKey: .configured)
        model = try c.decodeIfPresent(String.self, forKey: .model)
        baseUrl = try c.decodeIfPresent(String.self, forKey: .baseUrl)
        sharesConfigWith = try c.decodeIfPresent(String.self, forKey: .sharesConfigWith)
        envFile = try c.decodeIfPresent(String.self, forKey: .envFile)
        installed = try c.decodeIfPresent(Bool.self, forKey: .installed) ?? true
        foundAt = try c.decodeIfPresent(String.self, forKey: .foundAt)
        switchable = try c.decodeIfPresent(Bool.self, forKey: .switchable) ?? true
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(name, forKey: .name)
        try c.encodeIfPresent(vendor, forKey: .vendor)
        try c.encode(formats, forKey: .formats)
        try c.encode(file, forKey: .file)
        try c.encode(configured, forKey: .configured)
        try c.encodeIfPresent(model, forKey: .model)
        try c.encodeIfPresent(baseUrl, forKey: .baseUrl)
        try c.encodeIfPresent(sharesConfigWith, forKey: .sharesConfigWith)
        try c.encodeIfPresent(envFile, forKey: .envFile)
        try c.encode(installed, forKey: .installed)
        try c.encodeIfPresent(foundAt, forKey: .foundAt)
        try c.encode(switchable, forKey: .switchable)
    }
}

public struct AgentList: Codable, Sendable {
    public let ok: Bool
    public let agents: [Agent]
}

/// A gateway found by probing Konnect with only a token.
public struct DiscoveredGateway: Codable, Identifiable, Hashable, Sendable {
    public let id: String
    public let name: String
    public let displayName: String
    public let region: String
    public let deploymentType: String?
    /// Present only when an operator published it; data planes are
    /// self-managed, so Konnect often does not know the address.
    public let proxyUrl: String?
    public let needsProxyUrl: Bool
    public let modelCount: Int?

    /// A short suggestion for the environment name, derived from the gateway.
    public var suggestedEnvironmentName: String {
        let cleaned = name.lowercased().replacingOccurrences(
            of: "[^a-z0-9._-]", with: "-", options: .regularExpression)
        return cleaned.isEmpty ? "default" : cleaned
    }
}

public struct DiscoverResult: Codable, Sendable {
    public struct RegionError: Codable, Sendable {
        public let region: String
        public let error: String
    }
    public struct Organization: Codable, Sendable {
        public let id: String?
        public let name: String?
        public let suggestedEnvironmentName: String?
    }
    public let ok: Bool
    public let organization: Organization?
    public let gateways: [DiscoveredGateway]
    public let errors: [RegionError]
}

/// An error the CLI reported, carrying its message so the UI can show it.
public struct CLIError: Error, LocalizedError, Sendable {
    public let message: String
    public init(_ message: String) { self.message = message }
    public var errorDescription: String? { message }
}

/// The `{ ok: false, error: ... }` envelope shared by every failing command.
struct ErrorEnvelope: Codable {
    let ok: Bool
    let error: String
}
