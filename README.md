# Dart Cam

A free darts scoring web app for iPhone. Point the phone's camera at the board and it scores each dart automatically.

Open it at https://hihorek.github.io/Dart-cam/ in Safari, then use Share > Add to Home Screen.

## Files

- `index.html`: the page and its styles
- `app.js`: camera, board setup, detection loop and scoreboard
- `vision.js`: board maths, dart detection and camera-shift correction (no DOM, testable in Node)
- `sw.js`: offline cache
- `tests/`: `node tests/test_vision.js` and `node tests/test_shift.js` for the maths. `gen_y4m.js` + `cdp_setup.js` run the app in headless Chrome against a fake camera video.
