fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(
            tauri_build::AppManifest::new()
                .commands(&["open_external_url", "master_reset"]),
        ),
    )
    .expect("falha ao executar tauri-build");
}
