// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 zickrian

//! `isled --agent-hook claude|codex`: run by the AI, it passes its hook events to isled and asks the island
//! about permissions. With no answer (no isled, no reply in time) it prints nothing: the AI asks in its terminal.
//! What it reads and answers is isle-core's (agents/payload.rs), the same on Windows; here it goes on D-Bus.

use std::path::PathBuf;
use std::time::Duration;

use isle_core::agents::payload::{
    self, ANSWER, ANSWERED_EVERY, FIND_CALL_FOR, TIMEOUT, ai_of, decision, has_result,
    pending_call, read_on,
};
use serde_json::Value;
use zbus::proxy::{CacheProperties, MethodFlags};

use super::{Event, Request};

/// `args` are what follows `--agent-hook`: the AI, then (Codex) its JSON as the last.
pub async fn run(args: &[String]) {
    // Grok runs Claude's hooks itself, so a claude hook whose parent is grok is Grok.
    let ai = ai_of(args.first().map(String::as_str), &parent_names());
    // Codex's old `notify` passes its JSON as the last argument; hooks pass theirs on stdin.
    let rest = args.get(1..).unwrap_or_default();
    let payload = payload::payload_of(ai, rest, || payload::read_payload(std::io::stdin()));
    let Some(payload) = payload else { return };
    if matches!(ai, Some("claude" | "grok"))
        && let Some(session) = payload["session_id"].as_str()
    {
        let _ = tokio::time::timeout(TIMEOUT, mark_tab(session)).await;
    }
    if payload::asks(&payload) {
        let Some(request) = payload::request(ai.unwrap_or_default(), &payload, ancestors) else {
            return;
        };
        // Answered in its terminal first, the AI leaves its hook waiting: it ends itself, and with it the
        // island's alert.
        tokio::select! {
            answer = tokio::time::timeout(ANSWER, decide(&request)) => {
                if let Ok(Ok(answer)) = answer
                    && let Some(output) = decision(ai.unwrap_or_default(), &answer, &payload)
                {
                    println!("{output}");
                }
            }
            () = answered_elsewhere(&payload), if payload::watches_transcript(ai) => {}
        }
        return;
    }
    if let Some(event) = payload::event_of(ai, &payload, ancestors) {
        let _ = tokio::time::timeout(TIMEOUT, send(&event)).await;
    }
}

/// What Ghostty's notifications carry for Isle: this title, and the session as their body.
const TAB_MARK: &str = "isle-agent-tab";

/// A tab marked this recently is not marked again: the island keeps what it learnt (see notifications.js).
const MARK_AGAIN: Duration = Duration::from_secs(10 * 60);
/// After a tab's first mark, the event waits this long, so the island knows the tab by the time it shows.
const MARK_LEAD: Duration = Duration::from_millis(60);

/// In Ghostty, has the agent's own tab post a notification naming `session` (OSC 777, written to its
/// terminal): Ghostty gives it the tab's id, Isle keeps that and takes the notification away, and a click on
/// the agent's alert goes to that tab, not only to Ghostty's window. Only while the island is there to take
/// it away (an older isled, never: it has no `Present`), and once in a while for a session, not each event.
async fn mark_tab(session: &str) {
    if std::env::var("TERM_PROGRAM").as_deref() != Ok("ghostty") || !plain_id(session) {
        return;
    }
    let Some(tty) = ghostty_terminal(&ancestors()) else {
        return;
    };
    let Some(marked) = dirs::runtime_dir().map(|dir| dir.join("isle/agent-tabs").join(session))
    else {
        return;
    };
    let tty_name = tty.to_string_lossy().into_owned();
    let recent = std::fs::metadata(&marked)
        .and_then(|file| file.modified())
        .ok()
        .and_then(|at| at.elapsed().ok())
        .is_some_and(|age| age < MARK_AGAIN);
    if recent && std::fs::read_to_string(&marked).is_ok_and(|was| was == tty_name) {
        return;
    }
    if !island_present().await.unwrap_or(false) {
        return;
    }
    // One write, so it is not cut in two by what the agent draws.
    let sequence = format!("\x1b]777;notify;{TAB_MARK};{session}\x07");
    let wrote = std::fs::OpenOptions::new()
        .write(true)
        .open(&tty)
        .and_then(|mut terminal| {
            use std::io::Write;
            terminal.write_all(sequence.as_bytes())
        });
    if wrote.is_ok() {
        if let Some(dir) = marked.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(&marked, tty_name);
        tokio::time::sleep(MARK_LEAD).await;
    }
}

/// The terminal Ghostty itself gave the agent, from the hook's parents (nearest first): the nearest one's
/// that has any, if the process Ghostty started holds the same. Inside tmux, zellij or screen there is no
/// Ghostty above, or another terminal between: `None`, and nothing is written into their panes.
fn ghostty_terminal(parents: &[u32]) -> Option<PathBuf> {
    let tty = parents.iter().copied().find_map(terminal_of)?;
    let ghostty = parents
        .iter()
        .position(|&pid| process_name(pid).is_some_and(|name| is_ghostty(&name)))?;
    let started = *parents.get(ghostty.checked_sub(1)?)?;
    (terminal_of(started).as_ref() == Some(&tty)).then_some(tty)
}

/// Ghostty's process, a debug or nightly build too.
fn is_ghostty(name: &str) -> bool {
    name == "ghostty" || name.starts_with("ghostty-")
}

/// A session id that can go in a terminal sequence as it is.
fn plain_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 100
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
}

/// The terminal process `pid` runs in (its standard input, output or error, if one is a pseudo-terminal).
fn terminal_of(pid: u32) -> Option<PathBuf> {
    (0..3).find_map(|fd| {
        std::fs::read_link(format!("/proc/{pid}/fd/{fd}"))
            .ok()
            .filter(|path| path.starts_with("/dev/pts/"))
    })
}

/// Whether isled says the island is there; never starts isled.
async fn island_present() -> zbus::Result<bool> {
    let bus = zbus::Connection::session().await?;
    let proxy: zbus::Proxy = zbus::proxy::Builder::new(&bus)
        .destination(crate::BUS_NAME)?
        .path(crate::OBJECT_PATH)?
        .interface("io.github.zickrian.isle.Agents1")?
        .cache_properties(CacheProperties::No)
        .build()
        .await?;
    proxy
        .call_with_flags::<_, _, bool>("Present", MethodFlags::NoAutoStart.into(), &())
        .await?
        .ok_or_else(|| zbus::Error::Failure("no answer".into()))
}

/// Asks the island and waits; "" for no answer. Never starts isled.
async fn decide(request: &Request) -> zbus::Result<String> {
    let bus = zbus::conn::Builder::session()?
        .method_timeout(ANSWER)
        .build()
        .await?;
    let proxy: zbus::Proxy = zbus::proxy::Builder::new(&bus)
        .destination(crate::BUS_NAME)?
        .path(crate::OBJECT_PATH)?
        .interface("io.github.zickrian.isle.Agents1")?
        .cache_properties(CacheProperties::No)
        .build()
        .await?;
    let json = serde_json::to_string(request).unwrap_or_default();
    proxy
        .call_with_flags::<_, _, String>("Decide", MethodFlags::NoAutoStart.into(), &(json,))
        .await?
        .ok_or_else(|| zbus::Error::Failure("no answer".into()))
}

/// Resolves once the permission was answered in Claude Code's own terminal: the transcript has the call's
/// result. Codex waits for the hook instead. Never resolves without a transcript or the call in it.
async fn answered_elsewhere(payload: &Value) {
    let path = payload["transcript_path"].as_str().map(PathBuf::from);
    let mut found = None;
    for _ in 0..FIND_CALL_FOR {
        found = path
            .as_deref()
            .and_then(|path| pending_call(path, &payload["tool_name"], &payload["tool_input"]));
        if found.is_some() {
            break;
        }
        tokio::time::sleep(ANSWERED_EVERY).await;
    }
    let (Some(path), Some((id, mut read))) = (path, found) else {
        return std::future::pending().await;
    };
    loop {
        if read_on(&path, &mut read).is_some_and(|text| has_result(&text, &id)) {
            return;
        }
        tokio::time::sleep(ANSWERED_EVERY).await;
    }
}

/// Never starts isled: when it is not running there is no island to tell.
async fn send(event: &Event) -> zbus::Result<()> {
    let bus = zbus::Connection::session().await?;
    let proxy: zbus::Proxy = zbus::proxy::Builder::new(&bus)
        .destination(crate::BUS_NAME)?
        .path(crate::OBJECT_PATH)?
        .interface("io.github.zickrian.isle.Agents1")?
        .cache_properties(CacheProperties::No)
        .build()
        .await?;
    let json = serde_json::to_string(event).unwrap_or_default();
    proxy
        .call_with_flags::<_, _, ()>("Report", MethodFlags::NoAutoStart.into(), &(json,))
        .await?;
    Ok(())
}

/// Names of this hook's parent processes, nearest first.
fn parent_names() -> Vec<String> {
    ancestors().into_iter().filter_map(process_name).collect()
}

/// `comm`, else the executable's file name when that is blank.
fn process_name(pid: u32) -> Option<String> {
    let comm = std::fs::read_to_string(format!("/proc/{pid}/comm")).ok();
    let comm = comm
        .as_deref()
        .map(str::trim)
        .filter(|name| !name.is_empty());
    if let Some(name) = comm {
        return Some(name.to_owned());
    }
    std::fs::read_link(format!("/proc/{pid}/exe"))
        .ok()
        .and_then(|path| {
            path.file_name()
                .map(|name| name.to_string_lossy().into_owned())
        })
}

/// This hook's parent processes, nearest first, up to init: the AI, its shell, and the terminal or
/// editor whose window it runs in.
fn ancestors() -> Vec<u32> {
    let mut pids = Vec::new();
    let mut pid = std::os::unix::process::parent_id();
    while pid > 1 && pids.len() < 32 {
        pids.push(pid);
        let Some(parent) = std::fs::read_to_string(format!("/proc/{pid}/stat"))
            .ok()
            .and_then(|stat| parent_of(&stat))
        else {
            break;
        };
        pid = parent;
    }
    pids
}

/// The parent's pid in a /proc/<pid>/stat line; the command name in brackets may hold spaces or ')'.
fn parent_of(stat: &str) -> Option<u32> {
    stat.rsplit_once(')')?
        .1
        .split_whitespace()
        .nth(1)?
        .parse()
        .ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_plain_session_ids_go_in_a_terminal_sequence() {
        assert!(plain_id("0f6c2a1e-6b1d-4c3e-9a77-2f1c0d9e8b4a"));
        assert!(!plain_id(""));
        assert!(!plain_id("a;b"));
        assert!(!plain_id("a\x07b"));
        assert!(!plain_id(&"a".repeat(101)));
    }

    #[test]
    fn a_tab_is_marked_only_in_ghosttys_own_terminal() {
        assert!(
            is_ghostty("ghostty") && is_ghostty("ghostty-debug") && !is_ghostty("tmux: server")
        );
        // The tests run under no Ghostty this process started a terminal for.
        assert_eq!(ghostty_terminal(&[]), None);
        assert_eq!(ghostty_terminal(&[std::process::id()]), None);
    }

    #[test]
    fn reads_the_parent_from_a_stat_line() {
        assert_eq!(parent_of("1234 (bash) S 1200 1234 1234 0"), Some(1200));
        // A name with spaces and a closing bracket of its own.
        assert_eq!(parent_of("77 (Web Content) x) S 42 77 77 0"), Some(42));
        assert_eq!(parent_of("garbage"), None);
    }

    #[test]
    fn finds_its_parents() {
        let pids = ancestors();
        assert_eq!(pids.first(), Some(&std::os::unix::process::parent_id()));
        assert!(pids.iter().all(|&pid| pid > 1));
    }

    #[test]
    fn events_carry_this_hooks_parents() {
        let done = payload::event_of(
            Some("codex"),
            &serde_json::json!({"type": "agent-turn-complete", "thread-id": "0199a", "cwd": "/home/a/code/site"}),
            ancestors,
        )
        .unwrap();
        // Where the hook runs: so its window is told from others that name the project.
        assert_eq!(done.pids, ancestors());
        assert_eq!(done.project, "site");
    }
}
