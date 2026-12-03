// StepForge's recorded-area outline on KDE Plasma. A Wayland app cannot place
// its own windows, so kwin_companion.py loads this into KWin, which can.
// Four strips sit just outside the area, so the line never lands in a cropped
// step; the 1px gap keeps fractional-scale rounding from catching it.
// @AREA@ is filled in when the file is written out.
import QtQuick
import QtQuick.Window
import QtQml.Models

Item {
    readonly property var area: @AREA@
    readonly property int line: 3
    readonly property int out: line + 1

    Instantiator {
        model: [
            [area.x - out, area.y - out, area.width + 2 * out, line],
            [area.x - out, area.y + area.height + 1, area.width + 2 * out, line],
            [area.x - out, area.y - 1, line, area.height + 2],
            [area.x + area.width + 1, area.y - 1, line, area.height + 2],
        ]
        delegate: Window {
            title: 'StepForge area outline'
            x: modelData[0]
            y: modelData[1]
            width: modelData[2]
            height: modelData[3]
            color: '#2563eb'
            // Never focused or clicked: clicks pass through to whatever is underneath.
            flags: Qt.BypassWindowManagerHint | Qt.FramelessWindowHint | Qt.WindowStaysOnTopHint
                | Qt.WindowDoesNotAcceptFocus | Qt.WindowTransparentForInput
            visible: true
        }
    }
}
