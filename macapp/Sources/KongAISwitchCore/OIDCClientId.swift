import Foundation

/// Public client id for interactive OIDC (authorization code + PKCE).
///
/// Client ids are issuer-specific. `claude-desktop` is registered only on the
/// ai-demo realm, with loopback `http://127.0.0.1:53180/callback`. The
/// university realm `kongu` registers `uni-portal` (public, S256 PKCE).
/// `uni-cli` is device flow only and cannot start that browser login.
/// An Entra application id is never sent to a non-Entra issuer.
public enum OIDCClientId {
    public static let aiDemoClientId = "claude-desktop"
    public static let konguClientId = "uni-portal"
    /// Public clients that do not allow the authorization-code browser flow.
    public static let deviceFlowClientIds: Set<String> = ["uni-cli"]

    /// Stable key for a per-issuer override. Trailing slashes do not matter.
    public static func issuerKey(_ issuer: String) -> String {
        issuer.trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            .lowercased()
    }

    /// Keycloak realm name from an issuer URL, if the path contains `/realms/{name}`.
    public static func realm(of issuer: String) -> String? {
        let trimmed = issuer.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: trimmed), let host = url.host, !host.isEmpty else { return nil }
        let parts = url.path.split(separator: "/").map(String.init)
        guard let index = parts.lastIndex(of: "realms"), index + 1 < parts.count else { return nil }
        let name = parts[index + 1]
        return name.isEmpty ? nil : name
    }

    public static func isEntraIssuer(_ issuer: String) -> Bool {
        let key = issuerKey(issuer)
        return key.contains("login.microsoftonline.com") || key.contains("sts.windows.net")
    }

    /// Entra Application (client) IDs are UUIDs. Keycloak uses names like `uni-portal`.
    public static func looksLikeEntraClientId(_ value: String) -> Bool {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.count == 36 else { return false }
        let pattern =
            #"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"#
        return trimmed.range(of: pattern, options: .regularExpression) != nil
    }

    /// Built-in public client for an issuer this app knows about.
    /// `claude-desktop` is returned only for the ai-demo realm.
    public static func knownClientId(issuer: String) -> String? {
        switch realm(of: issuer)?.lowercased() {
        case "ai-demo": return aiDemoClientId
        case "kongu": return konguClientId
        default: return nil
        }
    }

    /// First published client that can start browser PKCE.
    /// Device-flow clients and Entra GUIDs are skipped.
    public static func browserClientId(published: [String]) -> String? {
        let ids = published
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        return ids.first { !deviceFlowClientIds.contains($0) && !looksLikeEntraClientId($0) }
    }

    /// Client id to send on the browser login.
    ///
    /// Order for a non-Entra issuer: a browser client published on the model's
    /// OIDC strategy, then a per-issuer override, then a known-realm default,
    /// then a legacy single override. Realm `kongu` never receives
    /// `claude-desktop` or an Entra GUID. Entra issuers use only an Entra
    /// application id.
    public static func resolve(
        issuer: String,
        publishedClientIds: [String] = [],
        perIssuerOverride: String? = nil,
        legacyOverride: String? = nil,
        entraClientId: String? = nil
    ) -> String? {
        if isEntraIssuer(issuer) {
            let entra = trimmed(entraClientId)
            if !entra.isEmpty { return entra }
            let legacy = trimmed(legacyOverride)
            if looksLikeEntraClientId(legacy) { return legacy }
            if let published = publishedClientIds
                .map({ $0.trimmingCharacters(in: .whitespacesAndNewlines) })
                .first(where: { looksLikeEntraClientId($0) })
            {
                return published
            }
            return nil
        }

        if let published = browserClientId(published: publishedClientIds) {
            return sanitize(issuer: issuer, clientId: published)
        }
        let override = trimmed(perIssuerOverride)
        if !override.isEmpty, !looksLikeEntraClientId(override) {
            return sanitize(issuer: issuer, clientId: override)
        }
        if let known = knownClientId(issuer: issuer) {
            return known
        }
        let legacy = trimmed(legacyOverride)
        if !legacy.isEmpty, !looksLikeEntraClientId(legacy) {
            return sanitize(issuer: issuer, clientId: legacy)
        }
        return nil
    }

    /// Last-line guard so a resolved id cannot be sent to the wrong issuer.
    public static func sanitize(issuer: String, clientId: String?) -> String? {
        guard realm(of: issuer)?.lowercased() == "kongu" else { return clientId }
        guard let clientId else { return konguClientId }
        let trimmed = clientId.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty || trimmed == aiDemoClientId || looksLikeEntraClientId(trimmed) {
            return konguClientId
        }
        return trimmed
    }

    private static func trimmed(_ value: String?) -> String {
        value?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    }
}
