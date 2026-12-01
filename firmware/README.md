# Robot side: Tiny Engineer firmware patch

The PC plugin broadcasts the DSH state. This patch makes a Tiny Engineer robot
listen for it and act it out. Nothing about DSH is configured on the robot.

## What it does

- Listens on UDP 8766 for the plugin beacon:
  {"service":"dsh-status","port":8765,"state":"busy","anim":"typing",...}
- Calls apiSetAnimation(anim) through the existing firmware path.
- 5 s without a beacon falls back to HTTP GET /status (optional; needs the
  plugin/bridge to serve HTTP, which the plugin does not, so UDP is the normal path).
- 30 s without any contact -> sleep.
- 8 s grace after boot/Wi-Fi connect so the welcome animation is not cut off.
- Continuous poses refresh every 4 min; attention every 45 s.

## Requirements

- A Tiny Engineer firmware checkout (upstream: https://github.com/jamro/tiny-engineer).
- PlatformIO (pio) installed.
- A Tiny Engineer robot (ESP32-C3-Zero + SSD1306 + PCA9685 + MAX98357A).

This patch is for Tiny Engineer. A different robot needs its own firmware adapter.

## Apply

From the unzipped release folder:

    powershell -ExecutionPolicy Bypass -File .\firmware\apply.ps1 -ProjectDir C:\src\tiny-engineer

Then:

    cd C:\src\tiny-engineer
    pio run -t upload

The patch:

- copies src/dsh_status.h and src/dsh_status.cpp
- generates src/dsh_config.h (empty URL = UDP discovery)
- adds one include and one pollDshStatus() call to src/robot_tick.cpp
- backs up robot_tick.cpp as robot_tick.cpp.bak-dsh

## First boot

The robot keeps its normal Tiny Engineer setup AP:

1. Power on; if no Wi-Fi is saved it opens TinyEngineer-XXXX.
2. Join it from a phone; the setup wizard opens automatically.
3. Configure Wi-Fi (servo/OLED settings stay as they are).
4. The robot reboots into normal mode and starts listening.

## Verify

- On the PC, run .\listen.ps1: one JSON beacon per second.
- On the robot's USB serial log (115200), after it hears the PC:
  [dsh] bridge at http://192.168.x.x:8765/status
- The robot changes pose as DSH works.

## If UDP broadcast is blocked

Some APs isolate clients or drop broadcast. Then use a fixed fallback:

    powershell -ExecutionPolicy Bypass -File .\firmware\apply.ps1 ^
      -ProjectDir C:\src\tiny-engineer -PcIp 192.168.1.10

and make the PC HTTP status reachable (the plugin does not serve HTTP; the
standalone bridge does). In practice, most home routers forward broadcast.

## Uninstall the firmware patch

    cd C:\src\tiny-engineer
    copy /Y src\robot_tick.cpp.bak-dsh src\robot_tick.cpp
    del src\dsh_status.h src\dsh_status.cpp src\dsh_config.h

Then rebuild.
