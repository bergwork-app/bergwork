//! Einstellbare Anmeldedaten (Unternehmenseinrichtung): App-Registrierung, Mandant, Anmeldedienst.
//! Die Client-ID ist kein Geheimnis; Tokens liegen nie hier, sondern im Schlüsselbund ([`super::store`]).

use crate::i18n::tr;
use std::path::Path;

use serde::{Deserialize, Serialize};

/// Mandant aller persönlichen Microsoft-Konten (outlook.com, hotmail.com …)
pub const MSA_TENANT_ID: &str = "9188040d-6c67-4c5b-b112-36a304b66dad";

const FILE: &str = "graph-auth.json";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AuthConfig {
    /// Anwendungs-ID der App-Registrierung (öffentlicher Client, „Mobile und Desktop“, Redirect http://localhost)
    pub client_id: String,
    /// GUID oder Domain des Mandanten, `organizations` (nur Arbeitskonten), `consumers` (nur persönliche)
    /// oder `common` (beides – nötig für den Test mit einem outlook.com-Konto)
    pub tenant_id: String,
    pub authority_host: String,
    pub graph_base_url: String,
    /// Fester Port für den Loopback-Redirect (sonst frei gewählt)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub redirect_port: Option<u16>,
    /// Mobil: Redirect über Deep-Link (muss in der App-Registrierung eingetragen sein)
    #[serde(default = "default_mobile_redirect")]
    pub mobile_redirect_uri: String,
}

fn default_mobile_redirect() -> String {
    "msauth.app.bergwork.projects://auth".into()
}

/// Voreinstellung des Release-Builds (scripts/release.mjs aus release.config.json: `graphClientId`, `graphTenantId`);
/// leer = noch keine App-Registrierung → die App bietet Eintragen oder den lokalen Modus an
const BUILD_CLIENT_ID: &str = match option_env!("BERGWORK_BUILD_GRAPH_CLIENT_ID") {
    Some(v) => v,
    None => "",
};
const BUILD_TENANT_ID: &str = match option_env!("BERGWORK_BUILD_GRAPH_TENANT_ID") {
    Some(v) if !v.is_empty() => v,
    _ => "common",
};

impl Default for AuthConfig {
    fn default() -> Self {
        Self {
            client_id: BUILD_CLIENT_ID.into(),
            tenant_id: BUILD_TENANT_ID.into(),
            authority_host: "https://login.microsoftonline.com".into(),
            graph_base_url: "https://graph.microsoft.com/v1.0".into(),
            redirect_port: None,
            mobile_redirect_uri: default_mobile_redirect(),
        }
    }
}

/// Teiländerung aus der Oberfläche (`graph_auth_set_config`)
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigPatch {
    pub client_id: Option<String>,
    pub tenant_id: Option<String>,
    pub authority_host: Option<String>,
    pub graph_base_url: Option<String>,
    pub redirect_port: Option<u16>,
}

impl AuthConfig {
    /// Gespeicherte Werte, darüber Umgebungsvariablen (Verteilung per Richtlinie, Tests, Mock)
    pub fn load(dir: &Path) -> Self {
        let mut cfg: AuthConfig = std::fs::read_to_string(dir.join(FILE)).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
        cfg.fill_build_client_id(BUILD_CLIENT_ID);
        cfg.apply_env(|k| std::env::var(k).ok());
        cfg
    }

    /// Leere Client-ID in der gespeicherten Datei = eingebaute Registrierung. Ältere Builds ohne eingebaute ID (bis
    /// 0.1.3) schrieben beim Speichern von Mandant/Ports eine leere `clientId` mit – die darf die eingebaute nicht
    /// verdecken. Eine selbst eingetragene Client-ID (eigene Registrierung der IT) bleibt vorrangig.
    pub fn fill_build_client_id(&mut self, build: &str) {
        if self.client_id.trim().is_empty() {
            self.client_id = build.to_string();
        }
    }

    /// Diese Installation nutzt die mit der App ausgelieferte Registrierung (keine eigene der IT)
    pub fn uses_built_in(&self) -> bool {
        !BUILD_CLIENT_ID.is_empty() && self.client_id == BUILD_CLIENT_ID
    }

    pub fn apply_env(&mut self, get: impl Fn(&str) -> Option<String>) {
        if let Some(v) = get("BERGWORK_GRAPH_CLIENT_ID") {
            self.client_id = v;
        }
        if let Some(v) = get("BERGWORK_GRAPH_TENANT_ID") {
            self.tenant_id = v;
        }
        if let Some(v) = get("BERGWORK_GRAPH_AUTHORITY_HOST") {
            self.authority_host = v;
        }
        if let Some(v) = get("BERGWORK_GRAPH_BASE_URL") {
            self.graph_base_url = v;
        }
        if let Some(v) = get("BERGWORK_GRAPH_REDIRECT_PORT").and_then(|p| p.parse().ok()) {
            self.redirect_port = Some(v);
        }
        // Mock-Graph-Server (mock-graph/serve.ts): eine Adresse für Anmeldung und Graph
        if let Some(v) = get("BERGWORK_GRAPH_MOCK") {
            let base = v.trim_end_matches('/').to_string();
            self.authority_host = base.clone();
            self.graph_base_url = format!("{base}/v1.0");
            if self.client_id.is_empty() {
                self.client_id = "00000000-0000-0000-0000-00000000b3e6".into();
            }
        }
    }

    /// Speichert nur die einstellbaren Felder der Datei (keine Umgebungs-Überschreibungen)
    pub fn save_patch(dir: &Path, patch: ConfigPatch) -> Result<AuthConfig, String> {
        let mut saved: AuthConfig = std::fs::read_to_string(dir.join(FILE)).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
        if let Some(v) = patch.client_id {
            saved.client_id = v.trim().to_string();
        }
        if let Some(v) = patch.tenant_id {
            saved.tenant_id = v.trim().to_string();
        }
        if let Some(v) = patch.authority_host {
            saved.authority_host = v.trim().trim_end_matches('/').to_string();
        }
        if let Some(v) = patch.graph_base_url {
            saved.graph_base_url = v.trim().trim_end_matches('/').to_string();
        }
        if patch.redirect_port.is_some() {
            saved.redirect_port = patch.redirect_port;
        }
        saved.validate()?;
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        std::fs::write(dir.join(FILE), serde_json::to_vec_pretty(&saved).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        Ok(saved)
    }

    pub fn validate(&self) -> Result<(), String> {
        if !self.client_id.is_empty() && !is_guid(&self.client_id) {
            return Err(tr("Client-ID muss eine GUID sein", "Client ID must be a GUID").into());
        }
        let t = self.tenant_id.as_str();
        let domain = t.contains('.') && t.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-');
        if !(is_guid(t) || domain || matches!(t, "common" | "organizations" | "consumers")) {
            return Err(tr("Mandant: GUID, Domain, „organizations“, „consumers“ oder „common“", "Tenant: GUID, domain, “organizations”, “consumers” or “common”").into());
        }
        for url in [&self.authority_host, &self.graph_base_url] {
            if !(url.starts_with("https://") || is_loopback_http(url)) {
                return Err(trf!("Adresse muss https sein: {url}", "Address must be https: {url}"));
            }
        }
        Ok(())
    }

    /// Anmeldedienst ist ein lokaler Mock (http://127.0.0.1 …): nur dann darf ohne Browser angemeldet werden
    pub fn is_mock(&self) -> bool {
        is_loopback_http(&self.authority_host)
    }

    /// Welche Konten zugelassen sind
    pub fn audience(&self) -> Audience {
        match self.tenant_id.as_str() {
            "consumers" | MSA_TENANT_ID => Audience::Personal,
            "common" => Audience::Any,
            _ => Audience::Work,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Audience {
    Work,
    Personal,
    Any,
}

pub fn is_guid(s: &str) -> bool {
    let parts: Vec<&str> = s.split('-').collect();
    parts.len() == 5 && [8, 4, 4, 4, 12].iter().zip(&parts).all(|(n, p)| p.len() == *n && p.chars().all(|c| c.is_ascii_hexdigit()))
}

fn is_loopback_http(url: &str) -> bool {
    url.starts_with("http://127.0.0.1:") || url.starts_with("http://localhost:") || url.starts_with("http://[::1]:")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_ids_and_urls() {
        let mut c = AuthConfig { client_id: "00000000-0000-0000-0000-000000000001".into(), ..Default::default() };
        assert!(c.validate().is_ok());
        c.tenant_id = "kerblerpartner.onmicrosoft.com".into();
        assert!(c.validate().is_ok());
        assert_eq!(c.audience(), Audience::Work);
        c.tenant_id = "x y".into();
        assert!(c.validate().is_err());
        c.tenant_id = "common".into();
        c.authority_host = "http://evil.example".into();
        assert!(c.validate().is_err());
        c.client_id = "kein-guid".into();
        c.authority_host = "https://login.microsoftonline.com".into();
        assert!(c.validate().is_err());
    }

    #[test]
    fn mock_env_points_everything_to_the_mock() {
        let mut c = AuthConfig::default();
        c.apply_env(|k| (k == "BERGWORK_GRAPH_MOCK").then(|| "http://127.0.0.1:4545/".to_string()));
        assert_eq!(c.authority_host, "http://127.0.0.1:4545");
        assert_eq!(c.graph_base_url, "http://127.0.0.1:4545/v1.0");
        assert!(c.is_mock());
        assert!(c.validate().is_ok());
    }

    #[test]
    fn empty_saved_client_id_falls_back_to_the_built_in_one() {
        const BUILT_IN: &str = "2dfbee8d-69e4-42d8-8d73-f3a5b8e0fdb3";
        // Datei eines 0.1.3-Builds ohne eingebaute ID: nur Mandant gespeichert, clientId leer
        let mut old: AuthConfig = serde_json::from_str(r#"{"clientId":"","tenantId":"organizations","authorityHost":"https://login.microsoftonline.com","graphBaseUrl":"https://graph.microsoft.com/v1.0"}"#).unwrap();
        old.fill_build_client_id(BUILT_IN);
        assert_eq!(old.client_id, BUILT_IN);
        assert_eq!(old.tenant_id, "organizations");
        // eigene Registrierung der IT bleibt
        let mut own = AuthConfig { client_id: "11111111-2222-3333-4444-555555555555".into(), ..Default::default() };
        own.fill_build_client_id(BUILT_IN);
        assert_eq!(own.client_id, "11111111-2222-3333-4444-555555555555");
        // Build ohne eingebaute ID: bleibt leer (die App zeigt dann „Mit Microsoft 365 verbinden“)
        let mut none = AuthConfig { client_id: String::new(), ..Default::default() };
        none.fill_build_client_id("");
        assert_eq!(none.client_id, "");
    }

    #[test]
    fn saves_only_patched_fields() {
        let dir = std::env::temp_dir().join(format!("bergwork-auth-cfg-{}", std::process::id()));
        let saved = AuthConfig::save_patch(&dir, ConfigPatch { client_id: Some("11111111-2222-3333-4444-555555555555".into()), tenant_id: Some("organizations".into()), ..Default::default() }).unwrap();
        assert_eq!(saved.tenant_id, "organizations");
        assert!(AuthConfig::save_patch(&dir, ConfigPatch { tenant_id: Some("kaputt tenant".into()), ..Default::default() }).is_err());
        let raw = std::fs::read_to_string(dir.join(FILE)).unwrap();
        assert!(raw.contains("11111111-2222-3333-4444-555555555555"));
        std::fs::remove_dir_all(dir).unwrap();
    }
}
