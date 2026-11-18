use tauri::Manager;
use tauri_plugin_window_state::{StateFlags, WindowExt};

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
