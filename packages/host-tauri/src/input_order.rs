//! Keys and clicks reach the page in the order they were made (Linux).
//!
//! `WebKitGTK` hands the page its keys one at a time and its mouse events one at a time, in two rows. A page that needs longer for a letter than the
//! person has a row of keys but none of mouse events: a click beside a text field came first, the field closed with half the text, and the other
//! letters were shortcuts (measured 2026-12-28: 35 keys, the click, 27 older keys).
//!
//! So a press or a wheel turn soon after typing waits here, in the app, and with it everything after it. A mark goes behind the keys, into the same
//! row: a release of F24 without a key number, which no keyboard sends. [`PAGE`] takes it out before anyone else sees it and says so; then all keys are
//! through, and the events go on as they came. They stay the person's own, so lists, sliders, dragging and file dialogs work as always. A key after a
//! click waits until the page has had the click.
//!
//! Input methods (`IBus`, fcitx) take the keys before any window sees them and send them again, later and marked ([`FROM_INPUT_METHOD`]). So the row stands
//! before them, at the door of the program; what they send again is never held, and the mark goes through them too.
//!
//! What the app itself tells the page (a file dropped on the window) goes neither way and would come before the letters as well: [`after_keys`] gives it
//! a place in the row.
//!
//! `BERGWORK_INPUT_ORDER=off` switches it off. It switches itself off when the page does not answer twice in a row.

use std::cell::{Cell, RefCell};
use std::collections::VecDeque;
use std::rc::Rc;
use std::time::{Duration, Instant};

use gtk::gdk;
use gtk::glib::translate::{from_glib_full, ToGlibPtr};
use gtk::glib::ControlFlow;
use gtk::prelude::*;
use webkit2gtk::{LoadEvent, UserContentInjectedFrames, UserContentManagerExt, UserScript, UserScriptInjectionTime, WebView, WebViewExt};

/// The page's side, in every frame, before any script of the page.
const PAGE: &str = include_str!("input_order.js");
const TYPED_LATELY: Duration = Duration::from_secs(15);
/// Without a sign of the page. The longest standstill measured was 5.5 s; every key it takes starts this anew (75 letters took 16 s on a busy computer).
const LONGEST_WAIT: Duration = Duration::from_secs(12);
/// However busy the page is.
const LONGEST_HOLD: Duration = Duration::from_secs(60);
/// A click the page never hears of (on a scroll bar, in a list of the system) holds the next key no longer than this, unless the page is busy: then it may
/// be with that very click, and the next key waits for it ([`Order::knock`]).
const CLICK_WAIT: Duration = Duration::from_millis(500);
/// Answers in a row without a click. Movements stand between the clicks, `WebKit` joins them to one.
const KNOCKS: u32 = 6;
const KNOCK_PAUSE: Duration = Duration::from_millis(10);
/// `IBUS_HANDLED_MASK`, `IBUS_FORWARD_MASK`; fcitx uses the same bits.
const FROM_INPUT_METHOD: u32 = 1 << 24 | 1 << 25;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Kind {
    KeyDown,
    KeyUp,
    Press,
    Release,
    Wheel,
    /// Something the app does ([`after_keys`]). It waits for the keys and the clicks before it; the page does not answer it as it does a click.
    Call,
    /// Movements, the second event GDK sends for a double click, the focus of the window: only their place in the row counts.
    Other,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Waits {
    Nothing,
    ForKeys,
    ForClicks,
}

#[derive(PartialEq, Eq, Debug)]
enum Arrival {
    Passes,
    Held,
    /// Held, and the first one: the row waits for the keys now.
    Begins,
}

#[derive(PartialEq, Eq, Debug)]
enum Step<E> {
    Give(E),
    AskForKeys,
    WaitForClicks,
    Done,
}

/// The order alone, without a window. `E` is an event or a call.
struct Row<E> {
    held: VecDeque<(Kind, E)>,
    waits: Waits,
    /// The last key that went on and is not known to be through.
    typed: Option<Instant>,
    clicks_given: u32,
    clicks_heard: u32,
    /// Counts the waits, so that a time limit ends its own only.
    turn: u64,
    unanswered: u32,
    /// Since when the first of the row waits.
    since: Option<Instant>,
}

impl<E> Row<E> {
    fn new() -> Self {
        Self { held: VecDeque::new(), waits: Waits::Nothing, typed: None, clicks_given: 0, clicks_heard: 0, turn: 0, unanswered: 0, since: None }
    }

    fn arrives(&mut self, kind: Kind, now: Instant, event: impl FnOnce() -> E) -> Arrival {
        if self.waits != Waits::Nothing || !self.held.is_empty() {
            self.held.push_back((kind, event()));
            return Arrival::Held;
        }
        if kind == Kind::KeyDown {
            self.typed = Some(now);
        }
        let typed_lately = self.typed.is_some_and(|at| now.duration_since(at) < TYPED_LATELY);
        if !matches!(kind, Kind::Press | Kind::Wheel | Kind::Call) || !typed_lately || self.unanswered > 1 {
            return Arrival::Passes;
        }
        self.held.push_back((kind, event()));
        self.since = Some(now);
        self.wait(Waits::ForKeys);
        Arrival::Begins
    }

    fn wait(&mut self, what: Waits) {
        self.waits = what;
        self.turn += 1;
    }

    fn next(&mut self, now: Instant) -> Step<E> {
        let Some(&(kind, _)) = self.held.front() else {
            if self.clicks_given > self.clicks_heard {
                self.wait(Waits::ForClicks);
                return Step::WaitForClicks;
            }
            self.clicks_given = 0;
            self.clicks_heard = 0;
            return Step::Done;
        };
        match kind {
            Kind::KeyDown | Kind::KeyUp | Kind::Call if self.clicks_given > self.clicks_heard => {
                self.wait(Waits::ForClicks);
                return Step::WaitForClicks;
            }
            Kind::Press | Kind::Wheel | Kind::Call if self.typed.is_some() => {
                self.wait(Waits::ForKeys);
                return Step::AskForKeys;
            }
            Kind::KeyDown => self.typed = Some(now),
            Kind::Press | Kind::Release => self.clicks_given += 1,
            _ => {}
        }
        self.held.pop_front().map_or(Step::Done, |(_, event)| Step::Give(event))
    }

    /// The page has had every key before the mark. `true`: the row goes on.
    fn keys_through(&mut self) -> bool {
        self.unanswered = 0;
        if self.waits != Waits::ForKeys {
            return false;
        }
        self.typed = None;
        self.waits = Waits::Nothing;
        true
    }

    /// The page has had one more key. `true`: the time limit starts anew.
    fn moves_on(&mut self, now: Instant) -> bool {
        if self.waits != Waits::ForKeys || self.since.is_none_or(|since| now.duration_since(since) > LONGEST_HOLD) {
            return false;
        }
        self.turn += 1;
        true
    }

    /// The page has had a press or a release.
    fn click_heard(&mut self) -> bool {
        if self.clicks_given > self.clicks_heard {
            self.clicks_heard += 1;
        }
        if self.waits != Waits::ForClicks || self.clicks_given > self.clicks_heard {
            return false;
        }
        self.waits = Waits::Nothing;
        true
    }

    fn is_waiting(&self, turn: u64) -> bool {
        turn == self.turn && self.waits != Waits::Nothing
    }

    fn times_up(&mut self, turn: u64) -> bool {
        if !self.is_waiting(turn) {
            return false;
        }
        if self.waits == Waits::ForKeys {
            self.typed = None;
            self.unanswered += 1;
        } else {
            self.clicks_heard = self.clicks_given;
        }
        self.waits = Waits::Nothing;
        true
    }

    /// Ends the waiting; what was held, in its order.
    fn empty(&mut self) -> Vec<E> {
        self.waits = Waits::Nothing;
        self.typed = None;
        self.clicks_given = 0;
        self.clicks_heard = 0;
        self.held.drain(..).map(|(_, event)| event).collect()
    }

    /// Nothing is waited for, yet something is held: calls kept over a change of the page, and what came after them.
    fn is_kept_for_the_next_page(&self) -> bool {
        self.waits == Waits::Nothing && !self.held.is_empty()
    }

    /// Another page comes. Keys and clicks were meant for the one before; the calls stay, for the next one.
    fn page_changes(&mut self) {
        let mut held = std::mem::take(&mut self.held);
        held.retain(|(kind, _)| *kind == Kind::Call);
        self.empty();
        self.held = held;
    }
}

/// What the row of a window holds.
enum Held {
    Event(gdk::Event),
    Call(Box<dyn FnOnce()>),
}

struct Order {
    row: RefCell<Row<Held>>,
    /// An event is on its way through GTK. What arrives meanwhile comes from a dialog's own loop and must not wait for the end of it.
    giving: Cell<bool>,
}

thread_local! {
    static VIEWS: RefCell<Vec<(gtk::glib::WeakRef<WebView>, Rc<Order>)>> = const { RefCell::new(Vec::new()) };
}

/// Puts the row before `view`. Call it once, before the page loads.
pub fn install(view: &WebView) {
    if std::env::var("BERGWORK_INPUT_ORDER").is_ok_and(|value| value == "off") {
        return;
    }
    let Some(manager) = view.user_content_manager() else { return };
    manager.add_script(&UserScript::new(PAGE, UserContentInjectedFrames::AllFrames, UserScriptInjectionTime::Start, &[], &[]));
    let order = Rc::new(Order { row: RefCell::new(Row::new()), giving: Cell::new(false) });

    let row = order.clone();
    manager.connect_script_message_received(Some("inputOrderKeys"), move |_, _| {
        if row.row.borrow_mut().keys_through() {
            row.go_on();
        }
    });
    let row = order.clone();
    manager.connect_script_message_received(Some("inputOrderClick"), move |_, _| {
        if row.row.borrow_mut().click_heard() {
            row.go_on();
        }
    });
    let row = order.clone();
    manager.connect_script_message_received(Some("inputOrderAlive"), move |_, _| {
        if row.row.borrow_mut().moves_on(Instant::now()) {
            row.limit(LONGEST_WAIT);
        }
    });
    manager.register_script_message_handler("inputOrderAlive");
    manager.register_script_message_handler("inputOrderKeys");
    manager.register_script_message_handler("inputOrderClick");
    let row = order.clone();
    view.connect_load_changed(move |_, event| match event {
        LoadEvent::Started => row.row.borrow_mut().page_changes(),
        // Not before: the old page would get them and be gone. `Finished` also comes when nothing could be loaded.
        LoadEvent::Committed | LoadEvent::Finished if row.row.borrow().is_kept_for_the_next_page() => row.go_on(),
        _ => {}
    });

    let first = VIEWS.with_borrow_mut(|views| {
        views.retain(|(view, _)| view.upgrade().is_some());
        views.push((view.downgrade(), order));
        views.len() == 1
    });
    if first {
        // At the door of the program, before GTK: an input method takes the keys there already, and a view would see them late or never.
        gdk::Event::set_handler(Some(|event: &mut gdk::Event| {
            if !is_held(event) {
                gtk::main_do_event(event);
            }
        }));
    }
}

/// Runs `call` once the page of `view` has had every key and click made before it: at once when nobody typed lately, when there is no row, and at the latest
/// after the time limits. Always once, on this thread, and several in their order. Call it on the thread of the window.
pub fn after_keys(view: &WebView, call: impl FnOnce() + 'static) {
    let order = VIEWS.with_borrow(|views| views.iter().find(|(known, _)| known.upgrade().as_ref() == Some(view)).map(|(_, order)| order.clone()));
    let Some(order) = order.filter(|order| !order.giving.get()) else { return call() };
    let mut call = Some(call);
    let arrival = order.row.borrow_mut().arrives(Kind::Call, Instant::now(), || Held::Call(Box::new(call.take().expect("taken once"))));
    if arrival == Arrival::Begins {
        order.ask_for_keys();
    }
    if let Some(call) = call {
        call();
    }
}

/// The view an event is for: under the pointer, or with the focus in the window that gets the key.
fn view_of(event: &mut gdk::Event, by_focus: bool) -> Option<(WebView, Rc<Order>)> {
    let widget = gtk::event_widget(event)?;
    VIEWS.with_borrow(|views| {
        views.iter().filter_map(|(view, order)| Some((view.upgrade()?, order.clone()))).find(|(view, _)| {
            if by_focus {
                view.is_focus() && view.toplevel() == widget.toplevel()
            } else {
                *view.upcast_ref::<gtk::Widget>() == widget
            }
        })
    })
}

fn is_held(event: &mut gdk::Event) -> bool {
    let kind = match event.event_type() {
        gdk::EventType::KeyPress => Kind::KeyDown,
        gdk::EventType::KeyRelease => Kind::KeyUp,
        gdk::EventType::ButtonPress => Kind::Press,
        gdk::EventType::ButtonRelease => Kind::Release,
        gdk::EventType::Scroll => Kind::Wheel,
        // The page closes its field when the window loses the focus, so that has its place in the row as well.
        gdk::EventType::MotionNotify | gdk::EventType::DoubleButtonPress | gdk::EventType::TripleButtonPress | gdk::EventType::FocusChange => Kind::Other,
        _ => return false,
    };
    // The thumb buttons go their own way (wry). What an input method sends again was here before.
    let other_button = event.downcast_ref::<gdk::EventButton>().is_some_and(|button| button.button() > 3);
    if other_button || is_mark(event) || is_from_input_method(event) {
        return false;
    }
    let Some((view, order)) = view_of(event, matches!(event.event_type(), gdk::EventType::KeyPress | gdk::EventType::KeyRelease | gdk::EventType::FocusChange)) else { return false };
    if order.giving.get() {
        return false;
    }
    let arrival = order.row.borrow_mut().arrives(kind, Instant::now(), || Held::Event(event.clone()));
    if arrival == Arrival::Passes {
        return false;
    }
    if let (Kind::Press, Some((x, y))) = (kind, event.coords()) {
        // Every press that waits. It is asked between two keys: what lies under the pointer now is what the person pressed.
        let zoom = view.zoom_level();
        let script = format!("window.__inputOrderPressed?.({}, {})", x / zoom, y / zoom);
        view.evaluate_javascript(&script, None, None, None::<&gtk::gio::Cancellable>, |_| {});
    }
    if arrival == Arrival::Begins {
        order.ask_for_keys();
    }
    true
}

impl Order {
    fn go_on(self: &Rc<Self>) {
        loop {
            let step = self.row.borrow_mut().next(Instant::now());
            match step {
                Step::Give(event) => self.give(event),
                Step::AskForKeys => return self.ask_for_keys(),
                Step::WaitForClicks => {
                    self.limit(LONGEST_WAIT);
                    let (order, turn) = (self.clone(), self.row.borrow().turn);
                    gtk::glib::timeout_add_local(CLICK_WAIT, move || {
                        order.knock(turn, 0, 0);
                        ControlFlow::Break
                    });
                    return;
                }
                Step::Done => return self.tell_done(),
            }
        }
    }

    fn give_all(&self) {
        let events = self.row.borrow_mut().empty();
        for event in events {
            self.give(event);
        }
        self.tell_done();
    }

    /// No press waits any longer. What the page noted for one that never came to it (a menu took it) is not for the next.
    fn tell_done(&self) {
        if let Some(view) = self.view() {
            view.evaluate_javascript("window.__inputOrderDone?.()", None, None, None::<&gtk::gio::Cancellable>, |_| {});
        }
    }

    fn give(&self, held: Held) {
        match held {
            Held::Event(mut event) => {
                self.giving.set(true);
                gtk::main_do_event(&mut event);
                self.giving.set(false);
            }
            Held::Call(call) => call(),
        }
    }

    fn ask_for_keys(self: &Rc<Self>) {
        self.limit(LONGEST_WAIT);
        // A menu or a dialog that takes all input would take the mark as well, and the page would never see it.
        let here = self.view().filter(|view| gtk::grab_get_current().is_none_or(|widget| widget == *view));
        match here.as_ref().and_then(mark) {
            // Through GTK, so that it follows the keys through the input method.
            Some(mut mark) => gtk::main_do_event(&mut mark),
            None => self.give_all(),
        }
    }

    /// Asks the page something that needs no answer but its time. While it is busy with a click it does not answer; then `WebKit` hands it the mouse events it still holds.
    /// Several answers without one more click: the missing one does not come.
    fn knock(self: &Rc<Self>, turn: u64, heard_before: u32, in_vain: u32) {
        let (is_waiting, heard) = { let row = self.row.borrow(); (row.is_waiting(turn), row.clicks_heard) };
        if !is_waiting {
            return;
        }
        let in_vain = if heard == heard_before { in_vain + 1 } else { 0 };
        let Some(view) = self.view().filter(|_| in_vain <= KNOCKS) else {
            if self.row.borrow_mut().times_up(turn) {
                self.go_on();
            }
            return;
        };
        let order = self.clone();
        view.evaluate_javascript("0", None, None, None::<&gtk::gio::Cancellable>, move |_| {
            gtk::glib::timeout_add_local(KNOCK_PAUSE, move || {
                order.knock(turn, heard, in_vain);
                ControlFlow::Break
            });
        });
    }

    fn view(&self) -> Option<WebView> {
        VIEWS.with_borrow(|views| views.iter().find(|(_, order)| std::ptr::eq(order.as_ref(), self)).and_then(|(view, _)| view.upgrade()))
    }

    fn limit(self: &Rc<Self>, time: Duration) {
        let (order, turn) = (self.clone(), self.row.borrow().turn);
        gtk::glib::timeout_add_local(time, move || {
            if order.row.borrow_mut().times_up(turn) {
                order.go_on();
            }
            ControlFlow::Break
        });
    }
}

/// The mark behind the keys: a release, so that it neither types nor ends a composition.
fn mark(view: &WebView) -> Option<gdk::Event> {
    let (window, keyboard) = (view.window()?, view.display().default_seat()?.keyboard()?);
    // SAFETY: a new event of a valid type, owned from here on (`gdk::Event::new` of gdk 0.18 would copy it and leave the first behind).
    let mut event: gdk::Event = unsafe { from_glib_full(gdk::ffi::gdk_event_new(gdk::ffi::GDK_KEY_RELEASE)) };
    event.set_device(Some(&keyboard));
    let raw: *mut gdk::ffi::GdkEvent = ToGlibPtr::<*mut gdk::ffi::GdkEvent>::to_glib_none(&event).0;
    // SAFETY: a key release created above, owned here alone; GDK frees it with its window, so the window is handed over with a reference.
    unsafe {
        (*raw).key.window = ToGlibPtr::<*mut gdk::ffi::GdkWindow>::to_glib_full(&window);
        (*raw).key.send_event = 1;
        (*raw).key.time = gtk::current_event_time();
        (*raw).key.keyval = *gdk::keys::constants::F24;
        (*raw).key.hardware_keycode = 0;
    }
    Some(event)
}

fn key_of(event: &gdk::Event) -> Option<&gdk::ffi::GdkEventKey> {
    event.downcast_ref::<gdk::EventKey>().map(AsRef::as_ref)
}

fn is_mark(event: &gdk::Event) -> bool {
    key_of(event).is_some_and(|key| key.type_ == gdk::ffi::GDK_KEY_RELEASE && key.keyval == *gdk::keys::constants::F24 && key.hardware_keycode == 0)
}

fn is_from_input_method(event: &gdk::Event) -> bool {
    key_of(event).is_some_and(|key| key.state & FROM_INPUT_METHOD != 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Runs the row until it waits; what went on, and what it waits for.
    fn run(row: &mut Row<&'static str>, now: Instant) -> (Vec<&'static str>, Waits) {
        let mut given = Vec::new();
        while let Step::Give(event) = row.next(now) {
            given.push(event);
        }
        (given, row.waits)
    }

    #[test]
    fn a_click_without_typing_is_not_touched() {
        let (mut row, now) = (Row::new(), Instant::now());
        for kind in [Kind::Other, Kind::Press, Kind::Release, Kind::Wheel] {
            assert_eq!(row.arrives(kind, now, || "e"), Arrival::Passes);
        }
        row.arrives(Kind::KeyDown, now, || "a");
        assert_eq!(row.arrives(Kind::Press, now + TYPED_LATELY, || "down"), Arrival::Passes);
    }

    #[test]
    fn a_click_waits_for_the_keys_and_keeps_its_movements() {
        let (mut row, now) = (Row::new(), Instant::now());
        assert_eq!(row.arrives(Kind::KeyDown, now, || "a"), Arrival::Passes);
        assert_eq!(row.arrives(Kind::Other, now, || "move"), Arrival::Passes);
        assert_eq!(row.arrives(Kind::Press, now, || "down"), Arrival::Begins);
        assert_eq!(row.arrives(Kind::Other, now, || "drag"), Arrival::Held);
        assert_eq!(row.arrives(Kind::Release, now, || "up"), Arrival::Held);
        assert!(row.keys_through());
        assert_eq!(run(&mut row, now), (vec!["down", "drag", "up"], Waits::ForClicks));
        assert!(!row.click_heard());
        assert!(row.click_heard());
        assert_eq!(run(&mut row, now), (vec![], Waits::Nothing));
        assert_eq!(row.arrives(Kind::Press, now, || "next"), Arrival::Passes);
    }

    #[test]
    fn every_key_stays_with_its_field() {
        // a, click B, y, click C, z
        let (mut row, now) = (Row::new(), Instant::now());
        row.arrives(Kind::KeyDown, now, || "a");
        for (kind, event) in [(Kind::Press, "B"), (Kind::Release, "b"), (Kind::KeyDown, "y"), (Kind::Press, "C"), (Kind::Release, "c"), (Kind::KeyDown, "z")] {
            row.arrives(kind, now, || event);
        }
        row.keys_through();
        assert_eq!(run(&mut row, now), (vec!["B", "b"], Waits::ForClicks));
        row.click_heard();
        row.click_heard();
        assert_eq!(run(&mut row, now), (vec!["y"], Waits::ForKeys));
        row.keys_through();
        assert_eq!(run(&mut row, now), (vec!["C", "c"], Waits::ForClicks));
        row.click_heard();
        row.click_heard();
        assert_eq!(run(&mut row, now), (vec!["z"], Waits::Nothing));
    }

    #[test]
    fn a_key_right_after_the_last_click_waits_for_it() {
        let (mut row, now) = (Row::new(), Instant::now());
        row.arrives(Kind::KeyDown, now, || "a");
        row.arrives(Kind::Press, now, || "down");
        row.keys_through();
        run(&mut row, now);
        assert_eq!(row.arrives(Kind::KeyDown, now, || "z"), Arrival::Held);
        row.click_heard();
        assert_eq!(run(&mut row, now), (vec!["z"], Waits::Nothing));
    }

    #[test]
    fn nothing_waits_for_ever() {
        let (mut row, now) = (Row::new(), Instant::now());
        for round in 0..2 {
            row.arrives(Kind::KeyDown, now, || "a");
            assert_eq!(row.arrives(Kind::Press, now, || "down"), Arrival::Begins, "round {round}");
            let turn = row.turn;
            assert!(!row.times_up(turn - 1));
            assert!(row.times_up(turn));
            assert_eq!(run(&mut row, now), (vec!["down"], Waits::ForClicks));
            let turn = row.turn;
            assert!(row.times_up(turn));
            assert_eq!(run(&mut row, now), (vec![], Waits::Nothing));
        }
        // The page did not answer twice: from now on the clicks go their old way.
        row.arrives(Kind::KeyDown, now, || "a");
        assert_eq!(row.arrives(Kind::Press, now, || "down"), Arrival::Passes);
        // A late answer shows that it does after all.
        row.keys_through();
        assert_eq!(row.arrives(Kind::Press, now, || "down"), Arrival::Begins);
    }

    #[test]
    fn a_page_that_moves_on_is_waited_for() {
        let (mut row, now) = (Row::new(), Instant::now());
        assert!(!row.moves_on(now));
        row.arrives(Kind::KeyDown, now, || "a");
        row.arrives(Kind::Press, now, || "down");
        let first = row.turn;
        assert!(row.moves_on(now + LONGEST_WAIT));
        assert!(!row.times_up(first), "the limit from before the key");
        assert!(!row.moves_on(now + LONGEST_HOLD + LONGEST_WAIT), "not for ever");
        let second = row.turn;
        assert!(row.times_up(second));
    }

    #[test]
    fn emptied_it_gives_everything_in_its_order() {
        let (mut row, now) = (Row::new(), Instant::now());
        row.arrives(Kind::KeyDown, now, || "a");
        row.arrives(Kind::Press, now, || "down");
        row.arrives(Kind::KeyDown, now, || "b");
        row.arrives(Kind::Release, now, || "up");
        assert_eq!(row.empty(), ["down", "b", "up"]);
        assert!(!row.keys_through());
        assert_eq!(row.arrives(Kind::Press, now, || "down"), Arrival::Passes);
    }

    #[test]
    fn a_call_waits_for_the_keys_and_for_no_click_of_its_own() {
        let (mut row, now) = (Row::new(), Instant::now());
        assert_eq!(row.arrives(Kind::Call, now, || "drop"), Arrival::Passes, "nobody typed");
        row.arrives(Kind::KeyDown, now, || "a");
        assert_eq!(row.arrives(Kind::Call, now, || "drop"), Arrival::Begins);
        assert_eq!(row.arrives(Kind::Call, now, || "second drop"), Arrival::Held);
        assert_eq!(row.arrives(Kind::KeyDown, now, || "b"), Arrival::Held);
        assert_eq!(row.waits, Waits::ForKeys);
        assert!(row.keys_through());
        assert_eq!(run(&mut row, now), (vec!["drop", "second drop", "b"], Waits::Nothing));
    }

    #[test]
    fn a_call_keeps_its_place_between_keys_and_clicks() {
        let (mut row, now) = (Row::new(), Instant::now());
        row.arrives(Kind::KeyDown, now, || "a");
        for (kind, event) in [(Kind::Press, "down"), (Kind::Release, "up"), (Kind::Call, "drop"), (Kind::KeyDown, "b"), (Kind::Call, "second drop"), (Kind::Press, "next")] {
            row.arrives(kind, now, || event);
        }
        row.keys_through();
        assert_eq!(run(&mut row, now), (vec!["down", "up"], Waits::ForClicks));
        row.click_heard();
        row.click_heard();
        assert_eq!(run(&mut row, now), (vec!["drop", "b"], Waits::ForKeys));
        row.keys_through();
        assert_eq!(run(&mut row, now), (vec!["second drop", "next"], Waits::ForClicks));
    }

    #[test]
    fn a_call_is_not_lost_when_the_page_is_silent_or_changes() {
        let (mut row, now) = (Row::new(), Instant::now());
        row.arrives(Kind::KeyDown, now, || "a");
        row.arrives(Kind::Call, now, || "drop");
        let turn = row.turn;
        assert!(row.times_up(turn));
        assert_eq!(run(&mut row, now), (vec!["drop"], Waits::Nothing));

        row.arrives(Kind::KeyDown, now, || "a");
        for (kind, event) in [(Kind::Press, "down"), (Kind::Call, "drop"), (Kind::KeyDown, "b"), (Kind::Call, "second drop")] {
            row.arrives(kind, now, || event);
        }
        assert!(!row.is_kept_for_the_next_page());
        row.page_changes();
        assert!(row.is_kept_for_the_next_page());
        assert_eq!(row.arrives(Kind::Call, now, || "third drop"), Arrival::Held);
        assert_eq!(run(&mut row, now), (vec!["drop", "second drop", "third drop"], Waits::Nothing));
        assert_eq!(row.arrives(Kind::Call, now, || "drop"), Arrival::Passes);
    }
}
