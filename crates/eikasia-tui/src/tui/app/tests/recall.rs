//! Double-click and double-Esc recall of queued prompts.

use super::*;

fn queued_app(tx: &UnboundedSender<Command>, prompts: &[&str]) -> App {
    let mut app = app_with_panes(&["s1"]);
    app.focused = 0;
    app.views[0].session.status = SessionStatus::Running;
    app.focus = Focus::Input;
    app.input.enter_insert();
    for text in prompts {
        app.accept_queued_prompt("s1", text);
    }
    let _ = tx;
    app
}

fn queued_row(app: &mut App, needle: &str) -> (u16, u16) {
    let _ = render_text(app, 80, 24);
    app.views[0].ensure_text_lines();
    let line = app.views[0]
        .text_lines
        .iter()
        .position(|line| line.contains(needle))
        .unwrap_or_else(|| panic!("queued row containing {needle:?}"));
    let rect = app.pane_areas[0];
    let borders = pane_borders(&app.pane_areas, 0);
    let row =
        rect.y + u16::from(borders.contains(Borders::TOP)) + (line - app.views[0].scroll) as u16;
    let column = rect.x + u16::from(borders.contains(Borders::LEFT)) + 2;
    (column, row)
}

fn double_click(app: &mut App, tx: &UnboundedSender<Command>, column: u16, row: u16) {
    let click = |kind| MouseEvent {
        kind,
        column,
        row,
        modifiers: KeyModifiers::NONE,
    };
    app.handle_mouse(click(MouseEventKind::Down(MouseButton::Left)), tx);
    app.handle_mouse(click(MouseEventKind::Up(MouseButton::Left)), tx);
    app.handle_mouse(click(MouseEventKind::Down(MouseButton::Left)), tx);
    app.handle_mouse(click(MouseEventKind::Up(MouseButton::Left)), tx);
}

#[test]
fn double_clicking_an_accepted_queued_prompt_recalls_that_index() {
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let mut app = queued_app(&tx, &["first queued", "second queued"]);
    let (column, row) = queued_row(&mut app, "first queued");

    double_click(&mut app, &tx, column, row);

    let command = find_command(&mut rx, |command| {
        matches!(command, Command::RecallQueued { .. })
    })
    .expect("a double click on an accepted row asks the daemon");
    match command {
        Command::RecallQueued { session_id, index } => {
            assert_eq!(session_id, "s1");
            assert_eq!(index, Some(0), "the clicked row's daemon index");
        }
        _ => unreachable!(),
    }
    assert!(app.recall_inflight);
    assert_eq!(app.queue_len("s1"), 2, "local rows wait for the reply");
    assert_eq!(app.input.text(), "", "nothing typed into the input yet");
}

#[test]
fn double_clicking_a_plain_transcript_row_never_recalls() {
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let mut app = queued_app(&tx, &["queued row"]);
    app.views[0].events.push(SessionEvent::new(
        "s1",
        1,
        EventKind::AssistantMessage,
        serde_json::json!({"text": "plain transcript text", "model": "test"}),
    ));
    while rx.try_recv().is_ok() {}

    let (column, row) = queued_row(&mut app, "plain transcript text");
    double_click(&mut app, &tx, column, row);

    assert!(
        find_command(&mut rx, |command| matches!(
            command,
            Command::RecallQueued { .. }
        ))
        .is_none(),
        "a row that is not queued must not recall"
    );
    assert_eq!(app.queue_len("s1"), 1);
}

#[test]
fn a_recalled_reply_refills_the_input_and_updates_the_queue() {
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let mut app = queued_app(&tx, &["first queued", "second queued"]);
    assert!(app.request_recall("s1", Some(0), &tx));
    while rx.try_recv().is_ok() {}

    app.handle_event(
        Event::RecalledQueued {
            session_id: "s1".into(),
            result: eikasia_core::RecallPromptResult {
                session_id: "s1".into(),
                text: "first queued".into(),
                images: vec!["shots/one.png".into()],
                queued: vec!["second queued".into()],
            },
        },
        &tx,
    );

    assert!(!app.recall_inflight);
    assert_eq!(app.input.text(), "first queued");
    assert!(matches!(app.focus, Focus::Input));
    assert_eq!(app.pending_images, vec!["shots/one.png".to_string()]);
    assert_eq!(app.queue_len("s1"), 1);
    assert_eq!(
        app.queues["s1"].first().map(|prompt| prompt.text.as_str()),
        Some("second queued")
    );
    assert_eq!(app.last_saved_draft, "first queued");
    let saved = find_command(&mut rx, |command| {
        matches!(command, Command::DraftSet { .. })
    })
    .expect("the restored draft is saved");
    assert!(
        matches!(saved, Command::DraftSet { ref session_id, ref text } if session_id == "s1" && text == "first queued")
    );
    // The cursor sits at the end: typing appends to the recalled text.
    type_text(&mut app, &tx, "!");
    assert_eq!(app.input.text(), "first queued!");
}

#[test]
fn double_escape_in_the_input_recalls_the_newest_queued_prompt() {
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let mut app = queued_app(&tx, &["first queued", "second queued"]);
    while rx.try_recv().is_ok() {}
    let esc = KeyEvent::new(KeyCode::Esc, KeyModifiers::NONE);

    // First Esc leaves insert mode and only arms the gesture.
    app.handle_input_key(esc, &tx);
    assert!(
        find_command(&mut rx, |command| matches!(
            command,
            Command::RecallQueued { .. }
        ))
        .is_none(),
        "one Esc never recalls"
    );
    assert!(app.recall_esc_at.is_some());

    // The second Esc inside the window recalls the newest daemon entry.
    app.handle_input_key(esc, &tx);
    let command = find_command(&mut rx, |command| {
        matches!(command, Command::RecallQueued { .. })
    })
    .expect("the double Esc recalls");
    match command {
        Command::RecallQueued { session_id, index } => {
            assert_eq!(session_id, "s1");
            assert_eq!(index, Some(1), "the newest queued prompt");
        }
        _ => unreachable!(),
    }
    assert!(app.recall_esc_at.is_none());
}

#[test]
fn a_slow_second_escape_starts_a_new_streak_instead_of_recalling() {
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let mut app = queued_app(&tx, &["queued one"]);
    app.input.set_plain(true);
    app.input.enter_insert();
    while rx.try_recv().is_ok() {}
    let esc = KeyEvent::new(KeyCode::Esc, KeyModifiers::NONE);

    // Simulate a first Esc that arrived > 500 ms ago.
    app.recall_esc_at = Some(Instant::now() - Duration::from_millis(600));
    app.handle_input_key(esc, &tx);
    assert!(
        find_command(&mut rx, |command| matches!(
            command,
            Command::RecallQueued { .. }
        ))
        .is_none(),
        "a stale first Esc must not pair with the next one"
    );
    assert!(app.recall_esc_at.is_some(), "the press arms a fresh streak");

    // An immediate second press pairs with that fresh streak.
    app.handle_input_key(esc, &tx);
    assert!(find_command(&mut rx, |command| matches!(
        command,
        Command::RecallQueued { .. }
    ))
    .is_some());
}

#[test]
fn search_and_picker_own_escape_before_the_recall_gesture() {
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let mut app = queued_app(&tx, &["queued one"]);
    app.input.enter_normal();
    while rx.try_recv().is_ok() {}
    let esc = KeyEvent::new(KeyCode::Esc, KeyModifiers::NONE);

    // Arm a first press.
    app.handle_input_key(esc, &tx);
    assert!(app.recall_esc_at.is_some());

    // A running search consumes the next Esc and resets the recall streak.
    app.transcript_search = Some(TranscriptSearch {
        session_id: "s1".into(),
        query: "x".into(),
        matches: vec![0],
        current: 0,
        forward: true,
    });
    app.handle_key(esc, &tx);
    assert!(app.transcript_search.is_none(), "search closes first");
    assert!(app.recall_esc_at.is_none(), "the streak is reset");
    assert!(find_command(&mut rx, |command| matches!(
        command,
        Command::RecallQueued { .. }
    ))
    .is_none());

    // A picker owns Esc as well: closing it must not recall.
    app.open_picker(PickerKind::Sessions, &tx);
    assert!(app.picker.is_some());
    while rx.try_recv().is_ok() {}
    app.handle_key(esc, &tx);
    assert!(app.picker.is_none(), "the picker closes on Esc");
    assert!(
        find_command(&mut rx, |command| matches!(
            command,
            Command::RecallQueued { .. }
        ))
        .is_none(),
        "closing the picker never recalls"
    );
}

#[test]
fn prompt_recalled_notification_replaces_the_daemon_queue() {
    let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
    let mut app = queued_app(&tx, &["first queued", "second queued"]);

    app.handle_event(
        Event::Notification(eikasia_core::Notification::new(
            "prompt.recalled",
            serde_json::json!({"session_id": "s1", "queued": ["second queued"]}),
        )),
        &tx,
    );

    assert_eq!(app.queue_len("s1"), 1);
    assert_eq!(
        app.queues["s1"].first().map(|prompt| prompt.text.as_str()),
        Some("second queued")
    );
}

#[test]
fn a_failed_recall_refreshes_the_queue_and_ignores_a_second_gesture() {
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let mut app = queued_app(&tx, &["first queued", "second queued"]);
    assert!(app.request_recall("s1", Some(0), &tx));
    assert!(
        !app.request_recall("s1", Some(1), &tx),
        "a recall already in flight is not repeated"
    );
    let sent = drain_commands(&mut rx);
    assert_eq!(
        sent.iter()
            .filter(|command| matches!(command, Command::RecallQueued { .. }))
            .count(),
        1
    );

    app.handle_event(
        Event::Error {
            context: "recall".into(),
            message: "queued prompt index is out of range: the queue changed".into(),
        },
        &tx,
    );
    assert!(!app.recall_inflight);
    assert!(app.error.is_some());
    let sync = find_command(&mut rx, |command| {
        matches!(command, Command::SyncQueue { .. })
    })
    .expect("a failed recall asks for a fresh queue");
    assert!(matches!(sync, Command::SyncQueue { ref session_id } if session_id == "s1"));
    assert_eq!(
        app.queue_len("s1"),
        2,
        "the rows stay until the resync reply"
    );
}
