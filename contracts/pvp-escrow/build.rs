use std::{env, fs, process::Command};

fn main() {
    let rustc = Command::new(env::var_os("RUSTC").unwrap())
        .arg("--version")
        .output()
        .expect("read compiler version");
    assert!(rustc.status.success());
    let version = String::from_utf8(rustc.stdout).unwrap();
    println!(
        "cargo:rustc-env=RUSTC_VERSION={}",
        version.split_whitespace().nth(1).unwrap()
    );

    println!("cargo:rerun-if-changed=../Cargo.lock");
    let lock = fs::read_to_string("../Cargo.lock").expect("read workspace lockfile");
    let sdk = lock
        .split("[[package]]")
        .find(|entry| entry.lines().any(|line| line == r#"name = "soroban-sdk""#))
        .expect("locked soroban-sdk");
    let version = sdk
        .lines()
        .find_map(|line| line.strip_prefix("version = "))
        .unwrap();
    println!(
        "cargo:rustc-env=SOROBAN_SDK_VERSION={}",
        version.trim_matches('"')
    );
}
