#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    // Window state persistence: records size, position, maximised and
    // fullscreen state on exit and restores them on the next launch.
    // Default StateFlags::all() also covers VISIBLE/DECORATIONS, so a window
    // that was maximised (or moved to a second monitor) reopens that way.
    .plugin(tauri_plugin_window_state::Builder::default().build())
    .setup(|app| {
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      Ok(())
    })
    .run(tauri::generate_context!())
    .expect("error while building tauri application");
}
