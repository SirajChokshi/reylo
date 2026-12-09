//! A command whose standard output closes before it finishes writing exits, rather than panicking.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

struct Project(PathBuf);

impl Project {
    fn new(name: &str) -> Project {
        let dir = std::env::temp_dir().join(format!("reylo-broken-pipe-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("src/queries")).unwrap();
        std::fs::write(dir.join(".reylo.yaml"), "direct_url: sqlite:./app.db\n").unwrap();
        std::fs::write(dir.join("app.db"), "").unwrap();
        let made = Command::new(env!("CARGO_BIN_EXE_reylo")).args(["run", "create table users (id integer primary key, name text not null, email text)"]).current_dir(&dir).env_remove("DATABASE_URL").output().unwrap();
        assert!(made.status.success(), "{}", String::from_utf8_lossy(&made.stderr));
        std::fs::write(dir.join("src/queries/one.sql"), "select id, name from users where id = :id\n").unwrap();
        std::fs::write(dir.join("src/queries/two.sql"), "select id, email from users where name = :name\n").unwrap();
        std::fs::write(dir.join("src/queries/three.sql"), "select count(*) as n from users\n").unwrap();
        Project(dir)
    }
}

impl Drop for Project {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Runs `reylo` with its standard output already closed, and returns its exit code and stderr.
fn closed_stdout(args: &[&str], dir: Option<&Path>) -> (Option<i32>, String) {
    let (reader, writer) = std::io::pipe().unwrap();
    drop(reader);
    let mut command = Command::new(env!("CARGO_BIN_EXE_reylo"));
    command.args(args).stdout(writer).stderr(Stdio::piped()).env_remove("DATABASE_URL");
    if let Some(dir) = dir {
        command.current_dir(dir);
    }
    let mut child = command.spawn().unwrap();
    let mut stderr = String::new();
    child.stderr.take().unwrap().read_to_string(&mut stderr).unwrap();
    let status = child.wait().unwrap();
    (status.code(), stderr)
}

fn assert_clean(args: &[&str], dir: Option<&Path>) {
    let (code, stderr) = closed_stdout(args, dir);
    assert_eq!(code, Some(0), "{args:?} exited {code:?}: {stderr}");
    assert!(!stderr.contains("panicked") && !stderr.contains("Broken pipe"), "{args:?}: {stderr}");
}

#[test]
fn analyze_exits_when_stdout_closes_early() {
    let project = Project::new("analyze");
    let dir = Some(project.0.as_path());
    assert_clean(&["analyze", "src/queries", "--format", "typescript"], dir);
    assert_clean(&["analyze", "src/queries"], dir);
    assert_clean(&["analyze", "src/queries", "--format", "yaml"], dir);
    assert_clean(&["analyze", "src/queries", "--format", "rust"], dir);
    assert_clean(&["analyze", "src/queries/one.sql", "--format", "typescript"], dir);
}

#[test]
fn commands_that_print_exit_when_stdout_closes_early() {
    let project = Project::new("commands");
    let dir = Some(project.0.as_path());
    assert_clean(&["analyze", "--help"], None);
    assert_clean(&["--help"], None);
    assert_clean(&["--version"], None);
    assert_clean(&["lint", "--help"], None);
    assert_clean(&["lint", "src/queries"], dir);
    assert_clean(&["generate", "--help"], None);
    assert_clean(&["migrate", "--help"], None);
    assert_clean(&["db", "--help"], None);
    assert_clean(&["run", "--help"], None);
}

#[test]
fn analyze_still_prints_when_stdout_stays_open() {
    let project = Project::new("open");
    let output = Command::new(env!("CARGO_BIN_EXE_reylo")).args(["analyze", "src/queries", "--format", "typescript"]).current_dir(&project.0).env_remove("DATABASE_URL").output().unwrap();
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    let text = String::from_utf8_lossy(&output.stdout);
    assert!(text.contains("type Params = { id: number };"), "{text}");
}
