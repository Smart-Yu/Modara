//! The Windows checks use a private copy of the binary and a dedicated WebView2
//! directory. A browser profile setting on its own must not hide a user's window.
use std::path::{Path, PathBuf};

fn isolated_profile(portable: bool, exe: &Path, profile: &Path, browser: Option<&Path>) -> bool {
    if browser != Some(profile) {
        return false;
    }
    if portable {
        return ["webview", "webview-restart"]
            .iter()
            .any(|name| exe.with_file_name(name) == profile);
    }
    // A no-argument startup test must use a pristine copy under .build/verify-<guid>.
    let Some(directory) = exe.parent() else {
        return false;
    };
    profile == exe.with_file_name("webview-default-test")
        && directory.parent().is_some_and(|p| p.ends_with(".build"))
        && directory
            .file_name()
            .and_then(|p| p.to_str())
            .and_then(|p| p.strip_prefix("verify-"))
            .is_some_and(|id| id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit()))
}

pub(crate) fn requested() -> bool {
    let Some(profile) = std::env::var_os("MODARA_TEST_PROFILE") else {
        return false;
    };
    let browser = std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").map(PathBuf::from);
    let portable = std::env::args_os().skip(1).any(|a| a == "--portable");
    if std::env::current_exe()
        .is_ok_and(|exe| isolated_profile(portable, &exe, Path::new(&profile), browser.as_deref()))
    {
        return true;
    }
    // Never fall back to opening a visible window in an invalid test run.
    eprintln!("Invalid Modara test profile");
    std::process::exit(2)
}

#[cfg(test)]
mod tests {
    use super::isolated_profile;
    use std::path::Path;

    #[test]
    fn only_the_explicit_local_test_profile_can_hide_a_portable_window() {
        let exe = Path::new("isolated").join("Modara.exe");
        for label in ["webview", "webview-restart"] {
            let profile = exe.with_file_name(label);
            assert!(isolated_profile(true, &exe, &profile, Some(&profile)));
            assert!(!isolated_profile(false, &exe, &profile, Some(&profile)));
            assert!(!isolated_profile(true, &exe, &profile, None));
            assert!(!isolated_profile(
                true,
                &exe,
                &profile,
                Some(Path::new("elsewhere"))
            ));
        }
        for other in [
            Path::new("webview").to_owned(),
            exe.with_file_name("Forma-data"),
        ] {
            assert!(!isolated_profile(true, &exe, &other, Some(&other)));
        }
    }
    #[test]
    fn normal_entry_can_only_be_isolated_in_a_disposable_directory() {
        let test = Path::new(".build/verify-1234567890abcdef1234567890abcdef/Modara.exe");
        let real = Path::new("Downloads/Modara.exe");
        for (binary, allowed) in [(test, true), (real, false)] {
            let profile = binary.with_file_name("webview-default-test");
            assert_eq!(
                isolated_profile(false, binary, &profile, Some(&profile)),
                allowed
            );
            assert!(!isolated_profile(true, binary, &profile, Some(&profile)));
            assert!(!isolated_profile(false, binary, &profile, None));
        }
    }
}
