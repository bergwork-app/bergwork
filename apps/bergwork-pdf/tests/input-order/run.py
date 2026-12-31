#!/usr/bin/python3
"""Keys and clicks in their order in WebKitGTK, with real X input (packages/host-tauri/src/input_order.rs).

  cargo build --example input_order_window        (in apps/bergwork-pdf/src-tauri)
  xvfb-run -s '-screen 0 1280x900x24' python3 run.py <input_order_window> [case …] [--times=3] [--off]

Needs a display of its own: it moves the pointer and types. --off runs with BERGWORK_INPUT_ORDER=off; most cases must fail then. Exit code 1 when a case fails."""
import ctypes as c, json, os, pathlib, queue, subprocess, sys, threading, time

args = [a for a in sys.argv[1:] if not a.startswith('--')]
times = int(next((a[8:] for a in sys.argv if a.startswith('--times=')), 1)); off = '--off' in sys.argv
X, T, P, L = c.CDLL('libX11.so.6'), c.CDLL('libXtst.so.6'), c.c_void_p, c.c_ulong
X.XOpenDisplay.restype = P; X.XStringToKeysym.restype = L; X.XKeysymToKeycode.argtypes = [P, L]; X.XSync.argtypes = [P, c.c_int]; X.XSetInputFocus.argtypes = [P, L, c.c_int, L]
X.XChangeKeyboardMapping.argtypes = [P, c.c_int, c.c_int, c.POINTER(L), c.c_int]; X.XDefaultRootWindow.argtypes = [P]; X.XDefaultRootWindow.restype = L
X.XQueryTree.argtypes = [P, L, c.POINTER(L), c.POINTER(L), c.POINTER(c.POINTER(L)), c.POINTER(c.c_uint)]; X.XGetGeometry.argtypes = [P, L, P, P, P, P, P, P, P]
T.XTestFakeKeyEvent.argtypes = T.XTestFakeButtonEvent.argtypes = [P, c.c_uint, c.c_int, L]; T.XTestFakeMotionEvent.argtypes = [P, c.c_int, c.c_int, c.c_int, L]
d = X.XOpenDisplay(None)
assert d, 'no display'
OWN = {'dead_acute': 248, 'Multi_key': 249, 'XF86Tools': 247, 'Menu': 246}
for name, code in OWN.items():
    sym = X.XStringToKeysym(name.encode()); X.XChangeKeyboardMapping(d, code, 2, (L * 2)(sym, sym), 1)
X.XSync(d, 0)

def put(call, *values): call(d, *values, 0); X.XSync(d, 0)
def key(name, down=None):
    code = OWN.get(name) or X.XKeysymToKeycode(d, X.XStringToKeysym(name.encode()))
    for state in ([1, 0] if down is None else [down]): put(T.XTestFakeKeyEvent, code, state); time.sleep(.008)
def write(text):
    for letter in text: key(letter); time.sleep(.012)
def move(x, y): put(T.XTestFakeMotionEvent, -1, x, y)
def button(down, which=1): put(T.XTestFakeButtonEvent, which, down)
def click(x, y): move(x, y); button(1); time.sleep(.02); button(0)
def drag(start, end):
    move(*start); button(1)
    for step in range(1, 6): move(*(s + (e - s) * step // 5 for s, e in zip(start, end))); time.sleep(.01)
    button(0)
def turn(x, y): move(x, y); [(button(1, 5), button(0, 5)) for _ in range(3)]
def nobody(): X.XSetInputFocus(d, X.XDefaultRootWindow(d), 1, 0); X.XSync(d, 0)

WORD = 'abcdef'
def call(): button(1, 9); button(0, 9)
def typed(*then): return lambda: (write(WORD), *[do() for do in then])
def at(x, y): return lambda: click(x, y)
whole = lambda s: s['a'] == WORD
B, C, SAVE = (320, 30), (500, 30), (270, 150)
CASES = {
    'caret': (typed(at(318, 30)), lambda s: whole(s) and s['focus'] == 'b' and 6 <= s['from'] <= 9),
    'fields': (typed(at(400, 30), lambda: key('y'), at(*C), lambda: key('z')), lambda s: whole(s) and s['b'] == '0123456789y' and s['c'] == 'z'),
    'slow click, then another field': (typed(at(400, 30), at(*C), lambda: key('z')), lambda s: whole(s) and s['b'] == '0123456789' and s['c'] == 'z' and s['focus'] == 'c', 'slow click'),
    'scroll bar, then a key': (typed(at(402, 520), lambda: key('z'), lambda: time.sleep(1)), lambda s: s['a'] == WORD + 'z' and s['scroll'] > 0),
    'page behind for 15 s': (typed(at(*SAVE)), lambda s: whole(s) and s['log'] == ['save'], 'slow keys'),
    'button': (typed(at(*SAVE)), lambda s: whole(s) and s['log'] == ['save']),
    'list': (typed(at(60, 90)), lambda s: whole(s) and 'list' in s['asks']),
    'color': (typed(at(60, 210)), lambda s: whole(s) and 'color' in s['asks']),
    'file': (typed(at(60, 270)), lambda s: whole(s) and 'file' in s['asks']),
    'window': (typed(at(60, 390)), lambda s: whole(s) and 'window' in s['asks']),
    'fullscreen': (typed(at(60, 330)), lambda s: whole(s) and 'fullscreen' in s['asks']),
    'clipboard': (typed(at(480, 390)), lambda s: whole(s) and ('read' in s['log'] or 'permission' in s['asks'])),
    'slider': (typed(at(160, 150), lambda: time.sleep(1.2), lambda: move(45, 330), lambda: time.sleep(.1), lambda: move(300, 560)), lambda s: whole(s) and 74 <= s['range'] <= 90),
    'drag': (typed(lambda: drag((270, 90), (700, 95))), lambda s: whole(s) and s['log'] == ['capture true', 'drag end']),
    'mark text': (typed(lambda: drag((232, 30), (330, 30))), lambda s: whole(s) and s['to'] - s['from'] >= 5),
    'step': (typed(lambda: drag((470, 270), (700, 95))), lambda s: whole(s) and s['steps'] == 1),
    'number': (typed(at(400, 262)), lambda s: whole(s) and s['number'] == 5),
    'wheel': (typed(lambda: turn(300, 400)), lambda s: whole(s) and s['scroll'] > 0),
    'buttons swap': (typed(at(*SAVE)), lambda s: whole(s) and s['log'] == ['dropped'], 'swap'),
    'button drawn anew': (typed(at(*SAVE)), lambda s: whole(s) and s['log'] == ['save'], 'redraw'),
    'two clicks, buttons swap': (typed(at(*SAVE), lambda: time.sleep(.12), at(*SAVE)), lambda s: whole(s) and s['log'] == ['dropped', 'dropped'], 'swap'),
    'wheel, click, buttons swap': (typed(lambda: turn(300, 400), at(*SAVE)), lambda s: whole(s) and s['log'] == ['dropped'], 'swap'),
    'press given again by the page': (typed(at(500, 450), at(*SAVE)), lambda s: whole(s) and s['log'] == ['paper', 'dropped'], 'press given again'),
    'again after a dropped click': (typed(at(*SAVE), lambda: time.sleep(.45), at(*SAVE)), lambda s: whole(s) and s['log'] == ['dropped', 'dropped'], 'swap'),
    'later after a dropped click': (typed(at(*SAVE), lambda: time.sleep(1.6), at(*SAVE)), lambda s: whole(s) and s['log'] == ['dropped', 'delete'], 'swap'),
    'menu key, then clicks': (typed(lambda: key('Menu'), lambda: time.sleep(.4), at(500, 450), lambda: time.sleep(.3), at(*SAVE)), lambda s: whole(s) and s['log'][-1:] == ['save']),
    'dialog of the app, then clicks': (typed(lambda: run('MODAL'), lambda: time.sleep(.4), at(500, 450), lambda: time.sleep(.8), at(*SAVE)), lambda s: whole(s) and s['log'][-1:] == ['save']),
    'keys after a dropped click': (typed(at(*SAVE), lambda: time.sleep(1.5), lambda: run("by('save').click(); by('save').focus()"), lambda: time.sleep(.3), lambda: key('Return')), lambda s: whole(s) and s['log'] == ['dropped', 'save', 'save'], 'swap'),
    'number in the name': (typed(at(*SAVE)), lambda s: whole(s) and s['log'] == ['save'], 'number'),
    'title changes': (typed(at(*SAVE)), lambda s: whole(s) and s['log'] == ['save'], 'title'),
    'another word on it': (typed(at(*SAVE)), lambda s: whole(s) and s['log'] == ['dropped'], 'word'),
    'a frame took the click before': (typed(at(*SAVE), lambda: time.sleep(1.3), lambda: run('swapped()'), lambda: time.sleep(.15), at(*SAVE)), lambda s: whole(s) and s['log'] == ['delete'], 'frame over'),
    'two buttons before': (typed(lambda: (move(500, 450), button(1), time.sleep(.02), move(*SAVE), button(1, 3), time.sleep(.02), button(0, 3), button(0)), lambda: time.sleep(1.3), lambda: run('swapped()'), lambda: time.sleep(.15), at(*SAVE)),
                           lambda s: whole(s) and 'delete' in s['log'] and 'dropped' not in s['log']),
    'button of another row': (typed(at(60, 490)), lambda s: whole(s) and s['log'] == ['dropped'], 'other row'),
    'rows move': (typed(at(60, 490)), lambda s: whole(s) and s['log'] == ['dropped'], 'rows move'),
    'row drawn anew': (typed(at(60, 490)), lambda s: whole(s) and s['log'] == ['lock a'], 'same row'),
    'text of the row grows': (typed(at(60, 490)), lambda s: whole(s) and s['log'] == ['lock a'], 'row text'),
    'row used again': (typed(at(60, 490)), lambda s: whole(s) and s['log'] == ['dropped'], 'row used again'),
    'paper': (typed(at(500, 450)), lambda s: whole(s) and s['log'] == ['paper']),
    'paper becomes a button': (typed(at(500, 450)), lambda s: whole(s) and s['log'] == ['dropped'], 'cover'),
    'title bar': (typed(at(100, 570)), lambda s: whole(s) and s['log'] == [] and s['focus'] == ''),
    'title bar, no typing': (lambda: (time.sleep(.5), click(100, 570)), lambda s: s['log'] == ['window moves']),
    'dead key': (lambda: (write('ab'), key('dead_acute'), key('e'), click(*B)), lambda s: s['a'] == 'abé'),
    'open composition': (lambda: (write('ab'), key('dead_acute'), click(*B)), lambda s: s['a'] in ('ab´', "ab'") and s['focus'] == 'b'),
    'compose': (lambda: (write('ab'), key('Multi_key'), key('o'), key('e'), click(*B)), lambda s: s['a'] == 'abœ'),
    'shortcut': (lambda: (write('abc'), key('Control_L', 1), key('a'), key('Control_L', 0), click(*B)), lambda s: s['a'] == 'abc' and s['focus'] == 'b'),
    'key held down': (lambda: (key('a', 1), time.sleep(1), key('a', 0), click(*B)), lambda s: set(s['a']) == {'a'} and s['focus'] == 'b'),
    'key without a letter': (typed(lambda: key('XF86Tools'), at(*B)), lambda s: whole(s) and s['focus'] == 'b'),
    'shift alone': (typed(lambda: key('Shift_L'), at(*B)), lambda s: whole(s) and s['focus'] == 'b'),
    'in a frame': (lambda: (click(500, 510), time.sleep(.3), write(WORD), click(*B), time.sleep(1.2), click(*SAVE)), lambda s: s['inner'] == WORD and s['focus'] == 'save' and s['log'] == ['save']),
    'call of the app': (typed(call), lambda s: whole(s) and s['log'] == ['call ' + WORD]),
    'two calls, then a key': (typed(call, call, lambda: key('z')), lambda s: s['a'] == WORD + 'z' and s['log'] == ['call ' + WORD] * 2),
    'click, then a call': (typed(at(*SAVE), call), lambda s: whole(s) and s['log'] == ['save', 'call ' + WORD]),
    'focus leaves, then a call': (typed(nobody, call), lambda s: whole(s) and s['log'] == ['call ' + WORD]),
    'no typing': (lambda: (time.sleep(.5), click(*B)), lambda s: s['focus'] == 'b'),
    'two windows': (typed(at(*SAVE), lambda: click(105, 640), lambda: focus(250), lambda: write('xy'), at(320, 640)), lambda s: whole(s) and s['log'] == ['save'] and s['beside']['a'] == 'xy' and s['beside']['focus'] == 'b'),
    'another window': (typed(at(*SAVE), lambda: time.sleep(.03), nobody), lambda s: whole(s) and s['log'] == ['save']),
}

window = subprocess.Popen([args[0], str(pathlib.Path(__file__).with_name('page.html')), '--beside'], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, bufsize=1,
                          env={**os.environ, **({'BERGWORK_INPUT_ORDER': 'off'} if off else {})})
said, asks, beside = queue.Queue(), [], {}
def listen():
    for line in window.stdout:
        if line.startswith('ASKS '): asks.append(line[5:].strip())
        elif line.startswith('BESIDE {'): beside.update(json.loads(line[7:].rsplit(' ', 1)[0]))
        elif line.startswith('SAYS {'): said.put(json.loads(line[5:].rsplit(' ', 1)[0]))
threading.Thread(target=listen, daemon=True).start()
def run(script): window.stdin.write(script + '\n')
def state():
    while not said.empty(): said.get()
    run('said()'); return said.get(timeout=20)
def window_id(height=600):
    root, parent, children, count = L(), L(), c.POINTER(L)(), c.c_uint(); X.XQueryTree(d, X.XDefaultRootWindow(d), c.byref(root), c.byref(parent), c.byref(children), c.byref(count))
    for child in children[:count.value]:
        x, y, *size, depth = c.c_int(), c.c_int(), *[c.c_uint() for _ in range(3)], c.c_uint()
        X.XGetGeometry(d, child, c.byref(root), c.byref(x), c.byref(y), *map(c.byref, size), c.byref(depth))
        if (size[0].value, size[1].value) == (850, height): return child
    raise RuntimeError('no window')
def focus(height=600): X.XSetInputFocus(d, window_id(height), 1, 0); X.XSync(d, 0); time.sleep(.15)

# The letter the page is busy with when the button goes down (90 ms) cannot be told apart, see the note.
EDGE = 100
for _ in range(60):
    try: window_id(); break
    except RuntimeError: time.sleep(.5)
time.sleep(2.5); focus(); failed = []
for name, (do, good, *then) in CASES.items():
    if args[1:] and name not in args[1:]: continue
    for _ in range(times):
        for attempt in range(6):
            focus(); run(f'reset({json.dumps(then[0] if then else None)})'); asks.clear(); state(); time.sleep(.1)
            do(); time.sleep(1.3)
            after = state()
            while (more := (time.sleep(.3), state())[1]) != after: after = more
            after['asks'], after['beside'] = list(asks), dict(beside); ok = good(after) and after['marks'] == 0 and beside.get('marks') == 0
            # On a busy computer the click may be made when the page has changed already: that is another case, once more. Said, so that it is counted.
            if ok or not then or not after['changed'] or not after['pressed'] or after['pressed'] < after['changed'] - EDGE: break
            print('late', name.ljust(24), f"pressed {after['pressed'] - after['changed']:.0f} ms after the change", flush=True); move(840, 595); key('Escape')
        if not ok: failed.append(name)
        print('ok  ' if ok else 'FAIL', name.ljust(24), '' if ok else json.dumps(after, ensure_ascii=False), flush=True)
        move(840, 595); key('Escape')
window.stdin.close(); window.wait(5)
print(f'{len(failed)} failed', *sorted(set(failed)), sep=', ' if failed else ' ')
sys.exit(bool(failed))
