# software-tracker

a desktop hand tracking application for windows that transforms real time webcam gestures into interactive visual lines and geometric projections. everything runs locally on your computer with no server, no account, and no internet connection.

---

## purpose

- turn live hand movements captured through a webcam into five responsive visual paths mapped from thumb to pinky
- provide a standalone tool for interactive visual installations, live camera performances, and gesture-based interface experiments
- process all computer vision and visual rendering locally on your machine without relying on cloud services

---

## features

- real-time two-hand tracking that maps five fingertip paths (`a` through `e`) across the camera feed
- three interactive visual modes that respond to hand posture: standard line tracking (`tracking`), closed geometric shapes (`polygon`), and a three-dimensional orbital projection (`atom`) triggered by open palms facing the camera
- vertical resonance wave effects when matching fingertips from both hands align horizontally
- full-screen monochrome camera stage with a live telemetry hud displaying camera status, detected hands, frame rate, and active mode
- quick toolbar and settings drawer to switch camera sources, toggle mirror view, dim the background feed, and adjust target frame rates (`30` or `60` fps)
- visual customization with three color presets (`cyber-neon`, `quantum-ice`, `solar-plasma`), per-finger custom color pickers, line thickness, glow intensity, fingertip nodes, and complex wave effects
- keyboard shortcuts to toggle the hud (`h`), mirror view (`m`), background dim (`d`), complex effects (`f`), and color presets (`1` to `3`)

---

## tech stack

electron, typescript, vite, mediapipe, html5 canvas 2d, and three.js.

---

## requirements

a windows computer with an active webcam and camera permission enabled when prompted by the application.

optimal tracking requires adequate lighting and clear visibility of your hands facing the camera.

---

## installation

download the `.exe` setup installer from the releases page and run it on your windows computer.

the installer is not digitally signed, so windows smartscreen may display a warning. click more info, then select run anyway.

alternatively, you can build and run the application directly through the terminal using node.js (`>=22.12.0`) and electron:

```text
npm install
npm run build
npm start
```

---

## local data and privacy

all camera video streams are processed live in memory solely for hand detection and visual rendering.

- no video footage, camera frames, or gesture histories are recorded or saved to disk
- no audio is captured or requested by the application
- only your visual preferences and palette settings are saved locally on your computer
