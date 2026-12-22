fn main() {
    // Android NDK r27 defaults to 4 KiB ELF segments. Support 16 KiB devices
    // as well, including when Gradle packages the shared library uncompressed.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("android") {
        println!("cargo:rustc-link-arg-cdylib=-Wl,-z,max-page-size=16384");
        println!("cargo:rustc-link-arg-cdylib=-Wl,-z,common-page-size=16384");
    }
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("ios") {
        println!("cargo:rerun-if-changed=../ios/MobileNavigation.m");
        cc::Build::new()
            .file("../ios/MobileNavigation.m")
            .flag("-fobjc-arc")
            .compile("foxnio_navigation");
        println!("cargo:rustc-link-lib=framework=WebKit");
    }
    tauri_build::build()
}
