// Copyright (c) 2026 developerasaad
// All rights reserved.

use tauri::Manager;
use tauri_plugin_window_state::{StateFlags, WindowExt};

/// WebView2 hardening — the desktop window must not behave like Edge.
///
/// tauri.conf.json already drops Edge's own chrome through
/// `additionalBrowserArgs` (msWebOOUI / msPdfOOUI / msSmartScreenProtection,
/// plus OverscrollHistoryNavigation so a horizontal swipe cannot navigate back,
/// and --disable-pinch). What browser flags cannot reach is the settings object
/// inside the running WebView2, so it is configured here once, on the UI thread:
///
///   * browser accelerator keys off — F5 / Ctrl+R (reload the whole app),
///     Ctrl+F (Edge find bar), Ctrl+P (print dialog), Ctrl+U;
///   * zoom control off — Ctrl+wheel and pinch otherwise rescale the entire
///     layout, which reads as a broken/reflowed window rather than a resize;
///   * swipe-to-navigate off — a horizontal trackpad gesture must not walk
///     through the app history;
///   * password-save and address autofill off — browser affordances with no
///     place in a business app.
///
/// Best-effort by design: every COM call result is ignored, so a WebView2
/// runtime that lacks a given settings interface still starts normally.
#[cfg(windows)]
fn harden_webview2(window: &tauri::WebviewWindow) {
  use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2Settings3, ICoreWebView2Settings4, ICoreWebView2Settings5, ICoreWebView2Settings6,
  };
  use windows_core::Interface;

  let _ = window.with_webview(|webview| {
    // SAFETY: WebView2 COM calls run on the UI thread with a live controller.
    // Every result is ignored — an older runtime lacking a settings interface
    // must still start normally.
    unsafe {
      let Ok(core) = webview.controller().CoreWebView2() else {
        return;
      };
      let Ok(settings) = core.Settings() else { return };

      // Settings (v1): zoom via ctrl+wheel / pinch would rescale the whole
      // layout, which reads as a reflowed window rather than a resize.
      let _ = settings.SetIsZoomControlEnabled(false);

      // Settings3: F5 / Ctrl+R (reload the app), Ctrl+F (find bar),
      // Ctrl+P (print), Ctrl+U (view source).
      if let Ok(settings3) = settings.cast::<ICoreWebView2Settings3>() {
        let _ = settings3.SetAreBrowserAcceleratorKeysEnabled(false);
      }

      // Settings4: "save password?" and address autofill prompts.
      if let Ok(settings4) = settings.cast::<ICoreWebView2Settings4>() {
        let _ = settings4.SetIsPasswordAutosaveEnabled(false);
        let _ = settings4.SetIsGeneralAutofillEnabled(false);
      }

      // Settings5/6: pinch zoom and swipe-to-navigate (the latter also covered
      // by OverscrollHistoryNavigation in additionalBrowserArgs).
      if let Ok(settings5) = settings.cast::<ICoreWebView2Settings5>() {
        let _ = settings5.SetIsPinchZoomEnabled(false);
      }
      if let Ok(settings6) = settings.cast::<ICoreWebView2Settings6>() {
        let _ = settings6.SetIsSwipeNavigationEnabled(false);
      }
    }
  });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    // Window state persistence: size, position, maximised and fullscreen state
    // are recorded on exit and restored on the next launch.
    //
    // VISIBLE is excluded deliberately: the window is created hidden
    // (tauri.conf.json `visible: false`) and shown only after the saved
    // geometry is applied in `setup`, so the user never sees a default-sized
    // window snap into its remembered size/position.
    .plugin(
      tauri_plugin_window_state::Builder::default()
        .with_state_flags(StateFlags::all() & !StateFlags::VISIBLE)
        .build(),
    )
    .setup(|app| {
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }

      // First launch geometry: 70% of the screen, centred. A saved window state
      // (any later launch) is applied by restore_state immediately below and
      // therefore wins over this default.
      if let Some(window) = app.get_webview_window("main") {
        #[cfg(windows)]
        harden_webview2(&window);

        if let Ok(Some(monitor)) = window.current_monitor() {
          let area = monitor.size();
          let width = (area.width as f64 * 0.70).round() as u32;
          let height = (area.height as f64 * 0.70).round() as u32;
          let _ = window.set_size(tauri::PhysicalSize::new(width, height));
        }
        let _ = window.center();

        // Restore geometry while the window is still hidden, then reveal it once.
        // (Idempotent: the plugin also restores when the window is created.)
        let _ = window.restore_state(StateFlags::all() & !StateFlags::VISIBLE);
        let _ = window.show();
        let _ = window.set_focus();
      }

      Ok(())
    })
    .run(tauri::generate_context!())
    .expect("error while building tauri application");
}
