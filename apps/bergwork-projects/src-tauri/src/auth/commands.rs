//! Tauri-Befehle der Anmeldung (Frontend: src/graph/auth.ts, `tauriAuth()`).
//! Alles Blockierende (Browser abwarten, HTTP, Schlüsselbund) läuft in `spawn_blocking`.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use serde::Serialize;
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use super::{follow_without_browser, platform_receiver, system_account_hint, Account, Auth, AuthConfig, AuthError, ConfigPatch, ConsentResult, NoticeReturn, ReceiverFactory, RedirectReceiver};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicConfig {
    client_id: String,
    tenant_id: String,
    authority_host: String,
    graph_base_url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    redirect_port: Option<u16>,
    /// Refresh-Token übersteht einen Neustart (Schlüsselbund vorhanden)
    persistent: bool,
    mock: bool,
    /// Client-ID ist die mit der App ausgelieferte Registrierung von berg:work (keine eigene der IT)
    built_in: bool,
}

fn public(cfg: AuthConfig, persistent: bool) -> PublicConfig {
    let mock = cfg.is_mock();
    let built_in = cfg.uses_built_in();
    PublicConfig { client_id: cfg.client_id, tenant_id: cfg.tenant_id, authority_host: cfg.authority_host, graph_base_url: cfg.graph_base_url, redirect_port: cfg.redirect_port, persistent, mock, built_in }
}

fn err(e: AuthError) -> String {
    e.to_string()
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

/// System-Browser. Nur gegen den lokalen Mock: mit BERGWORK_AUTH_AUTO_FOLLOW=1 ohne Browser (E2E-Tests), mit
/// BERGWORK_AUTH_BROWSER=<programm> (dazu BERGWORK_AUTH_BROWSER_ARGS, durch Leerzeichen getrennt) in diesem Browser –
/// Prüfung der Endseite und des Fokus mit eigenem Browserprofil statt des Standardbrowsers
fn opener(app: AppHandle, cfg: &AuthConfig) -> impl Fn(&str) -> Result<(), String> + Sync {
    let mock = cfg.is_mock();
    let auto = mock && std::env::var_os("BERGWORK_AUTH_AUTO_FOLLOW").is_some();
    let browser = std::env::var_os("BERGWORK_AUTH_BROWSER").filter(|_| mock);
    let args: Vec<String> = std::env::var("BERGWORK_AUTH_BROWSER_ARGS").map(|a| a.split_whitespace().map(str::to_owned).collect()).unwrap_or_default();
    move |url: &str| {
        if auto {
            return follow_without_browser(url);
        }
        if let Some(program) = &browser {
            let mut child = std::process::Command::new(program).args(&args).arg(url).spawn().map_err(|e| e.to_string())?;
            std::thread::spawn(move || child.wait());
            return Ok(());
        }
        app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
    }
}

/// Schritt im Browser: Rückweg dieses Geräts, der sich eine Antwort aus dem Browser merkt. Kam eine (auch ein Fehler),
/// holt sich die App danach nach vorn – die Endseite im Browser sagt genau das (auth/redirect.rs).
async fn in_browser<T: Send + 'static>(app: AppHandle, f: impl FnOnce(ReceiverFactory<'_>) -> Result<T, String> + Send + 'static) -> Result<T, String> {
    let returned = Arc::new(AtomicBool::new(false));
    let seen = Arc::clone(&returned);
    let r = blocking(move || {
        let receiver = move |cfg: &AuthConfig| -> Result<Box<dyn RedirectReceiver>, AuthError> { Ok(Box::new(NoticeReturn::new(platform_receiver(cfg)?, Arc::clone(&seen)))) };
        f(&receiver)
    })
    .await;
    #[cfg(desktop)]
    if returned.load(Ordering::Relaxed) {
        crate::window_front::bring_to_front(&app);
    }
    #[cfg(not(desktop))]
    let _ = (app, returned.load(Ordering::Relaxed));
    r
}

#[tauri::command]
pub async fn graph_auth_get_config(auth: State<'_, Arc<Auth>>) -> Result<PublicConfig, String> {
    Ok(public(auth.config(), auth.persistent()))
}

#[tauri::command]
pub async fn graph_auth_set_config(auth: State<'_, Arc<Auth>>, patch: ConfigPatch) -> Result<PublicConfig, String> {
    let auth = auth.inner().clone();
    blocking(move || auth.set_config(patch).map(|c| public(c, auth.persistent()))).await
}

/// Anmelden (zweistufig, auth/mod.rs `Auth::login`); `hint`: bekannte Adresse, sonst das Konto des Rechners
#[tauri::command]
pub async fn graph_auth_login(app: AppHandle, auth: State<'_, Arc<Auth>>, hint: Option<String>) -> Result<Account, String> {
    let auth = auth.inner().clone();
    in_browser(app.clone(), move |receiver| {
        let open = opener(app, &auth.config());
        let hint = hint.filter(|h| !h.trim().is_empty()).or_else(|| if auth.config().is_mock() { None } else { system_account_hint() });
        auth.login(hint.as_deref(), &open, receiver).map_err(err)
    })
    .await
}

/// Wartende Anmeldung (Stufe 1 geklappt, Freigabe der IT fehlt): Konto samt Mandant, sonst null
#[tauri::command]
pub async fn graph_auth_pending(auth: State<'_, Arc<Auth>>) -> Result<Option<Account>, String> {
    Ok(auth.pending())
}

/// Still prüfen, ob die Freigabe inzwischen da ist: Konto = angemeldet, null = fehlt noch
#[tauri::command]
pub async fn graph_auth_check_consent(auth: State<'_, Arc<Auth>>) -> Result<Option<Account>, String> {
    let auth = auth.inner().clone();
    blocking(move || auth.check_consent().map_err(err)).await
}

/// Angemeldet: still nachholen, was die IT inzwischen freigegeben hat (Berechtigungen neu lesen, kein Browser);
/// wartende Anmeldung: wie `graph_auth_check_consent`. Konto mit aktuellen Berechtigungen oder null.
#[tauri::command]
pub async fn graph_auth_refresh_scopes(auth: State<'_, Arc<Auth>>) -> Result<Option<Account>, String> {
    let auth = auth.inner().clone();
    blocking(move || auth.refresh_scopes().map_err(err)).await
}

/// „Ich bin Administrator – für die ganze Firma zustimmen“: Administratorzustimmung im Browser, danach angemeldet
#[tauri::command]
pub async fn graph_auth_consent_self(app: AppHandle, auth: State<'_, Arc<Auth>>, hint: Option<String>) -> Result<Account, String> {
    let auth = auth.inner().clone();
    in_browser(app.clone(), move |receiver| {
        let open = opener(app, &auth.config());
        auth.consent_interactive(hint.as_deref().filter(|h| !h.trim().is_empty()), &open, receiver).map_err(err)
    })
    .await
}

/// Mandanten-ID (GUID) zur Domain einer Firmenadresse, ohne Anmeldung; null bei freien Anbietern/offline
#[tauri::command]
pub async fn graph_auth_tenant_of(auth: State<'_, Arc<Auth>>, email: String) -> Result<Option<String>, String> {
    let auth = auth.inner().clone();
    blocking(move || Ok(auth.tenant_of(&email))).await
}

/// Firmenadresse, mit der dieser Rechner angemeldet ist (Windows), als Vorschlag
#[tauri::command]
pub async fn graph_auth_account_hint() -> Result<Option<String>, String> {
    blocking(|| Ok(system_account_hint())).await
}

#[tauri::command]
pub async fn graph_auth_logout(auth: State<'_, Arc<Auth>>) -> Result<(), String> {
    let auth = auth.inner().clone();
    blocking(move || {
        auth.logout();
        Ok(())
    })
    .await
}

/// Wartenden Browser-Schritt abbrechen (Tab geschlossen, falsches Konto …): Anmeldung endet sofort mit `cancelled: …`
#[tauri::command]
pub async fn graph_auth_cancel(auth: State<'_, Arc<Auth>>) -> Result<(), String> {
    auth.cancel_login();
    Ok(())
}

/// Kontowechsel entschieden: `keepNew` = mit dem neuen Konto weiter, sonst bisheriges Konto wieder angemeldet (Konto
/// oder null, falls dessen Refresh-Token fehlt)
#[tauri::command]
pub async fn graph_auth_decide_switch(auth: State<'_, Arc<Auth>>, keep_new: bool) -> Result<Option<Account>, String> {
    let auth = auth.inner().clone();
    blocking(move || Ok(auth.decide_switch(keep_new))).await
}

#[tauri::command]
pub async fn graph_auth_account(auth: State<'_, Arc<Auth>>) -> Result<Option<Account>, String> {
    Ok(auth.account())
}

#[tauri::command]
pub async fn graph_auth_token(auth: State<'_, Arc<Auth>>, force_refresh: Option<bool>) -> Result<String, String> {
    let auth = auth.inner().clone();
    blocking(move || auth.token(force_refresh.unwrap_or(false)).map_err(err)).await
}

#[tauri::command]
pub async fn graph_auth_admin_consent_url(auth: State<'_, Arc<Auth>>, tenant: Option<String>) -> Result<String, String> {
    Ok(auth.admin_consent_url(tenant.as_deref()))
}

#[tauri::command]
pub async fn graph_auth_admin_consent(app: AppHandle, auth: State<'_, Arc<Auth>>, tenant: Option<String>) -> Result<ConsentResult, String> {
    let auth = auth.inner().clone();
    in_browser(app.clone(), move |receiver| {
        let open = opener(app, &auth.config());
        auth.admin_consent(tenant.as_deref(), &open, receiver).map_err(err)
    })
    .await
}
