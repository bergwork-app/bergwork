//! `./bergwork-pdf.AppImage plan.pdf`: an `AppImage` goes into its own folder before the program starts, so a relative path on the
//! command line named nothing, and the app opened empty. The program has to stay in that folder (the web view finds its helpers
//! from there), but reads the command line where it was called.

use std::{
    env,
    ffi::OsString,
    path::{Path, PathBuf},
};

/// Where the `AppImage` was called: `OWD` from its runtime, otherwise the shell's `PWD`. `None` outside an `AppImage`.
fn called_from(app_image: Option<&OsString>, owd: Option<OsString>, pwd: Option<OsString>) -> Option<PathBuf> {
    app_image?;
    [owd, pwd].into_iter().flatten().map(PathBuf::from).find(|folder| folder.is_absolute() && folder.is_dir())
}

/// Goes to the folder the program was called from; hand the result to [`back_to_program`] once the command line is read, by
/// this process and, in a second one, by the single-instance plugin.
pub fn enter() -> Option<PathBuf> {
    let folder = called_from(env::var_os("APPIMAGE").as_ref(), env::var_os("OWD"), env::var_os("PWD"))?;
    let program = env::current_dir().ok()?;
    env::set_current_dir(folder).ok()?;
    Some(program)
}

pub fn back_to_program(program: Option<&Path>) {
    if let Some(program) = program {
        let _ = env::set_current_dir(program);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_app_image_was_called_from_somewhere_else() {
        let here = env::temp_dir().into_os_string();
        let gone = OsString::from("/no/such/folder");
        let app = OsString::from("/opt/bergwork.AppImage");
        assert_eq!(called_from(None, Some(here.clone()), None), None);
        assert_eq!(called_from(Some(&app), Some(here.clone()), Some(gone.clone())), Some(env::temp_dir()));
        assert_eq!(called_from(Some(&app), None, Some(here.clone())), Some(env::temp_dir()));
        assert_eq!(called_from(Some(&app), Some(gone), Some(here)), Some(env::temp_dir()));
        assert_eq!(called_from(Some(&app), Some("relative".into()), None), None);
    }
}
