fn main() {
  // tauri-build embeds the app icons into the binary via include_bytes!, but it
  // only emits rerun-if-changed for tauri.conf.json. Editing an icon therefore
  // leaves a stale icon compiled into the binary with no rebuild, which shows up
  // as the old artwork in the Dock. Track the icons explicitly.
  println!("cargo:rerun-if-changed=icons");

  tauri_build::build()
}
