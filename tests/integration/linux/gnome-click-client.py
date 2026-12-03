#!/usr/bin/python3
"""Exercise actual native Wayland window clicks in an isolated Shell."""
import json
import os
import sys
import gi
gi.require_version('Gtk', '4.0')
gi.require_version('GdkPixbuf', '2.0')
from gi.repository import Gio, GLib, Gtk, GdkPixbuf

bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
loop = GLib.MainLoop()
events = []
shots = {}
picked = []
dims = []
other_events = []
other_bus = Gio.DBusConnection.new_for_address_sync(os.environ['DBUS_SESSION_BUS_ADDRESS'],
    Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION, None, None)
other_bus.signal_subscribe('org.gnome.Shell', 'org.stepforge.Capture1', 'Click',
    '/org/stepforge/Capture', None, Gio.DBusSignalFlags.NONE,
    lambda *_: other_events.append(True))
clicked = []
window = Gtk.Window(title='StepForge native Wayland test')
window.set_default_size(1000, 600)
window.maximize()
button = Gtk.Button(label='Native Wayland target')
button.connect('clicked', lambda *_: clicked.append(True))
window.set_child(button)
window.present()

def call(path, interface, method, params=None):
    return bus.call_sync('org.gnome.Shell', path, interface, method, params,
                         None, Gio.DBusCallFlags.NONE, 5000, None)

def event(_bus, _sender, _path, _interface, _name, params):
    events.append(json.loads(params.unpack()[0]))

bus.signal_subscribe('org.gnome.Shell', 'org.stepforge.Capture1', 'Click',
    '/org/stepforge/Capture', None, Gio.DBusSignalFlags.NONE, event)

def begin():
    try:
        call('/org/stepforge/Test', 'org.stepforge.Test', 'HideOverview')
        window.present()
        call('/org/stepforge/Capture', 'org.stepforge.Capture1', 'Start')
        try:
            other_bus.call_sync('org.gnome.Shell', '/org/stepforge/Capture', 'org.stepforge.Capture1',
                'Stop', None, None, Gio.DBusCallFlags.NONE, 3000, None)
            raise AssertionError('A different connection stopped the recording')
        except GLib.Error as error:
            assert 'NotOwner' in str(error), error
        # The outline's left strip lies on the click point, so the clicks below prove it passes them through.
        call('/org/stepforge/Capture', 'org.stepforge.Capture1', 'Outline',
             GLib.Variant('(iiii)', (503, 250, 300, 200)))
        GLib.timeout_add(400, lambda: (shot('outline'), GLib.SOURCE_REMOVE)[1])
        for i in range(5):
            GLib.timeout_add(700 * (i + 1), click)
        GLib.timeout_add(4100, done)
    except Exception as error:
        print(error, file=sys.stderr)
        loop.quit()
    return GLib.SOURCE_REMOVE

def click():
    call('/org/stepforge/Test', 'org.stepforge.Test', 'Click', GLib.Variant('(ii)', [500, 350]))
    return GLib.SOURCE_REMOVE

def shot(name):
    path = os.path.join(os.environ['XDG_CACHE_HOME'], name + '.png')
    call('/org/stepforge/Test', 'org.stepforge.Test', 'Screenshot', GLib.Variant('(s)', (path,)))
    pixbuf = GdkPixbuf.Pixbuf.new_from_file(path)
    data, stride, size = pixbuf.get_pixels(), pixbuf.get_rowstride(), pixbuf.get_n_channels()
    def blue(x, y):
        return tuple(data[y * stride + x * size:y * stride + x * size + 3]) == (0x25, 0x63, 0xeb)
    area = range(503, 803), range(250, 450)
    inside = sum(blue(x, y) for x in area[0] for y in area[1])
    # Middle of the left, right, top and bottom strips.
    strips = [blue(500, 350), blue(805, 350), blue(650, 247), blue(650, 452)]
    shots[name] = (inside, strips)

def pixel(name, x, y):
    path = os.path.join(os.environ['XDG_CACHE_HOME'], name + '.png')
    call('/org/stepforge/Test', 'org.stepforge.Test', 'Screenshot', GLib.Variant('(s)', (path,)))
    pixbuf = GdkPixbuf.Pixbuf.new_from_file(path)
    at = y * pixbuf.get_rowstride() + x * pixbuf.get_n_channels()
    return sum(pixbuf.get_pixels()[at:at + 3])

def done():
    call('/org/stepforge/Capture', 'org.stepforge.Capture1', 'Stop')
    GLib.timeout_add(400, lambda: (shot('stopped'), select(), GLib.SOURCE_REMOVE)[2])
    return GLib.SOURCE_REMOVE

def select():
    # The Shell's area picker, which GNOME refuses to apps directly.
    def answered(source, result):
        try:
            picked.append(source.call_finish(result).unpack())
        except GLib.Error as error:
            picked.append(error.message)
        loop.quit()
    before = pixel('before-pick', 50, 50)
    bus.call('org.gnome.Shell', '/org/stepforge/Capture', 'org.stepforge.Capture1', 'SelectArea',
             None, None, Gio.DBusCallFlags.NONE, 5000, None, answered)
    GLib.timeout_add(150, lambda: (dims.append((before, pixel('picking', 50, 50))), GLib.SOURCE_REMOVE)[1])
    GLib.timeout_add(300, lambda: (call('/org/stepforge/Test', 'org.stepforge.Test', 'Drag',
        GLib.Variant('(iiii)', [100, 120, 400, 320])), GLib.SOURCE_REMOVE)[1])

GLib.timeout_add(3000, begin)
for move_at in (1500, 1800, 2100):
    GLib.timeout_add(move_at, lambda: (call('/org/stepforge/Test', 'org.stepforge.Test', 'Move',
        GLib.Variant('(ii)', [500, 350])), GLib.SOURCE_REMOVE)[1])
GLib.timeout_add_seconds(15, lambda: (loop.quit(), GLib.SOURCE_REMOVE)[1])
loop.run()
assert len(clicked) == 5, f'Native GTK client received {len(clicked)} of 5 clicks'
assert len(events) == 5, f'StepForge received {len(events)} of 5 clicks: {events}'
assert not other_events, 'Click signals leaked to another bus connection'
assert all(e['x'] == 500 and e['y'] == 350 and e['button'] == 1 for e in events), events
assert shots.get('outline') == (0, [True] * 4), f'Area outline missing or inside the area: {shots}'
assert shots.get('stopped') == (0, [False] * 4), f'Area outline left after Stop: {shots}'
assert picked == [(100, 120, 301, 201)], f'Area picker returned {picked}'
assert dims and dims[0][1] < dims[0][0] * 0.85, f'Screen not dimmed while picking: {dims}'
print('GNOME area picker: dims the screen; a drag returns its global rectangle.')
print('GNOME area outline: drawn outside the area, click-through, removed on Stop.')
print('GNOME native Wayland click integration: 5/5 clicks, exact sampled coordinates; GTK received all clicks.')
