# Dart Cam

A free darts scoring web app for iPhone. Point the phone's camera at the board and it scores each dart automatically.

Open it at https://hihorek.github.io/Dart-cam/ in Safari, then use Share > Add to Home Screen.

## Files

- `index.html`: the page and its styles
- `app.js`: camera, board setup, detection loop and scoreboard
- `vision.js`: board maths, dart detection (finds where the dart enters the board using the camera geometry) and camera-shift correction (no DOM, testable in Node)
- `games.js`: the games (301/501/701, Cricket, Around the Clock, Shanghai, Killer, Bob's 27, High Score), their rules text and scoring
- `sw.js`: offline cache
- `tests/`: `node tests/test_vision.js`, `test_shift.js`, `test_games.js` and `test_pipeline.js [noise]` (whole frame sequences with phone-like noise and exposure changes) for the maths and rules. `eval_tip.js` measures tip accuracy on 3D-rendered darts (`sim3d.js`). `gen_sim_y4m.js` + `cdp_setup.js` run the app in headless Chrome against a fake camera video; `cdp_ui.js` checks the game picker.
